package wireruntime

import (
	"context"
	"testing"
	"time"
)

func TestSanitizeTelegramSyncURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://web.telegram.org/a/", "https://web.telegram.org/a/"},
		{"https://web.telegram.org/k/", "https://web.telegram.org/k/"},
		{"https://web.telegram.org/a/#123456789", "https://web.telegram.org/a/#123456789"},
		{"https://web.telegram.org/a/#-1001234567890", "https://web.telegram.org/a/#-1001234567890"},
		{"https://web.telegram.org/a/#-1001234567890_42", "https://web.telegram.org/a/#-1001234567890_42"},
		{"https://web.telegram.org/k/#@alice_dev", "https://web.telegram.org/k/#@alice_dev"},
		{"https://evil.example/a/#123", ""},
		{"javascript:alert(1)", ""},
		{"https://web.telegram.org/a/?foo=bar#123", ""},
		{"https://web.telegram.org/a/#-1001234567890_-5", ""},
		{"https://web.telegram.org/a/#@settings", ""},
	}
	for _, tc := range cases {
		if got := SanitizeTelegramSyncURL(tc.in); got != tc.want {
			t.Errorf("SanitizeTelegramSyncURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestSyncBacklogLifecycleAndInstantWake(t *testing.T) {
	app, _ := newTestApp(t)

	// Seed a Forum supergroup with topic_id + a contact + an ingest run on Web A.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_a",
		PageURL: "https://web.telegram.org/a/#-1001999888777",
		Chats: []ChatInput{
			{
				ChatKey:     "tg:-1001999888777",
				ChatType:    "group",
				Title:       "Circuit Members",
				MemberCount: 145,
			},
		},
		Topics: []ChatTopicInput{
			{
				ChatKey:   "tg:-1001999888777",
				TopicID:   "42",
				Title:     "General Chat",
				ListOrder: 1,
			},
		},
		Contacts: []ContactInput{
			{
				TelegramID: "555000111",
				Username:   "luca_bertelli",
				FullName:   "Luca Bertelli",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("seed ingest failed: %v", err)
	}

	chats, err := app.FindRecordsByFilter("chats", "chat_key = 'tg:-1001999888777'", "", 1, 0)
	if err != nil || len(chats) == 0 {
		t.Fatalf("expected seeded chat, err=%v", err)
	}
	chatID := chats[0].Id

	// Verify instant wake signal: a waiting listener unblocks immediately on EnqueueSyncRequest.
	woke := make(chan time.Duration, 1)
	go func() {
		start := time.Now()
		WaitForSyncBacklog(context.Background(), 3*time.Second)
		woke <- time.Since(start)
	}()
	time.Sleep(30 * time.Millisecond)

	req, err := EnqueueSyncRequest(app, map[string]any{
		"kind":       "topic",
		"chat_id":    chatID,
		"topic_name": "General Chat",
	})
	if err != nil {
		t.Fatalf("EnqueueSyncRequest failed: %v", err)
	}
	if req.TelegramURL != "https://web.telegram.org/a/#-1001999888777_42" {
		t.Fatalf("unexpected topic telegram_url: %q", req.TelegramURL)
	}
	if req.Status != "pending" {
		t.Fatalf("expected pending status, got %q", req.Status)
	}

	select {
	case elapsed := <-woke:
		if elapsed > 800*time.Millisecond {
			t.Fatalf("expected instant wake, took %v", elapsed)
		}
	case <-time.After(1 * time.Second):
		t.Fatal("WaitForSyncBacklog did not wake on EnqueueSyncRequest")
	}

	// Dedup identical rapid request within 12s.
	dup, err := EnqueueSyncRequest(app, map[string]any{
		"kind":       "topic",
		"chat_id":    chatID,
		"topic_name": "General Chat",
	})
	if err != nil {
		t.Fatalf("dedup EnqueueSyncRequest failed: %v", err)
	}
	if dup.ID != req.ID {
		t.Fatalf("expected dedup to reuse pending id %q, got %q", req.ID, dup.ID)
	}

	// Extension reads PII-free backlog.
	backlog, err := ListPendingSyncBacklog(app, 10)
	if err != nil {
		t.Fatalf("ListPendingSyncBacklog failed: %v", err)
	}
	if backlog.PendingCount != 1 || len(backlog.Items) != 1 {
		t.Fatalf("expected 1 pending item, got count=%d len=%d", backlog.PendingCount, len(backlog.Items))
	}
	if backlog.Items[0].TopicID != "42" || backlog.Items[0].TelegramURL != "https://web.telegram.org/a/#-1001999888777_42" {
		t.Fatalf("unexpected backlog item: %+v", backlog.Items[0])
	}

	// Claim and complete via AckSyncRequest.
	claimed, err := AckSyncRequest(app, req.ID, "claimed", "")
	if err != nil || claimed.Status != "claimed" || claimed.ClaimedAt == "" {
		t.Fatalf("claim failed: %+v err=%v", claimed, err)
	}
	done, err := AckSyncRequest(app, req.ID, "done", "Synced 22 messages")
	if err != nil || done.Status != "done" || done.ResultSummary != "Synced 22 messages" || done.CompletedAt == "" {
		t.Fatalf("done failed: %+v err=%v", done, err)
	}

	// Backlog should now be empty.
	after, err := ListPendingSyncBacklog(app, 10)
	if err != nil {
		t.Fatalf("ListPendingSyncBacklog after done failed: %v", err)
	}
	if after.PendingCount != 0 || len(after.Items) != 0 {
		t.Fatalf("expected empty backlog after done, got %+v", after)
	}
}
