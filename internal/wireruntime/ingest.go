package wireruntime

import (
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// IngestBatch atomically upserts Telegram contacts, chats, and messages with
// deterministic IDs, non-destructive merges, and absence-never-deletes semantics.
func IngestBatch(app core.App, req IngestBatchRequest, defaultSource string) (*IngestResult, error) {
	source := strings.TrimSpace(req.Source)
	if source == "" {
		source = defaultSource
	}
	if source == "" {
		source = "api"
	}
	surface := strings.TrimSpace(req.Surface)
	if surface == "" {
		surface = "mixed"
	}
	observedAt := strings.TrimSpace(req.ObservedAt)
	if observedAt == "" {
		observedAt = NowUTC()
	}

	counts := map[string]int{
		"contacts": 0,
		"chats":    0,
		"messages": 0,
	}
	received := len(req.Contacts) + len(req.Chats) + len(req.Messages)
	upserted := 0
	skipped := 0
	var runID string

	err := app.RunInTransaction(func(tx core.App) error {
		for _, in := range req.Contacts {
			id, ok, err := upsertContact(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["contacts"]++
				upserted++
			} else {
				skipped++
			}
		}

		for _, in := range req.Chats {
			id, ok, err := upsertChat(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["chats"]++
				upserted++
			} else {
				skipped++
			}
		}

		for _, in := range req.Messages {
			ok, err := upsertMessage(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["messages"]++
				upserted++
			} else {
				skipped++
			}
		}

		runsCol, err := tx.FindCollectionByNameOrId("ingest_runs")
		if err != nil {
			return err
		}
		runRec := core.NewRecord(runsCol)
		runRec.Set("source", source)
		runRec.Set("surface", surface)
		runRec.Set("items_received", received)
		runRec.Set("items_upserted", upserted)
		runRec.Set("items_skipped", skipped)
		runRec.Set("page_url", truncateStr(strings.TrimSpace(req.PageURL), 512))
		if err := tx.Save(runRec); err != nil {
			return err
		}
		runID = runRec.Id
		return nil
	})
	if err != nil {
		return nil, err
	}

	return &IngestResult{
		RunID:         runID,
		Source:        source,
		Surface:       surface,
		ItemsReceived: received,
		ItemsUpserted: upserted,
		ItemsSkipped:  skipped,
		Counts:        counts,
	}, nil
}

func upsertContact(tx core.App, in ContactInput, observedAt string) (string, bool, error) {
	tgID := NormalizeTelegramID(in.TelegramID)
	username := NormalizeUsername(in.Username)
	fullName := strings.TrimSpace(in.FullName)
	phone := strings.TrimSpace(in.Phone)

	natKey := ""
	if tgID != "" {
		natKey = "tg:" + tgID
	} else if username != "" {
		natKey = "user:@" + username
	} else if phone != "" {
		natKey = "phone:" + phone
	} else if fullName != "" {
		natKey = "name:" + Slugify(fullName)
	}
	if natKey == "" {
		return "", false, nil
	}

	var rec *core.Record
	if tgID != "" {
		if r, err := tx.FindFirstRecordByFilter("contacts", "telegram_id = {:id}", dbx.Params{"id": tgID}); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil && username != "" {
		if r, err := tx.FindFirstRecordByFilter("contacts", "username = {:u}", dbx.Params{"u": username}); err == nil && r != nil {
			rec = r
		}
	}
	id := RecordID("contacts", natKey)
	if rec == nil {
		if r, err := tx.FindRecordById("contacts", id); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("contacts")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}

	setIfEmpty(rec, "telegram_id", tgID)
	setIfEmpty(rec, "username", username)
	if len(fullName) > len(rec.GetString("full_name")) || rec.GetString("full_name") == "" {
		setIfNonEmpty(rec, "full_name", fullName)
	}
	setIfEmpty(rec, "phone", phone)
	if bio := strings.TrimSpace(in.Bio); len(bio) > len(rec.GetString("bio")) {
		rec.Set("bio", bio)
	}
	if in.IsBot {
		rec.Set("is_bot", true)
	}
	if notes := strings.TrimSpace(in.Notes); notes != "" && rec.GetString("notes") == "" {
		rec.Set("notes", notes)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func upsertChat(tx core.App, in ChatInput, observedAt string) (string, bool, error) {
	username := NormalizeUsername(in.Username)
	title := strings.TrimSpace(in.Title)
	chatKey := CanonicalChatKey(in.ChatKey, username, title)
	if chatKey == "" {
		return "", false, nil
	}

	var rec *core.Record
	id := RecordID("chats", chatKey)
	if r, err := tx.FindRecordById("chats", id); err == nil && r != nil {
		rec = r
	}
	if rec == nil && username != "" {
		if r, err := tx.FindFirstRecordByFilter("chats", "username = {:u}", dbx.Params{"u": username}); err == nil && r != nil {
			rec = r
		}
	}
	// If incoming has a real Telegram peer ID, also check for an earlier title-only row.
	if rec == nil && strings.HasPrefix(chatKey, "tg:") && title != "" {
		titleID := RecordID("chats", "title:"+Slugify(title))
		if r, err := tx.FindRecordById("chats", titleID); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("chats")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", chatKey)
		rec.Set("chat_key", chatKey)
		rec.Set("first_seen_at", observedAt)
	} else if strings.HasPrefix(chatKey, "tg:") && !strings.HasPrefix(rec.GetString("chat_key"), "tg:") {
		rec.Set("chat_key", chatKey)
	}

	if ct := NormalizeChatType(in.ChatType); ct != "" {
		// Prefer specific group/channel/saved over generic dm fallback when upgrading.
		if rec.GetString("chat_type") == "" || rec.GetString("chat_type") == "dm" || ct != "dm" {
			rec.Set("chat_type", ct)
		}
	} else if rec.GetString("chat_type") == "" {
		rec.Set("chat_type", "dm")
	}
	setIfNonEmpty(rec, "title", title)
	setIfEmpty(rec, "username", username)
	if in.MemberCount > rec.GetInt("member_count") {
		rec.Set("member_count", in.MemberCount)
	}
	if desc := strings.TrimSpace(in.Description); len(desc) > len(rec.GetString("description")) {
		rec.Set("description", desc)
	}
	setIfNonEmpty(rec, "folder", strings.TrimSpace(in.Folder))
	if notes := strings.TrimSpace(in.Notes); notes != "" && rec.GetString("notes") == "" {
		rec.Set("notes", notes)
	}

	prevLastAt := rec.GetString("last_message_at")
	if in.LastMessageAt != "" {
		rec.Set("last_message_at", MaxTimestamp(prevLastAt, in.LastMessageAt))
	}
	if prev := strings.TrimSpace(in.LastMessagePreview); prev != "" {
		if rec.GetString("last_message_preview") == "" || (in.LastMessageAt != "" && in.LastMessageAt >= prevLastAt) {
			rec.Set("last_message_preview", truncateStr(prev, 240))
		}
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func findMatchingMessageInChat(tx core.App, chatID, body, senderName, sentAt, msgUID string) *core.Record {
	existing, err := tx.FindRecordsByFilter(
		"messages",
		"chat_id = {:cid} && body = {:body}",
		"-sent_at,-created",
		10,
		0,
		dbx.Params{"cid": chatID, "body": body},
	)
	if err != nil || len(existing) == 0 {
		return nil
	}
	inMinute := sentAt
	if len(inMinute) > 16 {
		inMinute = inMinute[:16]
	}
	for _, cand := range existing {
		candUID := strings.TrimSpace(cand.GetString("message_uid"))
		if msgUID != "" && candUID != "" && msgUID != candUID {
			continue
		}
		candSender := strings.TrimSpace(cand.GetString("sender_name"))
		if senderName != "" && candSender != "" && !strings.EqualFold(senderName, candSender) {
			continue
		}
		candSent := strings.TrimSpace(cand.GetString("sent_at"))
		candMinute := candSent
		if len(candMinute) > 16 {
			candMinute = candMinute[:16]
		}
		if inMinute == "" || candMinute == "" || inMinute == candMinute {
			return cand
		}
	}
	return nil
}

func upsertMessage(tx core.App, in MessageInput, defaultSource, observedAt string) (bool, error) {
	body := strings.TrimSpace(in.Body)
	caption := strings.TrimSpace(in.MediaCaption)
	effectiveText := body
	if effectiveText == "" {
		effectiveText = caption
	}
	if effectiveText == "" && strings.TrimSpace(in.MediaType) == "" {
		return false, nil
	}
	if effectiveText == "" {
		effectiveText = "[" + strings.TrimSpace(in.MediaType) + "]"
	}

	chatID, ok, err := upsertChat(tx, ChatInput{
		ChatKey:            in.ChatKey,
		ChatType:           in.ChatType,
		Title:              in.ChatTitle,
		Username:           in.ChatUsername,
		LastMessageAt:      in.SentAt,
		LastMessagePreview: effectiveText,
	}, observedAt)
	if err != nil || !ok || chatID == "" {
		return false, err
	}

	var senderContactID string
	if in.SenderTelegramID != "" || in.SenderUsername != "" || in.SenderName != "" {
		cid, _, err := upsertContact(tx, ContactInput{
			TelegramID: in.SenderTelegramID,
			Username:   in.SenderUsername,
			FullName:   in.SenderName,
		}, observedAt)
		if err != nil {
			return false, err
		}
		senderContactID = cid
	}

	msgUID := strings.TrimSpace(in.MessageUID)
	natKey := ""
	if msgUID != "" {
		natKey = "msg:" + chatID + ":" + msgUID
	} else {
		minute := strings.TrimSpace(in.SentAt)
		if len(minute) > 16 {
			minute = minute[:16]
		}
		natKey = "msg:" + chatID + ":" + ShortHash(senderContactID, in.SenderName, minute, effectiveText)
	}

	id := RecordID("messages", natKey)
	rec, err := tx.FindRecordById("messages", id)
	if err != nil {
		rec = nil
	}
	if rec == nil && msgUID != "" {
		if r, err := tx.FindFirstRecordByFilter("messages", "chat_id = {:cid} && message_uid = {:uid}", dbx.Params{"cid": chatID, "uid": msgUID}); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil {
		rec = findMatchingMessageInChat(tx, chatID, effectiveText, strings.TrimSpace(in.SenderName), strings.TrimSpace(in.SentAt), msgUID)
	}
	isNew := rec == nil
	if isNew {
		col, err := tx.FindCollectionByNameOrId("messages")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("chat_id", chatID)
		rec.Set("first_seen_at", observedAt)
	}

	setIfEmpty(rec, "message_uid", msgUID)
	setIfEmpty(rec, "sender_contact_id", senderContactID)
	setIfNonEmpty(rec, "sender_name", strings.TrimSpace(in.SenderName))
	setIfEmpty(rec, "sender_username", NormalizeUsername(in.SenderUsername))
	if len(effectiveText) > len(rec.GetString("body")) {
		rec.Set("body", effectiveText)
	}
	setIfEmpty(rec, "reply_to_uid", strings.TrimSpace(in.ReplyToUID))
	setIfEmpty(rec, "reply_preview", truncateStr(strings.TrimSpace(in.ReplyPreview), 240))
	setIfEmpty(rec, "forwarded_from", strings.TrimSpace(in.ForwardedFrom))
	setIfEmpty(rec, "media_type", strings.TrimSpace(in.MediaType))
	if len(caption) > len(rec.GetString("media_caption")) {
		rec.Set("media_caption", caption)
	}
	if sa := strings.TrimSpace(in.SentAt); sa != "" {
		if rec.GetString("sent_at") == "" || in.SentPrecision == "exact" {
			rec.Set("sent_at", sa)
			setIfNonEmpty(rec, "sent_precision", in.SentPrecision)
		}
	}
	if in.IsFromMe {
		rec.Set("is_from_me", true)
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return false, err
	}

	if isNew {
		if chatRec, err := tx.FindRecordById("chats", chatID); err == nil && chatRec != nil {
			chatRec.Set("message_count", chatRec.GetInt("message_count")+1)
			if sa := rec.GetString("sent_at"); sa != "" && sa >= chatRec.GetString("last_message_at") {
				chatRec.Set("last_message_at", sa)
				chatRec.Set("last_message_preview", truncateStr(effectiveText, 240))
			}
			_ = tx.Save(chatRec)
		}
	}
	return true, nil
}

func setIfEmpty(rec *core.Record, field, val string) {
	if val != "" && rec.GetString(field) == "" {
		rec.Set(field, val)
	}
}

func setIfNonEmpty(rec *core.Record, field, val string) {
	if val != "" {
		rec.Set(field, val)
	}
}

func truncateStr(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
