package wireruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
)

func createTestOwner(t *testing.T, app core.App, email, password string) (*core.Record, string) {
	t.Helper()
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatalf("find users collection: %v", err)
	}
	rec := core.NewRecord(col)
	rec.SetEmail(email)
	rec.SetPassword(password)
	rec.SetVerified(true)
	if err := app.Save(rec); err != nil {
		t.Fatalf("save owner user: %v", err)
	}
	token, err := rec.NewAuthToken()
	if err != nil {
		t.Fatalf("new auth token: %v", err)
	}
	return rec, token
}

func newPortableTestApp(t *testing.T) (core.App, http.Handler) {
	t.Helper()
	app := core.NewBaseApp(core.BaseAppConfig{
		DataDir: t.TempDir(),
	})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap app: %v", err)
	}
	if err := app.RunAllMigrations(); err != nil {
		t.Fatalf("run migrations: %v", err)
	}
	t.Cleanup(func() {
		_ = app.ResetBootstrapState()
	})

	r := router.NewRouter(func(w http.ResponseWriter, req *http.Request) (*core.RequestEvent, router.EventCleanupFunc) {
		ev := &core.RequestEvent{App: app}
		ev.Response = w
		ev.Request = req
		if authHeader := req.Header.Get("Authorization"); authHeader != "" {
			if rec, err := app.FindAuthRecordByToken(authHeader, core.TokenTypeAuth); err == nil && rec != nil {
				ev.Auth = rec
			}
		}
		return ev, nil
	})
	se := &core.ServeEvent{App: app, Router: r}
	fakeFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte(`<!doctype html><html><body>Wire</body></html>`)},
	}
	registerAuthenticatedRoutes(se)
	registerIngestRoutes(se)
	registerPortableBackupRoute(se)
	registerReaderRoutes(se, fakeFS)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux
}

func TestPortableBackupAndRestoreInPlaceRoundTrip(t *testing.T) {
	ctx := context.Background()

	// 1. Populate source Wire app with domain records + secrets/transient rows.
	srcApp, _ := newPortableTestApp(t)
	_, _ = createTestOwner(t, srcApp, "drop-owner@example.com", "DropPassword1234!")

	if _, _, err := CreateIngestToken(srcApp, "Drop Chrome Extension"); err != nil {
		t.Fatalf("create source ingest token: %v", err)
	}
	if _, err := EnqueueSyncRequest(srcApp, map[string]any{
		"kind":         "chat",
		"chat_key":     "-100999888",
		"telegram_url": "https://web.telegram.org/a/#-100999888",
	}); err != nil {
		t.Fatalf("create source sync request: %v", err)
	}

	if _, err := IngestBatch(srcApp, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_a",
		Chats: []ChatInput{{
			ChatKey:     "-100999888",
			ChatType:    "group",
			Title:       "Drop Archive Group",
			Username:    "@droparchive",
			MemberCount: 15,
		}},
		Contacts: []ContactInput{{
			TelegramID: "777001",
			Username:   "@ada_wire",
			FullName:   "Ada Lovelace",
		}},
		Topics: []ChatTopicInput{{
			ChatKey: "-100999888",
			TopicID: "42",
			Title:   "Releases",
		}},
		Members: []ChatMemberInput{{
			ChatKey:    "-100999888",
			TelegramID: "777001",
			FullName:   "Ada Lovelace",
			Role:       "admin",
		}},
		Messages: []MessageInput{{
			ChatKey:        "-100999888",
			ChatType:       "group",
			ChatTitle:      "Drop Archive Group",
			TopicName:      "Releases",
			MessageUID:     "901",
			SenderUsername: "@ada_wire",
			SenderName:     "Ada Lovelace",
			Body:           "Round-trip portable backup works across Drop and Local!",
			SentAt:         "2026-12-28T10:00:00Z",
			SentPrecision:  "exact",
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch source failed: %v", err)
	}

	tmpDir := t.TempDir()
	zipPath := filepath.Join(tmpDir, "wire-source-backup.zip")
	srcDB := filepath.Join(srcApp.DataDir(), "data.db")
	if err := CreatePortableBackup(ctx, zipPath, srcDB, srcApp.DataDir(), tmpDir, nil, maxPortableRestoreBytes); err != nil {
		t.Fatalf("CreatePortableBackup failed: %v", err)
	}

	// Verify archive scrubs ingest_tokens and sync_requests.
	extractDir := filepath.Join(tmpDir, "verify-scrub")
	ext, err := portablebackup.ExtractAndValidate(ctx, zipPath, extractDir, portablebackup.ExtractOptions{
		ExpectedApp: "wire",
		MaxBytes:    maxPortableRestoreBytes,
	})
	if err != nil {
		t.Fatalf("ExtractAndValidate failed: %v", err)
	}
	if ext.Manifest.App != "wire" || ext.Manifest.Format != portablebackup.FormatV1 {
		t.Fatalf("unexpected manifest: %+v", ext.Manifest)
	}

	// 2. Populate target Wire app with stale data + its own local user, token, and settings.
	dstApp, dstMux := newPortableTestApp(t)
	dstOwner, dstToken := createTestOwner(t, dstApp, "account@local.invalid", "LocalStrongPass123!")

	localTokPlain, localTokMeta, err := CreateIngestToken(dstApp, "Local Laptop Chrome")
	if err != nil {
		t.Fatalf("create target ingest token: %v", err)
	}
	if _, err := EnqueueSyncRequest(dstApp, map[string]any{
		"kind":         "chat",
		"chat_key":     "local-pending",
		"telegram_url": "https://web.telegram.org/a/#12345",
	}); err != nil {
		t.Fatalf("create target sync request: %v", err)
	}
	settingsCol, err := dstApp.FindCollectionByNameOrId("wire_settings")
	if err != nil {
		t.Fatalf("find wire_settings: %v", err)
	}
	settingRec := core.NewRecord(settingsCol)
	settingRec.Set("key", "telegram_variant")
	settingRec.Set("value_json", `"k"`)
	if err := dstApp.Save(settingRec); err != nil {
		t.Fatalf("save wire_settings: %v", err)
	}
	if _, err := IngestBatch(dstApp, IngestBatchRequest{
		Source: "extension",
		Messages: []MessageInput{{
			ChatKey:    "stale-chat",
			ChatTitle:  "Stale Local Chat",
			MessageUID: "1",
			SenderName: "Old Sender",
			Body:       "This stale message must be replaced by restore.",
			SentAt:     "2026-01-01T00:00:00Z",
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch target stale failed: %v", err)
	}

	// 3. Verify RestorePortableBackupInPlace directly.
	dstDB := filepath.Join(dstApp.DataDir(), "data.db")
	res, err := mirror.RestorePortableBackupInPlace(ctx, mirror.RestoreInPlaceOptions{
		ExpectedApp:      "wire",
		ArchivePath:      zipPath,
		TargetDBPath:     dstDB,
		TargetStorageDir: filepath.Join(dstApp.DataDir(), "storage"),
		TempDir:          tmpDir,
		MaxBytes:         maxPortableRestoreBytes,
		PreserveTables:   wirePreserveTables,
	})
	if err != nil {
		t.Fatalf("RestorePortableBackupInPlace failed: %v", err)
	}
	if res.App != "wire" || res.TotalRows == 0 || res.Tables["chats"] != 1 || res.Tables["messages"] != 1 {
		t.Fatalf("unexpected restore summary: %+v", res)
	}

	// Verify domain tables replaced with source data.
	chats, err := dstApp.FindAllRecords("chats")
	if err != nil || len(chats) != 1 || chats[0].GetString("title") != "Drop Archive Group" {
		t.Fatalf("expected restored chat 'Drop Archive Group', got len=%d err=%v", len(chats), err)
	}
	msgs, err := dstApp.FindAllRecords("messages")
	if err != nil || len(msgs) != 1 || msgs[0].GetString("body") != "Round-trip portable backup works across Drop and Local!" {
		t.Fatalf("expected restored message body, got len=%d err=%v", len(msgs), err)
	}
	topics, err := dstApp.FindAllRecords("chat_topics")
	if err != nil || len(topics) != 1 || topics[0].GetString("title") != "Releases" {
		t.Fatalf("expected restored chat_topic 'Releases', got len=%d err=%v", len(topics), err)
	}
	members, err := dstApp.FindAllRecords("chat_members")
	if err != nil || len(members) != 1 {
		t.Fatalf("expected 1 restored chat_member, got len=%d err=%v", len(members), err)
	}

	// Verify target owner, ingest token, sync_requests, and wire_settings were preserved.
	reloadedOwner, err := dstApp.FindRecordById("users", dstOwner.Id)
	if err != nil || reloadedOwner.Email() != "account@local.invalid" {
		t.Fatalf("expected target owner email preserved, got %v err=%v", reloadedOwner, err)
	}
	if meta, ok := ValidateIngestToken(dstApp, localTokPlain); !ok || meta == nil || meta.ID != localTokMeta.ID {
		t.Fatalf("expected local ingest token preserved and valid, ok=%v meta=%+v", ok, meta)
	}
	if nSync, err := dstApp.CountRecords("sync_requests"); err != nil || nSync != 1 {
		t.Fatalf("expected local sync_requests preserved, got %d err=%v", nSync, err)
	}
	if rec, err := dstApp.FindFirstRecordByFilter("wire_settings", "key = 'telegram_variant'"); err != nil || rec.GetString("value_json") != `"k"` {
		t.Fatalf("expected wire_settings preserved, got rec=%v err=%v", rec, err)
	}

	// 4. Verify HTTP endpoints: auth required, GET backup, POST restore (multipart + raw zip + invalid 400).
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/wire/portable-backup", nil)
	unauthRec := httptest.NewRecorder()
	dstMux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauthenticated GET backup, got %d", unauthRec.Code)
	}

	unauthRestoreReq := httptest.NewRequest(http.MethodPost, "/api/wire/portable-restore", bytes.NewReader([]byte("not-a-zip")))
	unauthRestoreRec := httptest.NewRecorder()
	dstMux.ServeHTTP(unauthRestoreRec, unauthRestoreReq)
	if unauthRestoreRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauthenticated POST restore, got %d", unauthRestoreRec.Code)
	}

	// Authenticated GET /api/wire/portable-backup
	getReq := httptest.NewRequest(http.MethodGet, "/api/wire/portable-backup", nil)
	getReq.Header.Set("Authorization", dstToken)
	getRec := httptest.NewRecorder()
	dstMux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on authenticated GET backup, got %d: %s", getRec.Code, getRec.Body.String())
	}
	if cc := getRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", cc)
	}
	downloadedZip := getRec.Body.Bytes()
	if len(downloadedZip) < 100 {
		t.Fatalf("expected non-empty backup zip, got %d bytes", len(downloadedZip))
	}

	// Authenticated POST /api/wire/portable-restore with multipart/form-data ("file")
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, err := mw.CreateFormFile("file", "wire-backup.zip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(fw, bytes.NewReader(downloadedZip)); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}

	mpReq := httptest.NewRequest(http.MethodPost, "/api/wire/portable-restore", &mpBuf)
	mpReq.Header.Set("Authorization", dstToken)
	mpReq.Header.Set("Content-Type", mw.FormDataContentType())
	mpRec := httptest.NewRecorder()
	dstMux.ServeHTTP(mpRec, mpReq)
	if mpRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on multipart POST restore, got %d: %s", mpRec.Code, mpRec.Body.String())
	}
	var mpOut struct {
		OK        bool             `json:"ok"`
		App       string           `json:"app"`
		Format    string           `json:"format"`
		TotalRows int64            `json:"total_rows"`
		Tables    map[string]int64 `json:"tables"`
	}
	if err := json.Unmarshal(mpRec.Body.Bytes(), &mpOut); err != nil {
		t.Fatalf("decode restore response: %v", err)
	}
	if !mpOut.OK || mpOut.App != "wire" || mpOut.Format != portablebackup.FormatV1 || mpOut.Tables["messages"] != 1 {
		t.Fatalf("unexpected multipart restore JSON: %+v", mpOut)
	}

	// Authenticated POST /api/wire/portable-restore with raw application/zip body
	zipBytes, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	rawReq := httptest.NewRequest(http.MethodPost, "/api/wire/portable-restore", bytes.NewReader(zipBytes))
	rawReq.Header.Set("Authorization", dstToken)
	rawReq.Header.Set("Content-Type", "application/zip")
	rawRec := httptest.NewRecorder()
	dstMux.ServeHTTP(rawRec, rawReq)
	if rawRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on raw application/zip POST restore, got %d: %s", rawRec.Code, rawRec.Body.String())
	}

	// Authenticated POST /api/wire/portable-restore with invalid ZIP → HTTP 400
	badReq := httptest.NewRequest(http.MethodPost, "/api/wire/portable-restore", bytes.NewReader([]byte("definitely-not-a-zip")))
	badReq.Header.Set("Authorization", dstToken)
	badReq.Header.Set("Content-Type", "application/zip")
	badRec := httptest.NewRecorder()
	dstMux.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid archive, got %d: %s", badRec.Code, badRec.Body.String())
	}
}
