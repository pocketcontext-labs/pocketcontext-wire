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
		"topics":   0,
		"members":  0,
		"messages": 0,
	}
	received := len(req.Contacts) + len(req.Chats) + len(req.Topics) + len(req.Members) + len(req.Messages)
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

		for _, in := range req.Topics {
			id, ok, err := upsertChatTopic(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["topics"]++
				upserted++
			} else {
				skipped++
			}
		}

		for _, in := range req.Members {
			id, ok, err := upsertChatMember(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["members"]++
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

func sanitizeAvatarDataURI(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) < 32 || len(s) > 48_000 {
		return ""
	}
	if strings.HasPrefix(s, "data:image/webp;base64,") ||
		strings.HasPrefix(s, "data:image/jpeg;base64,") ||
		strings.HasPrefix(s, "data:image/png;base64,") {
		return s
	}
	return ""
}

func sanitizeMediaThumbDataURI(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) < 32 || len(s) > 120_000 {
		return ""
	}
	if strings.HasPrefix(s, "data:image/webp;base64,") ||
		strings.HasPrefix(s, "data:image/jpeg;base64,") ||
		strings.HasPrefix(s, "data:image/png;base64,") {
		return s
	}
	return ""
}

func normalizeDeliveryStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "read":
		return "read"
	case "sent", "delivered":
		return "sent"
	default:
		return ""
	}
}

func isPlaceholderContactName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "", "me", "unknown", "deleted account", "account eliminato", "saved messages", "messaggi salvati":
		return true
	default:
		return false
	}
}

func upsertContact(tx core.App, in ContactInput, observedAt string) (string, bool, error) {
	tgID := NormalizeTelegramID(in.TelegramID)
	// Negative IDs belong to groups/channels, never personal contacts.
	if strings.HasPrefix(tgID, "-") {
		tgID = ""
	}
	username := NormalizeUsername(in.Username)
	fullName := strings.TrimSpace(in.FullName)
	phone := strings.TrimSpace(in.Phone)

	// Never create contacts for self ("Me") or placeholder labels without real identifiers.
	if tgID == "" && username == "" && phone == "" && isPlaceholderContactName(fullName) {
		return "", false, nil
	}
	if strings.EqualFold(fullName, "me") {
		fullName = ""
		if tgID == "" && username == "" && phone == "" {
			return "", false, nil
		}
	}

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
	// If we have a real tgID/username now, upgrade an earlier name-only contact row instead of duplicating.
	if rec == nil && fullName != "" && (tgID != "" || username != "") {
		nameID := RecordID("contacts", "name:"+Slugify(fullName))
		if r, err := tx.FindRecordById("contacts", nameID); err == nil && r != nil {
			existingTg := strings.TrimSpace(r.GetString("telegram_id"))
			if existingTg == "" || tgID == "" || existingTg == tgID {
				rec = r
			}
		}
	}
	// If incoming only has a name (e.g. from a message bubble without data-peer-id),
	// reuse an existing contact with the same full_name (preferring one with telegram_id/username).
	if rec == nil && tgID == "" && username == "" && fullName != "" {
		var match struct {
			ID string `db:"id"`
		}
		if err := tx.DB().NewQuery(
			`SELECT id FROM contacts
			 WHERE lower(TRIM(COALESCE(full_name, ''))) = lower(TRIM({:fn}))
			 ORDER BY (TRIM(COALESCE(telegram_id, '')) != '') DESC,
			          (TRIM(COALESCE(username, '')) != '') DESC,
			          created ASC
			 LIMIT 1`,
		).Bind(dbx.Params{"fn": fullName}).One(&match); err == nil && match.ID != "" {
			if r, err := tx.FindRecordById("contacts", match.ID); err == nil && r != nil {
				rec = r
			}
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
	if bio := truncateStr(strings.TrimSpace(in.Bio), 16000); len(bio) > len(rec.GetString("bio")) {
		rec.Set("bio", bio)
	}
	if av := sanitizeAvatarDataURI(in.AvatarData); av != "" {
		rec.Set("avatar_data", av)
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
	// Conversely, if incoming only has a title fallback key, reuse an existing tg: row with the same title
	// instead of creating a duplicate chat.
	if rec == nil && strings.HasPrefix(chatKey, "title:") && title != "" {
		if r, err := tx.FindFirstRecordByFilter("chats", "title = {:t}", dbx.Params{"t": title}); err == nil && r != nil {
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

	effectiveKey := rec.GetString("chat_key")
	if effectiveKey == "" {
		effectiveKey = chatKey
	}
	isNegativePeer := strings.HasPrefix(effectiveKey, "tg:-") || strings.HasPrefix(chatKey, "tg:-")

	ct := NormalizeChatType(in.ChatType)
	if isNegativePeer && (ct == "" || ct == "dm") {
		ct = "group"
	}
	prevCT := NormalizeChatType(rec.GetString("chat_type"))
	if isNegativePeer && (prevCT == "" || prevCT == "dm") {
		prevCT = ""
	}
	if ct != "" {
		switch prevCT {
		case "":
			rec.Set("chat_type", ct)
		case "dm":
			// Upgrade generic dm fallback to saved/group/channel.
			rec.Set("chat_type", ct)
		case "group":
			// Upgrade group -> channel when subscribers are observed, or dm if positive peer ID.
			if ct == "channel" || (ct == "dm" && !isNegativePeer) || ct == "saved" {
				rec.Set("chat_type", ct)
			}
		case "channel":
			// Never downgrade a confirmed channel back to generic sidebar group/dm.
			if ct == "saved" {
				rec.Set("chat_type", ct)
			}
		case "saved":
			// Keep saved.
		}
	} else if prevCT == "" {
		if isNegativePeer {
			rec.Set("chat_type", "group")
		} else {
			rec.Set("chat_type", "dm")
		}
	}
	setIfNonEmpty(rec, "title", title)
	setIfEmpty(rec, "username", username)
	if in.MemberCount > rec.GetInt("member_count") {
		rec.Set("member_count", in.MemberCount)
	}
	if desc := truncateStr(strings.TrimSpace(in.Description), 16000); len(desc) > len(rec.GetString("description")) {
		rec.Set("description", desc)
	}
	if av := sanitizeAvatarDataURI(in.AvatarData); av != "" {
		rec.Set("avatar_data", av)
	}
	if in.ListOrder > 0 {
		rec.Set("list_order", in.ListOrder)
	}
	if in.IsPinned != nil {
		rec.Set("is_pinned", *in.IsPinned)
	}
	setIfNonEmpty(rec, "folder", strings.TrimSpace(in.Folder))
	if notes := strings.TrimSpace(in.Notes); notes != "" && rec.GetString("notes") == "" {
		rec.Set("notes", notes)
	}

	prevLastAt := rec.GetString("last_message_at")
	if in.LastMessageAt != "" {
		useIncoming := prevLastAt == "" || in.LastMessageAt >= prevLastAt
		// If a live sidebar scan (list_order > 0) reports an earlier calendar day
		// than prevLastAt, heal stale un-anchored "minute" timestamps unless the
		// chat actually has an exact/date_minute message after in.LastMessageAt.
		if !useIncoming && in.ListOrder > 0 && len(prevLastAt) >= 10 && len(in.LastMessageAt) >= 10 && prevLastAt[:10] != in.LastMessageAt[:10] {
			var exactNewer int
			_ = tx.DB().NewQuery(
				`SELECT COUNT(*) FROM messages
				 WHERE chat_id = {:cid}
				   AND sent_precision IN ('exact', 'date_minute')
				   AND sent_at > {:ts}`,
			).Bind(dbx.Params{"cid": rec.Id, "ts": in.LastMessageAt}).Row(&exactNewer)
			if exactNewer == 0 {
				useIncoming = true
			}
		}
		if useIncoming {
			rec.Set("last_message_at", in.LastMessageAt)
		}
	}
	if prev := strings.TrimSpace(in.LastMessagePreview); prev != "" {
		if rec.GetString("last_message_preview") == "" || in.ListOrder > 0 || (in.LastMessageAt != "" && in.LastMessageAt >= prevLastAt) {
			rec.Set("last_message_preview", truncateStr(prev, 240))
		}
	}
	if st := normalizeDeliveryStatus(in.LastMessageStatus); st != "" {
		if in.ListOrder > 0 || rec.GetString("last_message_status") == "" || st == "read" {
			rec.Set("last_message_status", st)
		}
	} else if in.ListOrder > 0 && in.LastMessagePreview != "" {
		// Sidebar scan showed an incoming last message (no outgoing tick).
		rec.Set("last_message_status", "")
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
	body := truncateStr(strings.TrimSpace(in.Body), 32000)
	caption := truncateStr(strings.TrimSpace(in.MediaCaption), 16000)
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
	if !in.IsFromMe && (in.SenderTelegramID != "" || in.SenderUsername != "" || in.SenderName != "") {
		senderTgID := in.SenderTelegramID
		// In a direct chat, the incoming sender's Telegram ID is the DM's positive peer ID.
		if senderTgID == "" && NormalizeChatType(in.ChatType) == "dm" {
			if peer := NormalizeTelegramID(in.ChatKey); peer != "" && !strings.HasPrefix(peer, "-") {
				senderTgID = peer
			}
		}
		cid, _, err := upsertContact(tx, ContactInput{
			TelegramID: senderTgID,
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
	setIfNonEmpty(rec, "topic_name", truncateStr(strings.TrimSpace(in.TopicName), 240))
	if senderContactID != "" {
		rec.Set("sender_contact_id", senderContactID)
	}
	setIfNonEmpty(rec, "sender_name", strings.TrimSpace(in.SenderName))
	setIfEmpty(rec, "sender_username", NormalizeUsername(in.SenderUsername))
	prevBody := rec.GetString("body")
	if effectiveText != "" && (prevBody == "" || len(effectiveText) >= len(prevBody) || strings.HasPrefix(prevBody, "[") || (strings.TrimSpace(in.Reactions) != "" && strings.HasPrefix(prevBody, effectiveText))) {
		rec.Set("body", effectiveText)
	}
	setIfEmpty(rec, "reply_to_uid", strings.TrimSpace(in.ReplyToUID))
	setIfNonEmpty(rec, "reply_sender", truncateStr(strings.TrimSpace(in.ReplySender), 240))
	if rp := truncateStr(strings.TrimSpace(in.ReplyPreview), 1800); rp != "" {
		// Allow cleaner reply preview (with separate reply_sender) to replace older concatenated preview.
		if rec.GetString("reply_preview") == "" || strings.TrimSpace(in.ReplySender) != "" {
			rec.Set("reply_preview", rp)
		}
	}
	setIfEmpty(rec, "forwarded_from", strings.TrimSpace(in.ForwardedFrom))
	setIfEmpty(rec, "media_type", strings.TrimSpace(in.MediaType))
	if len(caption) > len(rec.GetString("media_caption")) {
		rec.Set("media_caption", caption)
	}
	if thumb := sanitizeMediaThumbDataURI(in.MediaThumbData); thumb != "" {
		rec.Set("media_thumb_data", thumb)
	}
	setIfNonEmpty(rec, "link_preview_site", truncateStr(strings.TrimSpace(in.LinkPreviewSite), 240))
	setIfNonEmpty(rec, "link_preview_title", truncateStr(strings.TrimSpace(in.LinkPreviewTitle), 480))
	setIfNonEmpty(rec, "link_preview_desc", truncateStr(strings.TrimSpace(in.LinkPreviewDesc), 1800))
	setIfNonEmpty(rec, "link_preview_url", truncateStr(strings.TrimSpace(in.LinkPreviewURL), 1800))
	if rx := truncateStr(strings.TrimSpace(in.Reactions), 4000); rx != "" && rx != "[]" {
		rec.Set("reactions", rx)
	}
	if ds := normalizeDeliveryStatus(in.DeliveryStatus); ds != "" {
		if ds == "read" || rec.GetString("delivery_status") == "" {
			rec.Set("delivery_status", ds)
		}
	}
	if sa := strings.TrimSpace(in.SentAt); sa != "" {
		prevPrec := rec.GetString("sent_precision")
		if rec.GetString("sent_at") == "" ||
			in.SentPrecision == "exact" ||
			(in.SentPrecision == "date_minute" && prevPrec != "exact") {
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

	// Keep chat_topics metadata in sync whenever a Forum Topic message arrives.
	if tn := strings.TrimSpace(rec.GetString("topic_name")); tn != "" {
		_, _, _ = upsertChatTopicForChatID(tx, chatID, ChatTopicInput{
			Title:              tn,
			LastMessageAt:      rec.GetString("sent_at"),
			LastMessagePreview: effectiveText,
		}, observedAt, isNew)
	}

	// Keep chat_members membership in sync when a contact posts in a group/channel.
	if senderContactID != "" {
		ct := NormalizeChatType(in.ChatType)
		if ct == "group" || ct == "channel" || strings.HasPrefix(in.ChatKey, "tg:-") {
			_, _, _ = upsertChatMemberLink(tx, chatID, senderContactID, "", "", observedAt)
		}
	}
	return true, nil
}

func upsertChatMember(tx core.App, in ChatMemberInput, observedAt string) (string, bool, error) {
	chatID, ok, err := upsertChat(tx, ChatInput{
		ChatKey:  in.ChatKey,
		ChatType: "group",
		Title:    in.ChatTitle,
	}, observedAt)
	if err != nil || !ok || chatID == "" {
		return "", false, err
	}
	contactID, ok, err := upsertContact(tx, ContactInput{
		TelegramID: in.TelegramID,
		Username:   in.Username,
		FullName:   in.FullName,
		Phone:      in.Phone,
		Bio:        in.Bio,
		AvatarData: in.AvatarData,
		IsBot:      in.IsBot,
	}, observedAt)
	if err != nil || !ok || contactID == "" {
		return "", false, err
	}
	return upsertChatMemberLink(tx, chatID, contactID, in.Role, in.StatusText, observedAt)
}

func upsertChatMemberLink(tx core.App, chatID, contactID, role, statusText, observedAt string) (string, bool, error) {
	if chatID == "" || contactID == "" {
		return "", false, nil
	}
	natKey := "member:" + chatID + ":" + contactID
	id := RecordID("chat_members", natKey)
	rec, err := tx.FindRecordById("chat_members", id)
	if err != nil {
		rec = nil
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("chat_members")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("chat_id", chatID)
		rec.Set("contact_id", contactID)
		rec.Set("first_seen_at", observedAt)
	}
	if r := truncateStr(strings.TrimSpace(role), 120); r != "" {
		rec.Set("role", r)
	}
	if st := truncateStr(strings.TrimSpace(statusText), 120); st != "" {
		rec.Set("status_text", st)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))
	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func upsertChatTopic(tx core.App, in ChatTopicInput, observedAt string) (string, bool, error) {
	title := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(in.Title), "#"))
	if title == "" {
		return "", false, nil
	}
	chatID, ok, err := upsertChat(tx, ChatInput{
		ChatKey:  in.ChatKey,
		ChatType: "group",
		Title:    in.ChatTitle,
	}, observedAt)
	if err != nil || !ok || chatID == "" {
		return "", false, err
	}
	return upsertChatTopicForChatID(tx, chatID, in, observedAt, false)
}

func upsertChatTopicForChatID(tx core.App, chatID string, in ChatTopicInput, observedAt string, incrementCount bool) (string, bool, error) {
	title := truncateStr(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(in.Title), "#")), 240)
	if chatID == "" || title == "" {
		return "", false, nil
	}
	topicID := strings.TrimSpace(in.TopicID)
	slug := Slugify(title)
	if slug == "" {
		slug = ShortHash(title)
	}
	natKey := "topic:" + chatID + ":" + slug

	var rec *core.Record
	if topicID != "" {
		if r, err := tx.FindFirstRecordByFilter("chat_topics", "chat_id = {:cid} && topic_id = {:tid}", dbx.Params{"cid": chatID, "tid": topicID}); err == nil && r != nil {
			rec = r
		}
	}
	id := RecordID("chat_topics", natKey)
	if rec == nil {
		if r, err := tx.FindRecordById("chat_topics", id); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil {
		if r, err := tx.FindFirstRecordByFilter("chat_topics", "chat_id = {:cid} && title = {:t}", dbx.Params{"cid": chatID, "t": title}); err == nil && r != nil {
			rec = r
		}
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("chat_topics")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("chat_id", chatID)
		rec.Set("first_seen_at", observedAt)
	}

	setIfEmpty(rec, "topic_id", topicID)
	setIfNonEmpty(rec, "title", title)
	if in.ListOrder > 0 {
		rec.Set("list_order", in.ListOrder)
	}
	if in.IsPinned != nil {
		rec.Set("is_pinned", *in.IsPinned)
	}
	prevLastAt := rec.GetString("last_message_at")
	if in.LastMessageAt != "" && (prevLastAt == "" || in.LastMessageAt >= prevLastAt || in.ListOrder > 0) {
		rec.Set("last_message_at", in.LastMessageAt)
	}
	if prev := strings.TrimSpace(in.LastMessagePreview); prev != "" {
		if rec.GetString("last_message_preview") == "" || in.ListOrder > 0 || (in.LastMessageAt != "" && in.LastMessageAt >= prevLastAt) {
			rec.Set("last_message_preview", truncateStr(prev, 240))
		}
	}
	if incrementCount {
		rec.Set("message_count", rec.GetInt("message_count")+1)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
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
