package wireruntime

import (
	"fmt"
	"strings"
	"testing"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

func TestMirrorTextFieldLimits(t *testing.T) {
	app, _ := newTestApp(t)

	violations, err := mirror.CheckTextFieldLimits(app, mirror.TextFieldLintOptions{})
	if err != nil {
		t.Fatalf("CheckTextFieldLimits failed: %v", err)
	}
	if len(violations) > 0 {
		t.Fatalf("schema TextField.Max violations:\n%s", strings.Join(violations, "\n"))
	}
}

func TestMirrorMemoryBudget(t *testing.T) {
	app, _ := newTestApp(t)

	const softLimit = int64(140 << 20)
	const maxHeapInuse = uint64(120 << 20)

	rep, err := mirror.CheckMemoryBudget(softLimit, maxHeapInuse, func() error {
		bigAvatar := "data:image/webp;base64," + strings.Repeat("A", 12000)
		longBody := strings.Repeat("Telegram history payload line. ", 150)
		chats := make([]ChatInput, 0, 20)
		contacts := make([]ContactInput, 0, 20)
		msgs := make([]MessageInput, 0, 100)
		for i := 0; i < 20; i++ {
			id := fmt.Sprintf("90000%d", i)
			chats = append(chats, ChatInput{
				ChatKey:    id,
				ChatType:   "dm",
				Title:      fmt.Sprintf("Contact %d", i),
				AvatarData: bigAvatar,
			})
			contacts = append(contacts, ContactInput{
				TelegramID: id,
				FullName:   fmt.Sprintf("Contact %d", i),
				AvatarData: bigAvatar,
			})
			for j := 0; j < 5; j++ {
				msgs = append(msgs, MessageInput{
					ChatKey:    id,
					ChatType:   "dm",
					ChatTitle:  fmt.Sprintf("Contact %d", i),
					MessageUID: fmt.Sprintf("%d", i*100+j),
					SenderName: fmt.Sprintf("Contact %d", i),
					Body:       longBody,
					SentAt:     fmt.Sprintf("2026-12-27T12:%02d:%02dZ", i%60, j%60),
				})
			}
		}
		_, err := IngestBatch(app, IngestBatchRequest{
			Source:   "extension",
			Surface:  "telegram_web_a",
			Chats:    chats,
			Contacts: contacts,
			Messages: msgs,
		}, "extension")
		return err
	})
	if err != nil {
		t.Fatalf("CheckMemoryBudget failed (report=%+v): %v", rep, err)
	}
}
