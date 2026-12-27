package wireruntime

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

type tgExportRoot struct {
	Name     string        `json:"name"`
	Type     string        `json:"type"`
	ID       any           `json:"id"`
	Messages []tgExportMsg `json:"messages"`
	Chats    *struct {
		List []tgExportChat `json:"list"`
	} `json:"chats"`
	Contacts *struct {
		List []tgExportContact `json:"list"`
	} `json:"contacts"`
}

type tgExportChat struct {
	Name     string        `json:"name"`
	Type     string        `json:"type"`
	ID       any           `json:"id"`
	Messages []tgExportMsg `json:"messages"`
}

type tgExportContact struct {
	FirstName   string `json:"first_name"`
	LastName    string `json:"last_name"`
	PhoneNumber string `json:"phone_number"`
}

type tgExportMsg struct {
	ID            any    `json:"id"`
	Type          string `json:"type"`
	Date          string `json:"date"`
	DateUnixtime  string `json:"date_unixtime"`
	From          string `json:"from"`
	FromID        string `json:"from_id"`
	ForwardedFrom string `json:"forwarded_from"`
	ReplyToID     any    `json:"reply_to_message_id"`
	Text          any    `json:"text"`
	MediaType     string `json:"media_type"`
	Photo         string `json:"photo"`
	File          string `json:"file"`
}

// ImportTelegramJSON parses an official Telegram Desktop JSON export (either a
// single-chat result.json or a full account export containing chats.list + contacts.list)
// and ingests all contacts, chats, and messages idempotently via IngestBatch.
func ImportTelegramJSON(app core.App, filename string, raw []byte) (*IngestResult, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil, badRequest("JSON file is empty")
	}

	var root tgExportRoot
	if err := json.Unmarshal([]byte(trimmed), &root); err != nil {
		return nil, badRequest("invalid Telegram JSON export: " + err.Error())
	}

	batch := IngestBatchRequest{
		Source:     "json_import",
		Surface:    "telegram_export",
		PageURL:    strings.TrimSpace(filename),
		ObservedAt: NowUTC(),
	}

	if root.Contacts != nil {
		for _, c := range root.Contacts.List {
			full := strings.TrimSpace(c.FirstName + " " + c.LastName)
			phone := strings.TrimSpace(c.PhoneNumber)
			if full == "" && phone == "" {
				continue
			}
			batch.Contacts = append(batch.Contacts, ContactInput{
				FullName: full,
				Phone:    phone,
			})
		}
	}

	addChat := func(ch tgExportChat) {
		chatIDStr := anyIDString(ch.ID)
		chatType := NormalizeChatType(ch.Type)
		if chatType == "" {
			chatType = "dm"
		}
		chatKey := CanonicalChatKey(chatIDStr, "", ch.Name)
		if chatKey == "" && ch.Name == "" {
			return
		}
		batch.Chats = append(batch.Chats, ChatInput{
			ChatKey:  chatKey,
			ChatType: chatType,
			Title:    strings.TrimSpace(ch.Name),
		})
		for _, m := range ch.Messages {
			if m.Type != "" && m.Type != "message" {
				continue
			}
			body := flattenTelegramText(m.Text)
			mediaType := strings.TrimSpace(m.MediaType)
			if mediaType == "" {
				if m.Photo != "" {
					mediaType = "photo"
				} else if m.File != "" {
					mediaType = "file"
				}
			}
			if body == "" && mediaType == "" {
				continue
			}
			sentAt, prec := parseTelegramExportTime(m.DateUnixtime, m.Date)
			batch.Messages = append(batch.Messages, MessageInput{
				ChatKey:          chatKey,
				ChatTitle:        strings.TrimSpace(ch.Name),
				ChatType:         chatType,
				MessageUID:       anyIDString(m.ID),
				SenderTelegramID: NormalizeTelegramID(m.FromID),
				SenderName:       strings.TrimSpace(m.From),
				Body:             body,
				ReplyToUID:       anyIDString(m.ReplyToID),
				ForwardedFrom:    strings.TrimSpace(m.ForwardedFrom),
				MediaType:        mediaType,
				SentAt:           sentAt,
				SentPrecision:    prec,
				Source:           "json_import",
			})
		}
	}

	if root.Chats != nil && len(root.Chats.List) > 0 {
		for _, ch := range root.Chats.List {
			addChat(ch)
		}
	} else if len(root.Messages) > 0 || root.Name != "" {
		addChat(tgExportChat{
			Name:     root.Name,
			Type:     root.Type,
			ID:       root.ID,
			Messages: root.Messages,
		})
	} else if len(batch.Contacts) == 0 {
		return nil, badRequest("unrecognized Telegram JSON export; expected messages[] or chats.list[]")
	}

	return IngestBatch(app, batch, "json_import")
}

func anyIDString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(x)
	case float64:
		if x == 0 {
			return ""
		}
		return strconv.FormatInt(int64(x), 10)
	case int64:
		if x == 0 {
			return ""
		}
		return strconv.FormatInt(x, 10)
	default:
		return strings.TrimSpace(fmt.Sprint(x))
	}
}

func flattenTelegramText(v any) string {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case []any:
		var b strings.Builder
		for _, item := range x {
			switch part := item.(type) {
			case string:
				b.WriteString(part)
			case map[string]any:
				if t, ok := part["text"].(string); ok {
					b.WriteString(t)
				}
			}
		}
		return strings.TrimSpace(b.String())
	default:
		return ""
	}
}

func parseTelegramExportTime(unixStr, dateStr string) (string, string) {
	if s := strings.TrimSpace(unixStr); s != "" {
		if sec, err := strconv.ParseInt(s, 10, 64); err == nil && sec > 0 {
			return time.Unix(sec, 0).UTC().Format(time.RFC3339), "exact"
		}
	}
	s := strings.TrimSpace(dateStr)
	if s == "" {
		return "", ""
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Format(time.RFC3339), "exact"
		}
	}
	return s, "approximate"
}
