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

func TestChatGetLatestFirstAndScrollUpPagination(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_k",
		Messages: []MessageInput{
			{ChatKey: "4242", ChatTitle: "Valery", ChatType: "dm", MessageUID: "101", SenderName: "Valery", Body: "First older message", SentAt: "2026-12-27T18:48:00Z"},
			{ChatKey: "4242", ChatTitle: "Valery", ChatType: "dm", MessageUID: "102", SenderName: "Me", Body: "Second reply", SentAt: "2026-12-27T14:20:00Z", IsFromMe: true},
			{ChatKey: "4242", ChatTitle: "Valery", ChatType: "dm", MessageUID: "103", SenderName: "Valery", Body: "Third latest message", SentAt: "2026-12-27T18:52:00Z"},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch: %v", err)
	}

	chats, err := app.FindAllRecords("chats")
	if err != nil || len(chats) != 1 {
		t.Fatalf("expected 1 chat, got %d (%v)", len(chats), err)
	}
	chatID := chats[0].Id

	// First page (limit=2) returns the 2 newest messages in chronological order (102 -> 103).
	page1, hasMore1, err := listChatMessagesChronological(app, chatID, "", 2, 0)
	if err != nil {
		t.Fatalf("page1: %v", err)
	}
	if !hasMore1 || len(page1) != 2 {
		t.Fatalf("expected hasMore=true and 2 msgs, got hasMore=%v len=%d", hasMore1, len(page1))
	}
	if page1[0]["message_uid"] != "102" || page1[1]["message_uid"] != "103" {
		t.Fatalf("unexpected page1 order: %v, %v", page1[0]["message_uid"], page1[1]["message_uid"])
	}

	// Second page (offset=2, limit=2) returns the older message (101) with hasMore=false.
	page2, hasMore2, err := listChatMessagesChronological(app, chatID, "", 2, 2)
	if err != nil {
		t.Fatalf("page2: %v", err)
	}
	if hasMore2 || len(page2) != 1 || page2[0]["message_uid"] != "101" {
		t.Fatalf("unexpected page2: hasMore=%v msgs=%+v", hasMore2, page2)
	}
}

func TestChatTypePromotionAndChannelProtection(t *testing.T) {
	app, _ := newTestApp(t)

	// 1. Negative peer ID passed with dm fallback must be promoted to group.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Chats: []ChatInput{
			{ChatKey: "-100111222", ChatType: "dm", Title: "Circuit Members"},
			{ChatKey: "-100333444", ChatType: "channel", Title: "AI News", MemberCount: 1200},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("first batch: %v", err)
	}

	// 2. Subsequent sidebar scan sending group for the channel must NOT downgrade channel -> group,
	// and a title-only scan for Circuit Members must NOT create a duplicate row.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Chats: []ChatInput{
			{ChatKey: "-100333444", ChatType: "group", Title: "AI News"},
			{ChatKey: "", ChatType: "dm", Title: "Circuit Members"},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("second batch: %v", err)
	}

	chats, err := app.FindAllRecords("chats")
	if err != nil || len(chats) != 2 {
		t.Fatalf("expected 2 deduplicated chats, got %d (%v)", len(chats), err)
	}
	byKey := map[string]string{}
	for _, ch := range chats {
		byKey[ch.GetString("chat_key")] = ch.GetString("chat_type")
	}
	if byKey["tg:-100111222"] != "group" {
		t.Fatalf("expected negative peer chat to be group, got %q", byKey["tg:-100111222"])
	}
	if byKey["tg:-100333444"] != "channel" {
		t.Fatalf("expected channel not to downgrade to group, got %q", byKey["tg:-100333444"])
	}
}

func TestContactDedupAndSkipSelfMe(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Contacts: []ContactInput{
			{TelegramID: "777111", FullName: "Valery Lavrentiev"},
			{FullName: "Me"},
		},
		Messages: []MessageInput{
			{ChatKey: "777111", ChatType: "dm", ChatTitle: "Valery Lavrentiev", MessageUID: "1", SenderName: "Valery Lavrentiev", Body: "Hi!"},
			{ChatKey: "777111", ChatType: "dm", ChatTitle: "Valery Lavrentiev", MessageUID: "2", SenderName: "Me", Body: "Hello!", IsFromMe: true},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch: %v", err)
	}

	// Also ingest a name-only message in a group from Valery (no sender_telegram_id) — must NOT duplicate.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Messages: []MessageInput{
			{ChatKey: "-100555", ChatType: "group", ChatTitle: "Founders", MessageUID: "9", SenderName: "Valery Lavrentiev", Body: "Hey group!"},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("second IngestBatch: %v", err)
	}

	contacts, err := app.FindAllRecords("contacts")
	if err != nil {
		t.Fatalf("FindAllRecords(contacts): %v", err)
	}
	if len(contacts) != 1 {
		t.Fatalf("expected exactly 1 deduplicated contact (no Me, no duplicate Valery), got %d", len(contacts))
	}
	if contacts[0].GetString("full_name") != "Valery Lavrentiev" || contacts[0].GetString("telegram_id") != "777111" {
		t.Fatalf("unexpected contact: name=%q tg=%q", contacts[0].GetString("full_name"), contacts[0].GetString("telegram_id"))
	}
}

func TestChatListVisualOrderAndPinned(t *testing.T) {
	app, _ := newTestApp(t)

	pinTrue := true
	pinFalse := false
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Chats: []ChatInput{
			{ChatKey: "1", ChatType: "dm", Title: "Valery Lavrentiev", ListOrder: 1, IsPinned: &pinTrue, LastMessageAt: "2026-12-08T12:00:00Z"},
			{ChatKey: "2", ChatType: "dm", Title: "Luca Bertelli", ListOrder: 73, IsPinned: &pinTrue, LastMessageAt: "2026-12-25T12:00:00Z"},
			{ChatKey: "3", ChatType: "dm", Title: "Quinn | Circuit", ListOrder: 145, IsPinned: &pinTrue, LastMessageAt: "2026-11-06T12:00:00Z"},
			{ChatKey: "-1004", ChatType: "group", Title: "Circuit Members", ListOrder: 217, IsPinned: &pinFalse, LastMessageAt: "2026-12-27T17:06:00Z"},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch: %v", err)
	}

	items, err := listChatsVisualOrder(app, "", "", 20, 0)
	if err != nil {
		t.Fatalf("listChatsVisualOrder: %v", err)
	}
	if len(items) != 4 {
		t.Fatalf("expected 4 chats, got %d", len(items))
	}
	wantTitles := []string{"Valery Lavrentiev", "Luca Bertelli", "Quinn | Circuit", "Circuit Members"}
	for i, want := range wantTitles {
		if items[i]["title"] != want {
			t.Fatalf("items[%d].title = %v, want %q", i, items[i]["title"], want)
		}
	}
	if items[0]["is_pinned"] != true || items[3]["is_pinned"] != false {
		t.Fatalf("unexpected pinned flags: [0]=%v [3]=%v", items[0]["is_pinned"], items[3]["is_pinned"])
	}
}

func TestIngestLargeAvatarDataAndLongMessageBody(t *testing.T) {
	app, _ := newTestApp(t)

	// PocketBase's default TextField Max is 5000 chars; verify >10k avatar_data and >8k message body persist cleanly.
	bigAvatar := "data:image/webp;base64," + strings.Repeat("A", 12000)
	longBody := strings.Repeat("Telegram message history line. ", 300) // ~9300 chars

	res, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_a",
		Contacts: []ContactInput{{
			TelegramID: "397420856",
			FullName:   "Luca Bertelli",
			AvatarData: bigAvatar,
		}},
		Chats: []ChatInput{{
			ChatKey:    "397420856",
			ChatType:   "dm",
			Title:      "Luca Bertelli",
			AvatarData: bigAvatar,
		}},
		Messages: []MessageInput{{
			ChatKey:    "397420856",
			ChatType:   "dm",
			ChatTitle:  "Luca Bertelli",
			MessageUID: "999",
			SenderName: "Luca Bertelli",
			Body:       longBody,
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch with >5000 char avatar_data and body failed: %v", err)
	}
	if res.Counts["chats"] != 1 || res.Counts["contacts"] != 1 || res.Counts["messages"] != 1 {
		t.Fatalf("unexpected counts: %+v", res.Counts)
	}
}
