package wireruntime

import (
	"testing"
	"time"
)

func seedGlobalSearchFixture(t *testing.T, now time.Time) func(map[string]any) *GlobalSearchResponse {
	t.Helper()
	app, _ := newTestApp(t)

	tsRecent := now.Add(-2 * 24 * time.Hour).Format(time.RFC3339)   // within 7d
	tsMonth := now.Add(-20 * 24 * time.Hour).Format(time.RFC3339)   // within 30d
	tsQuarter := now.Add(-60 * 24 * time.Hour).Format(time.RFC3339) // within 90d
	tsOld := now.Add(-400 * 24 * time.Hour).Format(time.RFC3339)    // outside 365d

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_a",
		Contacts: []ContactInput{
			{
				TelegramID: "1001",
				Username:   "@ada_l",
				FullName:   "Ada Lovelace",
				Bio:        "Analytical Engine architect working on AI deployment",
				Notes:      "VIP founder contact for launch",
			},
			{
				TelegramID: "1002",
				Username:   "@grace_h",
				FullName:   "Grace Hopper",
				Bio:        "Compiler pioneer in Berlin",
			},
		},
		Chats: []ChatInput{
			{
				ChatKey:            "-100999",
				ChatType:           "group",
				Title:              "PocketContext Builders",
				Username:           "@pcbuilders",
				Description:        "Drop v2 deployment and AI search engineering",
				LastMessageAt:      tsRecent,
				LastMessagePreview: "Shipping faceted search with Drop v2 today",
				Notes:              "Main engineering room",
			},
			{
				ChatKey:            "1002",
				ChatType:           "dm",
				Title:              "Grace Hopper",
				Username:           "@grace_h",
				LastMessageAt:      tsMonth,
				LastMessagePreview: "Old compiler archive note",
			},
		},
		Messages: []MessageInput{
			{
				ChatKey:          "-100999",
				ChatTitle:        "PocketContext Builders",
				ChatType:         "group",
				MessageUID:       "100",
				TopicName:        "Releases",
				SenderTelegramID: "1001",
				SenderUsername:   "@ada_l",
				SenderName:       "Ada Lovelace",
				Body:             "Shipping faceted search with Drop v2 today!",
				MediaType:        "photo",
				SentAt:           tsRecent,
			},
			{
				ChatKey:          "-100999",
				ChatTitle:        "PocketContext Builders",
				ChatType:         "group",
				MessageUID:       "101",
				TopicName:        "General",
				SenderTelegramID: "1002",
				SenderUsername:   "@grace_h",
				SenderName:       "Grace Hopper",
				Body:             "Spam alert: faceted search webinar promo",
				SentAt:           tsMonth,
			},
			{
				ChatKey:    "1002",
				ChatTitle:  "Grace Hopper",
				ChatType:   "dm",
				MessageUID: "102",
				SenderName: "Me",
				Body:       "Following up on Drop v2 deployment metrics",
				SentAt:     tsQuarter,
				IsFromMe:   true,
			},
			{
				ChatKey:          "1002",
				ChatTitle:        "Grace Hopper",
				ChatType:         "dm",
				MessageUID:       "103",
				SenderTelegramID: "1002",
				SenderUsername:   "@grace_h",
				SenderName:       "Grace Hopper",
				Body:             "Legacy Drop v2 design doc from over a year ago",
				SentAt:           tsOld,
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch fixture failed: %v", err)
	}

	// Ensure notes are set on chat & contact cleanly.
	chats, _ := app.FindAllRecords("chats")
	for _, ch := range chats {
		if ch.GetString("title") == "PocketContext Builders" {
			ch.Set("notes", "Main engineering room")
			ch.Set("last_message_at", tsRecent)
			_ = app.Save(ch)
		}
		if ch.GetString("title") == "Grace Hopper" {
			ch.Set("last_message_at", tsMonth)
			_ = app.Save(ch)
		}
	}
	contacts, _ := app.FindAllRecords("contacts")
	for _, ct := range contacts {
		if ct.GetString("full_name") == "Ada Lovelace" {
			ct.Set("notes", "VIP founder contact for launch")
			ct.Set("last_seen_at", tsRecent)
			_ = app.Save(ct)
		}
		if ct.GetString("full_name") == "Grace Hopper" {
			ct.Set("last_seen_at", tsQuarter)
			_ = app.Save(ct)
		}
	}

	exec := func(input map[string]any) *GlobalSearchResponse {
		t.Helper()
		res, err := runGlobalSearchAt(app, input, now)
		if err != nil {
			t.Fatalf("runGlobalSearchAt(%+v) failed: %v", input, err)
		}
		return res
	}
	return exec
}

func TestGlobalSearchPhrasesAndExclude(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	exec := seedGlobalSearchFixture(t, now)

	res := exec(map[string]any{
		"query": `"faceted search" -spam`,
	})
	if res.Total < 1 {
		t.Fatalf("expected at least 1 hit for exact phrase -spam, got %d", res.Total)
	}
	for _, h := range res.Hits {
		if h.Type == "message" && h.SenderName == "Grace Hopper" {
			t.Fatalf("excluded spam message should not be returned: %+v", h)
		}
	}
	foundAdaMsg := false
	for _, h := range res.Hits {
		if h.Type == "message" && h.SenderName == "Ada Lovelace" {
			foundAdaMsg = true
			if h.ChatID == "" || h.ChatTitle != "PocketContext Builders" || h.TopicName != "Releases" || !h.HasMedia {
				t.Fatalf("message hit missing required fields: %+v", h)
			}
		}
	}
	if !foundAdaMsg {
		t.Fatalf("expected Ada's message in results, got %+v", res.Hits)
	}
}

func TestGlobalSearchOperatorsTypeFromHasNoteHasMediaAndMine(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	exec := seedGlobalSearchFixture(t, now)

	// type:contact
	contactRes := exec(map[string]any{"query": "type:contact ada"})
	if contactRes.Total != 1 || contactRes.Hits[0].Type != "contact" {
		t.Fatalf("expected 1 contact hit, got total=%d hits=%+v", contactRes.Total, contactRes.Hits)
	}
	if contactRes.Hits[0].Subtitle != "@ada_l" || !contactRes.Hits[0].HasNote {
		t.Fatalf("expected @ada_l subtitle and has_note=true, got %+v", contactRes.Hits[0])
	}

	// from:ada
	fromRes := exec(map[string]any{"query": "from:ada"})
	if fromRes.Total != 1 || fromRes.Hits[0].Type != "message" || fromRes.Hits[0].SenderName != "Ada Lovelace" {
		t.Fatalf("expected 1 message from Ada, got %+v", fromRes.Hits)
	}

	// has:note -> returns only annotated chat and contact (no messages)
	noteRes := exec(map[string]any{"query": "has:note"})
	if noteRes.Total != 2 {
		t.Fatalf("expected 2 annotated hits (1 chat + 1 contact), got %d: %+v", noteRes.Total, noteRes.Hits)
	}
	for _, h := range noteRes.Hits {
		if !h.HasNote {
			t.Fatalf("hit returned under has:note without HasNote: %+v", h)
		}
	}

	// has:media -> returns only Ada's photo message
	mediaRes := exec(map[string]any{"query": "has:media"})
	if mediaRes.Total != 1 || mediaRes.Hits[0].Type != "message" || !mediaRes.Hits[0].HasMedia {
		t.Fatalf("expected 1 media message hit, got %+v", mediaRes.Hits)
	}

	// is:mine / from_me param -> returns only outgoing message
	mineRes := exec(map[string]any{"query": "is:mine"})
	if mineRes.Total != 1 || !mineRes.Hits[0].IsFromMe {
		t.Fatalf("expected 1 outgoing message hit, got %+v", mineRes.Hits)
	}

	// chat: operator
	chatOpRes := exec(map[string]any{"query": `chat:builders "Drop v2"`})
	if chatOpRes.Total < 2 {
		t.Fatalf("expected chat + message hits in Builders, got %d: %+v", chatOpRes.Total, chatOpRes.Hits)
	}
	for _, h := range chatOpRes.Hits {
		if h.Type == "contact" {
			t.Fatalf("chat: operator should not return contacts: %+v", h)
		}
	}
}

func TestGlobalSearchDateWindowsFacetsAndSorting(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	exec := seedGlobalSearchFixture(t, now)

	// Search "Drop v2" across all dates: matches 3 messages (recent, 60d, 400d) + 1 chat (recent) = 4 hits.
	allRes := exec(map[string]any{
		"query": `"Drop v2"`,
		"sort":  "newest",
	})
	if allRes.Total != 4 {
		t.Fatalf("expected 4 hits for Drop v2 across all dates, got %d: %+v", allRes.Total, allRes.Hits)
	}

	// Verify newest sorting (timestamps non-increasing).
	for i := 1; i < len(allRes.Hits); i++ {
		if allRes.Hits[i].Timestamp > allRes.Hits[i-1].Timestamp {
			t.Fatalf("newest sort violated at index %d: %q > %q", i, allRes.Hits[i].Timestamp, allRes.Hits[i-1].Timestamp)
		}
	}

	// Verify facets structure and counts.
	typeMap := map[string]int{}
	for _, b := range allRes.Facets.Types {
		typeMap[b.Value] = b.Count
	}
	if typeMap["message"] != 3 || typeMap["chat"] != 1 || typeMap["contact"] != 0 {
		t.Fatalf("unexpected type facets: %+v", typeMap)
	}
	dateMap := map[string]int{}
	for _, b := range allRes.Facets.Dates {
		dateMap[b.Value] = b.Count
	}
	if dateMap["7d"] != 2 || dateMap["90d"] != 3 || dateMap["365d"] != 3 {
		t.Fatalf("unexpected date facets: %+v", dateMap)
	}
	if allRes.Facets.Attributes.WithNotes != 1 || allRes.Facets.Attributes.WithMedia != 1 || allRes.Facets.Attributes.FromMe != 1 {
		t.Fatalf("unexpected attribute facets: %+v", allRes.Facets.Attributes)
	}

	// Filter to 7d window -> only recent chat + recent message = 2 hits.
	weekRes := exec(map[string]any{
		"query": `"Drop v2"`,
		"date":  "7d",
	})
	if weekRes.Total != 2 {
		t.Fatalf("expected 2 hits within 7d window, got %d: %+v", weekRes.Total, weekRes.Hits)
	}

	// Filter by types=["message"] while still seeing chat count=1 in type facets!
	msgOnlyRes := exec(map[string]any{
		"query": `"Drop v2"`,
		"types": []any{"message"},
	})
	if msgOnlyRes.Total != 3 {
		t.Fatalf("expected 3 message hits, got %d", msgOnlyRes.Total)
	}
	msgFacetTypes := map[string]int{}
	for _, b := range msgOnlyRes.Facets.Types {
		msgFacetTypes[b.Value] = b.Count
	}
	if msgFacetTypes["chat"] != 1 || msgFacetTypes["message"] != 3 {
		t.Fatalf("type facets should keep sibling type counts when filtering by type: %+v", msgFacetTypes)
	}

	// Verify pagination (limit/offset/has_more).
	page1 := exec(map[string]any{
		"query":  `"Drop v2"`,
		"limit":  float64(2),
		"offset": float64(0),
	})
	if len(page1.Hits) != 2 || !page1.HasMore || page1.Total != 4 {
		t.Fatalf("unexpected page1 pagination: len=%d has_more=%v total=%d", len(page1.Hits), page1.HasMore, page1.Total)
	}
	page2 := exec(map[string]any{
		"query":  `"Drop v2"`,
		"limit":  float64(2),
		"offset": float64(2),
	})
	if len(page2.Hits) != 2 || page2.HasMore {
		t.Fatalf("unexpected page2 pagination: len=%d has_more=%v", len(page2.Hits), page2.HasMore)
	}
}

func TestChatGetAroundMessageID(t *testing.T) {
	app, _ := newTestApp(t)

	msgs := make([]MessageInput, 0, 8)
	for i := 1; i <= 8; i++ {
		msgs = append(msgs, MessageInput{
			ChatKey:    "555111",
			ChatTitle:  "Long Chat",
			ChatType:   "dm",
			MessageUID: string(rune('0' + i)),
			SenderName: "Ada",
			Body:       "Message number",
			SentAt:     time.Date(2026, 12, 20+i, 10, 0, 0, 0, time.UTC).Format(time.RFC3339),
		})
	}
	if _, err := IngestBatch(app, IngestBatchRequest{Source: "extension", Messages: msgs}, "extension"); err != nil {
		t.Fatalf("IngestBatch: %v", err)
	}

	chats, _ := app.FindAllRecords("chats")
	chatID := chats[0].Id
	allMsgs, _ := app.FindAllRecords("messages")
	var oldestID string
	for _, m := range allMsgs {
		if m.GetString("message_uid") == "1" {
			oldestID = m.Id
			break
		}
	}
	if oldestID == "" {
		t.Fatal("could not find oldest message")
	}

	got, _, _, err := listChatMessagesAround(app, chatID, "", oldestID, 3)
	if err != nil {
		t.Fatalf("listChatMessagesAround: %v", err)
	}
	found := false
	for _, m := range got {
		if m["id"] == oldestID {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected oldest message %q to be included in around window, got %d messages", oldestID, len(got))
	}
}
