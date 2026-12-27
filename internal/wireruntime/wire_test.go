package wireruntime

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
)

func newTestApp(t *testing.T) (*tests.TestApp, http.Handler) {
	t.Helper()
	app, err := tests.NewTestApp()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Cleanup)

	r := router.NewRouter(func(w http.ResponseWriter, req *http.Request) (*core.RequestEvent, router.EventCleanupFunc) {
		ev := &core.RequestEvent{App: app}
		ev.Response = w
		ev.Request = req
		return ev, nil
	})
	se := &core.ServeEvent{App: app, Router: r}
	fakeFS := fstest.MapFS{
		"index.html":           &fstest.MapFile{Data: []byte(`<!doctype html><html><body>Wire</body></html>`)},
		"favicon.ico":          &fstest.MapFile{Data: []byte("ico")},
		"manifest.webmanifest": &fstest.MapFile{Data: []byte(`{"name":"Wire"}`)},
	}
	registerAuthenticatedRoutes(se)
	registerIngestRoutes(se)
	registerReaderRoutes(se, fakeFS)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux
}

func TestIngestDedupAndChatPreviewOrdering(t *testing.T) {
	app, _ := newTestApp(t)

	res, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_k",
		PageURL: "https://web.telegram.org/k/#-1001234567890",
		Chats: []ChatInput{{
			ChatKey:     "-1001234567890",
			ChatType:    "group",
			Title:       "PocketContext Builders",
			Username:    "@pcbuilders",
			MemberCount: 42,
		}},
		Messages: []MessageInput{
			{
				ChatKey:        "-1001234567890",
				ChatTitle:      "PocketContext Builders",
				ChatType:       "group",
				MessageUID:     "502",
				SenderUsername: "@ada_l",
				SenderName:     "Ada Lovelace",
				Body:           "Latest message on Drop v2",
				SentAt:         "2026-12-27T14:15:00Z",
				SentPrecision:  "exact",
			},
			{
				ChatKey:        "-1001234567890",
				ChatTitle:      "PocketContext Builders",
				ChatType:       "group",
				MessageUID:     "501",
				SenderUsername: "@grace_h",
				SenderName:     "Grace Hopper",
				Body:           "Earlier message from yesterday",
				SentAt:         "2026-12-26T10:00:00Z",
				SentPrecision:  "exact",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}
	if res.Counts["chats"] != 1 || res.Counts["messages"] != 2 {
		t.Fatalf("unexpected counts: %+v", res.Counts)
	}

	// Re-ingest same message without UID (fallback DOM scan) — must NOT duplicate.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Messages: []MessageInput{{
			ChatKey:    "-1001234567890",
			ChatTitle:  "PocketContext Builders",
			SenderName: "Ada Lovelace",
			Body:       "Latest message on Drop v2",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("second IngestBatch failed: %v", err)
	}

	chats, err := app.FindAllRecords("chats")
	if err != nil || len(chats) != 1 {
		t.Fatalf("expected 1 chat, got %d (%v)", len(chats), err)
	}
	if got := chats[0].GetString("last_message_preview"); got != "Latest message on Drop v2" {
		t.Fatalf("older message overwrote preview: got %q", got)
	}
	nMsgs, err := app.CountRecords("messages")
	if err != nil || nMsgs != 2 {
		t.Fatalf("expected 2 deduplicated messages, got %d (%v)", nMsgs, err)
	}
}

func TestImportTelegramJSON(t *testing.T) {
	app, _ := newTestApp(t)

	exportJSON := `{
		"contacts": {
			"list": [
				{"first_name": "Ada", "last_name": "Lovelace", "phone_number": "+44 7700 900123"}
			]
		},
		"chats": {
			"list": [
				{
					"name": "Ada Lovelace",
					"type": "personal_chat",
					"id": 998877,
					"messages": [
						{
							"id": 10,
							"type": "message",
							"date": "2026-12-27T11:30:00",
							"date_unixtime": "1798371000",
							"from": "Ada Lovelace",
							"from_id": "user998877",
							"text": ["Check out ", {"type": "link", "text": "https://www.pocketcontext.com"}]
						}
					]
				}
			]
		}
	}`

	res, err := ImportTelegramJSON(app, "result.json", []byte(exportJSON))
	if err != nil {
		t.Fatalf("ImportTelegramJSON failed: %v", err)
	}
	if res.Counts["contacts"] != 1 || res.Counts["chats"] != 1 || res.Counts["messages"] != 1 {
		t.Fatalf("unexpected import counts: %+v", res.Counts)
	}

	// Idempotent re-import.
	if _, err := ImportTelegramJSON(app, "result.json", []byte(exportJSON)); err != nil {
		t.Fatalf("second import failed: %v", err)
	}
	if n, _ := app.CountRecords("messages"); n != 1 {
		t.Fatalf("expected 1 message after idempotent re-import, got %d", n)
	}
}

func TestIngestTokenWriteOnlyAndReaderIcons(t *testing.T) {
	app, mux := newTestApp(t)

	plain, meta, err := CreateIngestToken(app, "Mac Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}
	if !strings.HasPrefix(plain, "wire_ing_") {
		t.Fatalf("unexpected token prefix: %q", plain)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set("X-Wire-Ingest-Token", plain)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/ping, got %d: %s", rec.Code, rec.Body.String())
	}

	body := `{"source":"extension","surface":"telegram_web_k","chats":[{"chat_key":"-1001","chat_type":"channel","title":"News"}],"messages":[{"chat_key":"-1001","message_uid":"1","sender_name":"News","body":"Hello Telegram"}]}`
	req = httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewBufferString(body))
	req.Header.Set("X-Wire-Ingest-Token", plain)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/batch, got %d: %s", rec.Code, rec.Body.String())
	}

	// Token must be refused on /api/wire/read.
	req = httptest.NewRequest(http.MethodPost, "/api/wire/read", bytes.NewBufferString(`{"op":"stats.overview"}`))
	req.Header.Set("X-Wire-Ingest-Token", plain)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized && rec.Code != http.StatusForbidden {
		t.Fatalf("write-only ingest token must be refused on /api/wire/read, got %d", rec.Code)
	}

	if _, err := RevokeIngestToken(app, meta.ID); err != nil {
		t.Fatalf("RevokeIngestToken: %v", err)
	}
	req = httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewBufferString(body))
	req.Header.Set("X-Wire-Ingest-Token", plain)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token must return 401, got %d", rec.Code)
	}

	// Reader icons
	req = httptest.NewRequest(http.MethodGet, "/favicon.ico?v=123", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/x-icon" {
		t.Fatalf("unexpected favicon response: %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
}
