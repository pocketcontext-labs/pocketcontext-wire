package wireruntime

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEnrichmentQueueEndpointAndPrioritization(t *testing.T) {
	app, mux := newTestApp(t)

	// Seed chats (some with 0 messages, one already populated, one title-only unnavigable)
	// and contacts (one with no chat row, one already covered by a chat row).
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_k",
		Chats: []ChatInput{
			{
				ChatKey:            "111222",
				ChatType:           "dm",
				Title:              "Secret DM Title",
				LastMessageAt:      "2026-12-27T12:00:00Z",
				LastMessagePreview: "Private DM preview text",
				Notes:              "Confidential owner note",
			},
			{
				ChatKey:            "-100999888",
				ChatType:           "group",
				Title:              "Builders Group",
				LastMessageAt:      "2026-12-27T11:00:00Z",
				LastMessagePreview: "Group preview",
			},
			{
				ChatKey:       "-100777666",
				ChatType:      "channel",
				Title:         "Wire News",
				Username:      "wirenews",
				LastMessageAt: "2026-12-27T10:00:00Z",
			},
			{
				ChatKey:  "",
				ChatType: "dm",
				Title:    "Title Only Chat",
			},
		},
		Messages: []MessageInput{
			{
				ChatKey:    "333444",
				ChatType:   "dm",
				ChatTitle:  "Already Populated DM",
				MessageUID: "9",
				SenderName: "Populated Person",
				Body:       "Older captured message",
				SentAt:     "2026-12-27T08:00:00Z",
			},
			{
				ChatKey:    "333444",
				ChatType:   "dm",
				ChatTitle:  "Already Populated DM",
				MessageUID: "102",
				SenderName: "Populated Person",
				Body:       "Already captured message",
				SentAt:     "2026-12-27T09:00:00Z",
			},
		},
		Contacts: []ContactInput{
			{
				TelegramID: "555666",
				Username:   "ada_wire",
				FullName:   "Ada Private Name",
				Phone:      "+39 333 000 1111",
				Bio:        "Private bio",
			},
			{
				TelegramID: "111222",
				FullName:   "Already In Chats",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch seed failed: %v", err)
	}

	// Unauthenticated request must return 401.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauthRec.Code)
	}

	plainToken, meta, err := CreateIngestToken(app, "Autopilot Test")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	// Default variant (k) returns all 4 kinds ordered dms -> groups -> channels -> contacts.
	req := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue?limit=20", nil)
	req.Header.Set("X-Wire-Ingest-Token", plainToken)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	rawBody := rec.Body.String()
	for _, forbidden := range []string{
		"Secret DM Title",
		"Private DM preview text",
		"Confidential owner note",
		"Ada Private Name",
		"+39 333 000 1111",
		"Private bio",
		"Already captured message",
	} {
		if strings.Contains(rawBody, forbidden) {
			t.Fatalf("enrichment-queue leaked private text %q in body: %s", forbidden, rawBody)
		}
	}

	var resp EnrichmentQueueResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if len(resp.Items) != 4 {
		t.Fatalf("expected 4 enrichment items, got %d: %+v", len(resp.Items), resp.Items)
	}
	wantURLs := []string{
		"https://web.telegram.org/k/#111222",
		"https://web.telegram.org/k/#-100999888",
		"https://web.telegram.org/k/#-100777666",
		"https://web.telegram.org/k/#555666",
	}
	wantKinds := []EnrichmentKind{
		EnrichmentKindDMs,
		EnrichmentKindGroups,
		EnrichmentKindChannels,
		EnrichmentKindContacts,
	}
	for i := range wantURLs {
		if resp.Items[i].URL != wantURLs[i] || resp.Items[i].Kind != wantKinds[i] {
			t.Fatalf("item[%d] = %+v, want kind=%s url=%s", i, resp.Items[i], wantKinds[i], wantURLs[i])
		}
	}
	if resp.Counts["dms"] != 1 || resp.Counts["groups"] != 1 || resp.Counts["channels"] != 1 || resp.Counts["contacts"] != 1 {
		t.Fatalf("unexpected counts: %+v", resp.Counts)
	}
	wm, ok := resp.ChatWatermarks["tg:333444"]
	if !ok {
		t.Fatalf("expected chat_watermarks entry for tg:333444, got %+v", resp.ChatWatermarks)
	}
	if wm.MessageCount != 2 || wm.LatestMsgUID != "102" || wm.OldestMsgUID != "9" {
		t.Fatalf("unexpected watermark for tg:333444: %+v", wm)
	}
	if len(wm.KnownMsgUIDs) != 2 || wm.KnownMsgUIDs[0] != "102" || wm.KnownMsgUIDs[1] != "9" {
		t.Fatalf("unexpected known_msg_uids: %+v", wm.KnownMsgUIDs)
	}
	if _, hasEmpty := resp.ChatWatermarks["tg:111222"]; hasEmpty {
		t.Fatalf("chat with 0 messages should not appear in chat_watermarks: %+v", resp.ChatWatermarks)
	}

	// Web A variant + kinds filter
	reqA := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue?kinds=channels,contacts&variant=a&limit=10", nil)
	reqA.Header.Set("X-Wire-Ingest-Token", plainToken)
	recA := httptest.NewRecorder()
	mux.ServeHTTP(recA, reqA)
	if recA.Code != http.StatusOK {
		t.Fatalf("expected 200 for variant=a, got %d", recA.Code)
	}
	var respA EnrichmentQueueResponse
	if err := json.Unmarshal(recA.Body.Bytes(), &respA); err != nil {
		t.Fatalf("unmarshal variant=a: %v", err)
	}
	if len(respA.Items) != 2 || respA.Items[0].URL != "https://web.telegram.org/a/#-100777666" || respA.Items[1].URL != "https://web.telegram.org/a/#555666" {
		t.Fatalf("unexpected variant=a items: %+v", respA.Items)
	}

	// Revoked token must fail with 401.
	if _, err := RevokeIngestToken(app, meta.ID); err != nil {
		t.Fatalf("RevokeIngestToken: %v", err)
	}
	revokedReq := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue", nil)
	revokedReq.Header.Set("X-Wire-Ingest-Token", plainToken)
	revokedRec := httptest.NewRecorder()
	mux.ServeHTTP(revokedRec, revokedReq)
	if revokedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for revoked token, got %d", revokedRec.Code)
	}
}

func TestSanitizeTelegramEnrichmentURLSecurity(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"https://web.telegram.org/k/#123456", "https://web.telegram.org/k/#123456"},
		{"https://web.telegram.org/k/#-1001234567890", "https://web.telegram.org/k/#-1001234567890"},
		{"https://web.telegram.org/a/#@PocketContext", "https://web.telegram.org/a/#@pocketcontext"},
		{"https://web.telegram.org/a#-98765", "https://web.telegram.org/a/#-98765"},
	}
	for _, tc := range valid {
		if got := SanitizeTelegramEnrichmentURL(tc.in); got != tc.want {
			t.Errorf("SanitizeTelegramEnrichmentURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	invalid := []string{
		"",
		"http://web.telegram.org/k/#123456",
		"https://evil.example/k/#123456",
		"https://web.telegram.org/k/",
		"https://web.telegram.org/k/#",
		"https://web.telegram.org/k/?foo=1#123456",
		"https://web.telegram.org/k/#@login",
		"https://web.telegram.org/k/#@settings",
		"https://web.telegram.org/k/#../settings",
		"https://web.telegram.org/k/#123?evil=1",
		"https://user@web.telegram.org/k/#123456",
		"https://web.telegram.org:8443/k/#123456",
		"https://web.telegram.org/z/#123456",
		"javascript:alert(1)",
	}
	for _, raw := range invalid {
		if got := SanitizeTelegramEnrichmentURL(raw); got != "" {
			t.Errorf("SanitizeTelegramEnrichmentURL(%q) = %q, want empty", raw, got)
		}
	}
}
