package wireruntime

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
)

func newExtensionTestApp(t *testing.T) (core.App, http.Handler) {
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
	registerExtensionBundleRoute(se)
	registerReaderRoutes(se, fakeFS)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux
}

func makeSampleZipBytes(t *testing.T, manifestVersion string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("manifest.json")
	if err != nil {
		t.Fatalf("create zip entry: %v", err)
	}
	_, err = w.Write([]byte(`{"manifest_version":3,"name":"PocketContext Wire","version":"` + manifestVersion + `"}`))
	if err != nil {
		t.Fatalf("write zip entry: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func TestRecordExtensionVersionThrottleAndMetadata(t *testing.T) {
	app, _ := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	origNow := extensionNow
	origFS := extensionBundleFS
	t.Cleanup(func() {
		buildinfo.Version = origVersion
		extensionNow = origNow
		extensionBundleFS = origFS
	})

	sampleZip := makeSampleZipBytes(t, "0.7.0")
	sum := sha256.Sum256(sampleZip)
	wantSha := hex.EncodeToString(sum[:])
	extensionBundleFS = fstest.MapFS{
		extensionBundleAssetPath: &fstest.MapFile{Data: sampleZip},
	}

	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	extensionNow = func() time.Time { return now }

	// 1. Initial recording + sanitization (control chars stripped, capped at 40 chars).
	RecordExtensionVersion(app, "  0.6.0\n\r\t ", "Laptop Chrome")
	st := readExtensionClientStatus(app)
	if st.Version != "0.6.0" {
		t.Fatalf("expected sanitized version 0.6.0, got %q", st.Version)
	}
	if st.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected seen_at %s, got %s", now.Format(time.RFC3339), st.SeenAt)
	}
	if st.TokenLabel != "Laptop Chrome" {
		t.Fatalf("expected token_label Laptop Chrome, got %q", st.TokenLabel)
	}

	// 2. Throttled write: same version within 1 hour must NOT overwrite seen_at.
	now = now.Add(30 * time.Minute)
	RecordExtensionVersion(app, "0.6.0", "Other Label")
	st2 := readExtensionClientStatus(app)
	if st2.SeenAt != st.SeenAt {
		t.Fatalf("expected throttled write to preserve seen_at %s, got %s", st.SeenAt, st2.SeenAt)
	}

	// 3. After 1 hour: same version writes fresh seen_at.
	now = now.Add(31 * time.Minute)
	RecordExtensionVersion(app, "0.6.0", "Laptop Chrome")
	st3 := readExtensionClientStatus(app)
	if st3.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected post-throttle seen_at %s, got %s", now.Format(time.RFC3339), st3.SeenAt)
	}

	// 4. Tagged release 0.7.0 with last_seen 0.6.0 -> update_available=true + GitHub URLs populated.
	buildinfo.Version = "0.7.0"
	meta := ExtensionMetadata(app)
	if meta["update_available"] != true {
		t.Fatalf("expected update_available=true for 0.6.0 < 0.7.0, got %+v", meta)
	}
	if meta["github_release_tag"] != "v0.7.0" {
		t.Fatalf("expected github_release_tag=v0.7.0, got %v", meta["github_release_tag"])
	}
	wantZipURL := "https://github.com/pocketcontext-labs/pocketcontext-wire/releases/download/v0.7.0/pocketcontext-wire-extension-v0.7.0.zip"
	if meta["github_zip_url"] != wantZipURL {
		t.Fatalf("expected github_zip_url=%q, got %v", wantZipURL, meta["github_zip_url"])
	}
	if meta["github_sha256_url"] != wantZipURL+".sha256" {
		t.Fatalf("expected github_sha256_url=%q, got %v", wantZipURL+".sha256", meta["github_sha256_url"])
	}
	if meta["embedded_available"] != true || meta["embedded_sha256"] != wantSha || meta["embedded_size_bytes"] != len(sampleZip) {
		t.Fatalf("unexpected embedded metadata: %+v", meta)
	}
	if meta["download_path"] != "/api/wire/extension.zip" || meta["install_dir"] != "~/.pocketcontext/extensions/pocketcontext-wire" {
		t.Fatalf("unexpected paths in metadata: %+v", meta)
	}

	// 5. Version change bypasses throttle immediately -> update_available becomes false.
	now = now.Add(10 * time.Second)
	RecordExtensionVersion(app, "0.7.0", "Laptop Chrome")
	st4 := readExtensionClientStatus(app)
	if st4.Version != "0.7.0" || st4.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected immediate write on version change, got %+v", st4)
	}
	metaUpToDate := ExtensionMetadata(app)
	if metaUpToDate["update_available"] != false {
		t.Fatalf("expected update_available=false for 0.7.0 == 0.7.0, got %+v", metaUpToDate)
	}

	// 6. Dev/untagged version omits GitHub URLs and never reports update_available.
	RecordExtensionVersion(app, "0.6.0", "Laptop Chrome")
	buildinfo.Version = "dev"
	metaDev := ExtensionMetadata(app)
	if metaDev["github_release_tag"] != "" || metaDev["github_zip_url"] != "" || metaDev["github_sha256_url"] != "" {
		t.Fatalf("expected empty GitHub URLs for dev version, got %+v", metaDev)
	}
	if metaDev["update_available"] != false {
		t.Fatalf("expected update_available=false for dev version, got %+v", metaDev)
	}

	// 7. Dirty/suffixed version also omits GitHub URLs.
	buildinfo.Version = "0.7.0-dirty"
	metaDirty := ExtensionMetadata(app)
	if metaDirty["github_zip_url"] != "" || metaDirty["update_available"] != false {
		t.Fatalf("expected empty GitHub URL and update_available=false for dirty version, got %+v", metaDirty)
	}

	// 8. Very long version is truncated to 40 chars; empty is no-op.
	longVer := strings.Repeat("a", 60)
	RecordExtensionVersion(app, longVer, "Long")
	if got := readExtensionClientStatus(app).Version; len(got) != 40 {
		t.Fatalf("expected truncated length 40, got %d (%q)", len(got), got)
	}
}

func TestIngestPingRecordsExtensionVersionAndReturnsServerVersion(t *testing.T) {
	app, mux := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	t.Cleanup(func() { buildinfo.Version = origVersion })
	buildinfo.Version = "0.7.0"

	plainToken, _, err := CreateIngestToken(app, "Desktop Chrome")
	if err != nil {
		t.Fatalf("create ingest token: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set("X-Wire-Ingest-Token", plainToken)
	req.Header.Set(ExtensionVersionHeader, "0.6.1")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/ping, got %d: %s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode ping json: %v", err)
	}
	if payload["version"] != "0.7.0" {
		t.Fatalf("expected ping version=0.7.0, got %+v", payload)
	}
	if payload["label"] != "Desktop Chrome" {
		t.Fatalf("expected ping label=Desktop Chrome, got %+v", payload)
	}

	st := readExtensionClientStatus(app)
	if st.Version != "0.6.1" || st.TokenLabel != "Desktop Chrome" || st.SeenAt == "" {
		t.Fatalf("expected recorded extension version 0.6.1, got %+v", st)
	}
}

func TestExtensionBundleDownloadRouteAuthAndPayload(t *testing.T) {
	app, mux := newExtensionTestApp(t)
	_, ownerToken := createTestOwner(t, app, "owner@example.com", "StrongOwnerPass123!")

	origVersion := buildinfo.Version
	origFS := extensionBundleFS
	t.Cleanup(func() {
		buildinfo.Version = origVersion
		extensionBundleFS = origFS
	})

	// 1. Unauthenticated request is rejected with 401.
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/wire/extension.zip", nil)
	recUnauth := httptest.NewRecorder()
	mux.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/wire/extension.zip, got %d: %s", recUnauth.Code, recUnauth.Body.String())
	}

	// 2. Authenticated request when bundle is absent returns 404 JSON.
	extensionBundleFS = fstest.MapFS{}
	reqMissing := httptest.NewRequest(http.MethodGet, "/api/wire/extension.zip", nil)
	reqMissing.Header.Set("Authorization", ownerToken)
	recMissing := httptest.NewRecorder()
	mux.ServeHTTP(recMissing, reqMissing)
	if recMissing.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when embedded zip absent, got %d: %s", recMissing.Code, recMissing.Body.String())
	}
	if !strings.Contains(recMissing.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("expected JSON error for missing zip, got Content-Type=%q", recMissing.Header().Get("Content-Type"))
	}

	// 3. Authenticated request when bundle is present serves valid ZIP with SHA-256 header.
	buildinfo.Version = "0.7.0"
	sampleZip := makeSampleZipBytes(t, "0.7.0")
	sum := sha256.Sum256(sampleZip)
	wantSha := hex.EncodeToString(sum[:])
	extensionBundleFS = fstest.MapFS{
		extensionBundleAssetPath: &fstest.MapFile{Data: sampleZip},
	}

	reqOK := httptest.NewRequest(http.MethodGet, "/api/wire/extension.zip", nil)
	reqOK.Header.Set("Authorization", ownerToken)
	recOK := httptest.NewRecorder()
	mux.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200 when embedded zip present, got %d: %s", recOK.Code, recOK.Body.String())
	}
	if recOK.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected Cache-Control=no-store, got %q", recOK.Header().Get("Cache-Control"))
	}
	if recOK.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("expected Content-Type=application/zip, got %q", recOK.Header().Get("Content-Type"))
	}
	if got := recOK.Header().Get("Content-Disposition"); got != `attachment; filename="pocketcontext-wire-extension-v0.7.0.zip"` {
		t.Fatalf("unexpected Content-Disposition: %q", got)
	}
	if got := recOK.Header().Get("X-Extension-SHA256"); got != wantSha {
		t.Fatalf("expected X-Extension-SHA256=%q, got %q", wantSha, got)
	}
	zr, err := zip.NewReader(bytes.NewReader(recOK.Body.Bytes()), int64(recOK.Body.Len()))
	if err != nil || len(zr.File) != 1 || zr.File[0].Name != "manifest.json" {
		t.Fatalf("expected valid ZIP containing manifest.json, err=%v", err)
	}
}

func TestWorkspaceInfoIncludesExtensionMetadata(t *testing.T) {
	app, _ := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	t.Cleanup(func() { buildinfo.Version = origVersion })
	buildinfo.Version = "0.7.0"
	RecordExtensionVersion(app, "0.6.0", "Test Browser")

	raw, err := DispatchRead(app, nil, "workspace.info", map[string]any{})
	if err != nil {
		t.Fatalf("workspace.info failed: %v", err)
	}
	info, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("expected map[string]any from workspace.info, got %T", raw)
	}
	ext, ok := info["extension"].(map[string]any)
	if !ok {
		t.Fatalf("expected extension metadata map in workspace.info, got %#v", info["extension"])
	}
	if ext["app_version"] != "0.7.0" || ext["last_seen_version"] != "0.6.0" || ext["update_available"] != true {
		t.Fatalf("unexpected workspace.info extension payload: %+v", ext)
	}
	if ext["github_repo"] != "pocketcontext-labs/pocketcontext-wire" {
		t.Fatalf("unexpected github_repo: %v", ext["github_repo"])
	}
}

func TestReadOnlyIngestRoutesPerformZeroSQLiteWrites(t *testing.T) {
	app, mux := newExtensionTestApp(t)

	origExtNow := extensionNow
	origTokNow := tokenNow
	t.Cleanup(func() {
		extensionNow = origExtNow
		tokenNow = origTokNow
	})

	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	extensionNow = func() time.Time { return now }
	tokenNow = func() time.Time { return now }

	plainToken, tokenMeta, err := CreateIngestToken(app, "Work Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	// First GET /api/ingest/ping records initial extension version (missing -> written once),
	// while leaving ingest_tokens.last_used_at completely untouched.
	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set("X-Wire-Ingest-Token", plainToken)
	req.Header.Set(ExtensionVersionHeader, "0.7.1")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("initial ping failed: %d %s", rec.Code, rec.Body.String())
	}

	tokRec, err := app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if err != nil {
		t.Fatalf("find token record: %v", err)
	}
	if tokRec.GetString("last_used_at") != "" {
		t.Fatalf("expected GET /api/ingest/ping not to touch last_used_at, got %q", tokRec.GetString("last_used_at"))
	}
	initialStatus := readExtensionClientStatus(app)
	if initialStatus.Version != "0.7.1" || initialStatus.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected initial extension version 0.7.1, got %+v", initialStatus)
	}

	// Snapshot SQLite database + WAL bytes before steady-state read-only GET traffic.
	readDBSnapshot := func() ([]byte, []byte) {
		mainBytes, _ := os.ReadFile(filepath.Join(app.DataDir(), "data.db"))
		walBytes, _ := os.ReadFile(filepath.Join(app.DataDir(), "data.db-wal"))
		return mainBytes, walBytes
	}
	beforeMain, beforeWAL := readDBSnapshot()

	// Advance clock by 2 hours (well past the 1h POST throttle) and send repeated GETs.
	now = now.Add(2 * time.Hour)
	for i := 0; i < 5; i++ {
		for _, target := range []string{"/api/ingest/sync-backlog?limit=5&wait=0", "/api/ingest/ping"} {
			r := httptest.NewRequest(http.MethodGet, target, nil)
			r.Header.Set("X-Wire-Ingest-Token", plainToken)
			r.Header.Set(ExtensionVersionHeader, "0.7.1")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != http.StatusOK {
				t.Fatalf("GET %s failed: %d %s", target, w.Code, w.Body.String())
			}
		}
	}

	afterMain, afterWAL := readDBSnapshot()
	if !bytes.Equal(beforeMain, afterMain) || !bytes.Equal(beforeWAL, afterWAL) {
		t.Fatalf("expected zero SQLite writes on steady-state GET /api/ingest/sync-backlog and /api/ingest/ping (main changed=%v, wal changed=%v)",
			!bytes.Equal(beforeMain, afterMain), !bytes.Equal(beforeWAL, afterWAL))
	}

	tokRec, err = app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if err != nil {
		t.Fatalf("reload token record: %v", err)
	}
	if tokRec.GetString("last_used_at") != "" {
		t.Fatalf("expected last_used_at to remain empty after repeated GETs, got %q", tokRec.GetString("last_used_at"))
	}
	afterStatus := readExtensionClientStatus(app)
	if afterStatus.SeenAt != initialStatus.SeenAt {
		t.Fatalf("expected extension_client_status.seen_at to stay %q after repeated GETs, got %q", initialStatus.SeenAt, afterStatus.SeenAt)
	}

	// Changing X-Extension-Version on GET updates stored version while still not touching last_used_at.
	rUpgrade := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	rUpgrade.Header.Set("X-Wire-Ingest-Token", plainToken)
	rUpgrade.Header.Set(ExtensionVersionHeader, "0.7.2")
	wUpgrade := httptest.NewRecorder()
	mux.ServeHTTP(wUpgrade, rUpgrade)
	if wUpgrade.Code != http.StatusOK {
		t.Fatalf("upgrade ping failed: %d %s", wUpgrade.Code, wUpgrade.Body.String())
	}
	if got := readExtensionClientStatus(app); got.Version != "0.7.2" || got.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected version change on GET to persist 0.7.2, got %+v", got)
	}
	tokRec, _ = app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if tokRec.GetString("last_used_at") != "" {
		t.Fatalf("expected GET with new version not to touch last_used_at, got %q", tokRec.GetString("last_used_at"))
	}

	// POST /api/ingest/batch touches last_used_at once, then throttles both last_used_at and seen_at for 1 hour.
	postBatch := func() {
		r := httptest.NewRequest(http.MethodPost, "/api/ingest/batch", strings.NewReader(`{"source":"extension"}`))
		r.Header.Set("X-Wire-Ingest-Token", plainToken)
		r.Header.Set(ExtensionVersionHeader, "0.7.2")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("POST /api/ingest/batch failed: %d %s", w.Code, w.Body.String())
		}
	}

	firstPostAt := now
	postBatch()
	tokRec, _ = app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if tokRec.GetString("last_used_at") != firstPostAt.Format(time.RFC3339) {
		t.Fatalf("expected first POST to set last_used_at=%s, got %q", firstPostAt.Format(time.RFC3339), tokRec.GetString("last_used_at"))
	}

	// 30 minutes later: throttled (no update to last_used_at or seen_at).
	now = now.Add(30 * time.Minute)
	postBatch()
	tokRec, _ = app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if tokRec.GetString("last_used_at") != firstPostAt.Format(time.RFC3339) {
		t.Fatalf("expected 30m POST to throttle last_used_at at %s, got %q", firstPostAt.Format(time.RFC3339), tokRec.GetString("last_used_at"))
	}
	if got := readExtensionClientStatus(app); got.SeenAt != firstPostAt.Format(time.RFC3339) {
		t.Fatalf("expected 30m POST to throttle seen_at at %s, got %q", firstPostAt.Format(time.RFC3339), got.SeenAt)
	}

	// 61 minutes after first POST: both last_used_at and seen_at advance.
	now = firstPostAt.Add(61 * time.Minute)
	postBatch()
	tokRec, _ = app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if tokRec.GetString("last_used_at") != now.Format(time.RFC3339) {
		t.Fatalf("expected >1h POST to update last_used_at=%s, got %q", now.Format(time.RFC3339), tokRec.GetString("last_used_at"))
	}
	if got := readExtensionClientStatus(app); got.SeenAt != now.Format(time.RFC3339) {
		t.Fatalf("expected >1h POST to update seen_at=%s, got %q", now.Format(time.RFC3339), got.SeenAt)
	}
}
