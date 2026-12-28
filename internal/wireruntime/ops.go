package wireruntime

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
)

// ReadOps returns the authoritative list of read ops handled by DispatchRead.
func ReadOps() []string {
	return []string{
		"workspace.info",
		"stats.overview",
		"search.global",
		"chat.list",
		"chat.get",
		"chat.members",
		"contact.list",
		"contact.get",
		"message.list",
		"message.get",
		"ingest.runs",
		"enrichment.queue",
		"sync.status",
		"token.list",
		"settings.get",
	}
}

// WriteOps returns the authoritative list of write ops handled by DispatchWrite.
func WriteOps() []string {
	return []string{
		"ingest.batch",
		"import.json",
		"chat.note",
		"contact.note",
		"sync.request",
		"token.create",
		"token.revoke",
		"settings.mcp_redirects.set",
	}
}

// DispatchRead executes one authenticated Wire read operation.
func DispatchRead(app core.App, r *http.Request, op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return handleRead(app, r, strings.TrimSpace(op), input)
}

// DispatchWrite executes one authenticated Wire write operation.
func DispatchWrite(app core.App, r *http.Request, op string, input map[string]any, actor, reportedAgent, idempotencyKey string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return handleWrite(app, r, strings.TrimSpace(op), input, actor, reportedAgent, idempotencyKey)
}

func handleRead(app core.App, r *http.Request, op string, input map[string]any) (any, error) {
	switch op {
	case "workspace.info":
		counts, err := overviewCounts(app)
		if err != nil {
			return nil, err
		}
		redirects, _ := MCPRedirectExceptions(app)
		return map[string]any{
			"app":                     "pocketcontext-wire",
			"display_name":            "PocketContext Wire",
			"version":                 buildinfo.Version,
			"commit":                  buildinfo.Commit,
			"drop_domain":             os.Getenv("DROP_DOMAIN"),
			"drop_app_manage_url":     os.Getenv("DROP_APP_MANAGE_URL"),
			"drop_app_support_url":    os.Getenv("DROP_APP_SUPPORT_URL"),
			"mcp_redirect_exceptions": redirects,
			"telegram_variant":        DetectPreferredTelegramVariant(app),
			"counts":                  counts,
			"read_ops":                ReadOps(),
			"write_ops":               WriteOps(),
			"portable_backup": map[string]any{
				"format":       "drop-backup/v1",
				"backup_path":  "/api/wire/portable-backup",
				"restore_path": "/api/wire/portable-restore",
				"max_bytes":    maxPortableRestoreBytes,
			},
			"extension": ExtensionMetadata(app),
		}, nil

	// Also return chat type breakdown & active token count for Overview cards.
	case "stats.overview":
		counts, err := overviewCounts(app)
		if err != nil {
			return nil, err
		}
		runs, _ := listRecords(app, "ingest_runs", "", "-created", 10, 0)
		var breakdown struct {
			DM      int64 `db:"dm"`
			Group   int64 `db:"grp"`
			Channel int64 `db:"chn"`
		}
		_ = app.DB().NewQuery(
			`SELECT
				SUM(CASE WHEN lower(COALESCE(chat_type, 'dm')) IN ('', 'dm', 'saved') THEN 1 ELSE 0 END) AS dm,
				SUM(CASE WHEN lower(COALESCE(chat_type, '')) = 'group' THEN 1 ELSE 0 END) AS grp,
				SUM(CASE WHEN lower(COALESCE(chat_type, '')) = 'channel' THEN 1 ELSE 0 END) AS chn
			 FROM chats`,
		).One(&breakdown)
		var activeTokens struct {
			N int64 `db:"n"`
		}
		_ = app.DB().NewQuery(`SELECT COUNT(*) AS n FROM ingest_tokens WHERE TRIM(COALESCE(revoked_at, '')) = ''`).One(&activeTokens)
		return map[string]any{
			"counts":           counts,
			"dm_chats":         breakdown.DM,
			"group_chats":      breakdown.Group,
			"channel_chats":    breakdown.Channel,
			"active_tokens":    activeTokens.N,
			"telegram_variant": DetectPreferredTelegramVariant(app),
			"recent_runs":      runs,
		}, nil

	case "chat.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		chatType := NormalizeChatType(stringArg(input, "chat_type"))
		items, err := listChatsVisualOrder(app, chatType, q, limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "search.global":
		return runGlobalSearch(app, input)

	case "chat.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("chats", id)
		if err != nil {
			return nil, notFound("chat not found")
		}
		limit, offset := pageBounds(input, 100, 500)
		topic := strings.TrimSpace(stringArg(input, "topic"))
		aroundMsgID := strings.TrimSpace(stringArg(input, "around_message_id"))
		if aroundMsgID == "" {
			aroundMsgID = strings.TrimSpace(stringArg(input, "focus_message_id"))
		}
		var (
			msgs       []map[string]any
			hasMore    bool
			nextOffset int
		)
		if aroundMsgID != "" && offset == 0 {
			msgs, hasMore, nextOffset, err = listChatMessagesAround(app, id, topic, aroundMsgID, limit)
		} else {
			msgs, hasMore, err = listChatMessagesChronological(app, id, topic, limit, offset)
			nextOffset = offset + len(msgs)
		}
		if err != nil {
			return nil, err
		}
		topics, _ := listChatTopics(app, id)
		senderAvatars := collectSenderAvatars(app, msgs)
		return map[string]any{
			"chat":           recordToMap(rec),
			"messages":       msgs,
			"topics":         topics,
			"sender_avatars": senderAvatars,
			"has_more":       hasMore,
			"next_offset":    nextOffset,
		}, nil

	case "chat.members":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("chats", id)
		if err != nil {
			return nil, notFound("chat not found")
		}
		q := strings.TrimSpace(stringArg(input, "query"))
		members, totalCaptured, err := listChatMembersRich(app, id, q)
		if err != nil {
			return nil, err
		}
		topics, _ := listChatTopics(app, id)
		return map[string]any{
			"chat":           recordToMap(rec),
			"topics":         topics,
			"members":        members,
			"total_captured": totalCaptured,
			"total_declared": rec.GetInt("member_count"),
		}, nil

	case "contact.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		filter := ""
		params := dbx.Params{}
		if q != "" {
			filter = "full_name ~ {:q} || username ~ {:q} || phone ~ {:q} || bio ~ {:q} || notes ~ {:q}"
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "contacts", filter, params, "-last_seen_at,-updated", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "contact.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("contacts", id)
		if err != nil {
			return nil, notFound("contact not found")
		}
		msgs, _ := listRecordsFiltered(app, "messages", "sender_contact_id = {:id}", dbx.Params{"id": id}, "-sent_at,-last_seen_at", 50, 0)
		return map[string]any{
			"contact":  recordToMap(rec),
			"messages": msgs,
		}, nil

	case "message.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		chatID := strings.TrimSpace(stringArg(input, "chat_id"))
		items, err := listMessagesWithChats(app, q, chatID, limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "message.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		messageUID := strings.TrimSpace(stringArg(input, "message_uid"))
		chatID := strings.TrimSpace(stringArg(input, "chat_id"))
		if id == "" && messageUID == "" {
			return nil, badRequest("id or message_uid is required")
		}
		var rec *core.Record
		if id != "" {
			if found, err := app.FindRecordById("messages", id); err == nil && found != nil {
				rec = found
			}
		}
		if rec == nil && messageUID != "" {
			filter := "message_uid = {:uid}"
			params := dbx.Params{"uid": messageUID}
			if chatID != "" {
				filter = "chat_id = {:cid} && message_uid = {:uid}"
				params["cid"] = chatID
			}
			if found, err := app.FindFirstRecordByFilter("messages", filter, params); err == nil && found != nil {
				rec = found
			}
		}
		if rec == nil {
			return nil, notFound("message not found")
		}
		var chatMap map[string]any
		if cid := strings.TrimSpace(rec.GetString("chat_id")); cid != "" {
			if chatRec, err := app.FindRecordById("chats", cid); err == nil && chatRec != nil {
				chatMap = recordToMap(chatRec)
			}
		}
		return map[string]any{
			"message": recordToMap(rec),
			"chat":    chatMap,
		}, nil

	case "ingest.runs":
		limit, offset := pageBounds(input, 30, 100)
		items, err := listRecords(app, "ingest_runs", "", "-created", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "enrichment.queue":
		limit, _ := pageBounds(input, 25, 100)
		kinds := ParseEnrichmentKinds(stringArg(input, "kinds"))
		variant := NormalizeTelegramVariant(stringArg(input, "variant"))
		return BuildEnrichmentQueue(app, kinds, limit, variant)

	case "sync.status":
		return GetSyncRequestStatus(app, stringArg(input, "id"))

	case "token.list":
		tokens, err := ListIngestTokens(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": tokens}, nil

	case "settings.get":
		redirects, err := MCPRedirectExceptions(app)
		if err != nil {
			return nil, err
		}
		host := ""
		if r != nil {
			host = r.Host
		}
		return map[string]any{
			"mcp_redirect_exceptions": redirects,
			"host":                    host,
		}, nil

	default:
		return nil, badRequest("unknown read op: " + op)
	}
}

func handleWrite(app core.App, _ *http.Request, op string, input map[string]any, actor, _ string, _ string) (any, error) {
	switch op {
	case "ingest.batch":
		b, err := json.Marshal(input)
		if err != nil {
			return nil, badRequest("invalid batch payload")
		}
		var req IngestBatchRequest
		if err := json.Unmarshal(b, &req); err != nil {
			return nil, badRequest("invalid batch structure: " + err.Error())
		}
		defaultSource := "api"
		if actor == "agent" {
			defaultSource = "mcp"
		}
		return IngestBatch(app, req, defaultSource)

	case "import.json":
		jsonText := stringArg(input, "json_text")
		if jsonText == "" {
			return nil, badRequest("json_text is required")
		}
		filename := stringArg(input, "filename")
		return ImportTelegramJSON(app, filename, []byte(jsonText))

	case "chat.note":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("chats", id)
		if err != nil {
			return nil, notFound("chat not found")
		}
		rec.Set("notes", stringArg(input, "notes"))
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		return map[string]any{"chat": recordToMap(rec)}, nil

	case "contact.note":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("contacts", id)
		if err != nil {
			return nil, notFound("contact not found")
		}
		rec.Set("notes", stringArg(input, "notes"))
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		return map[string]any{"contact": recordToMap(rec)}, nil

	case "token.create":
		label := stringArg(input, "label")
		plain, meta, err := CreateIngestToken(app, label)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"token": plain,
			"meta":  meta,
		}, nil

	case "token.revoke":
		id := stringArg(input, "id")
		meta, err := RevokeIngestToken(app, id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"meta": meta}, nil

	case "settings.mcp_redirects.set":
		raw, _ := input["uris"].([]any)
		uris := make([]string, 0, len(raw))
		for _, v := range raw {
			if s, ok := v.(string); ok {
				uris = append(uris, s)
			}
		}
		saved, err := SetMCPRedirectExceptions(app, uris)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": saved}, nil

	case "sync.request":
		reqRec, err := EnqueueSyncRequest(app, input)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"request":      reqRec,
			"telegram_url": reqRec.TelegramURL,
		}, nil

	default:
		return nil, badRequest("unknown write op: " + op)
	}
}

func overviewCounts(app core.App) (map[string]int64, error) {
	tables := []string{"chats", "contacts", "messages", "ingest_runs"}
	out := make(map[string]int64, len(tables))
	for _, tbl := range tables {
		n, err := app.CountRecords(tbl)
		if err != nil {
			out[tbl] = 0
			continue
		}
		out[tbl] = n
	}
	return out, nil
}

func listRecords(app core.App, collection, filter, sort string, limit, offset int) ([]map[string]any, error) {
	return listRecordsFiltered(app, collection, filter, nil, sort, limit, offset)
}

func listRecordsFiltered(app core.App, collection, filter string, params dbx.Params, sort string, limit, offset int) ([]map[string]any, error) {
	recs, err := app.FindRecordsByFilter(collection, filter, sort, limit, offset, params)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(recs))
	for _, r := range recs {
		out = append(out, recordToMap(r))
	}
	return out, nil
}

// listChatsVisualOrder sorts chats in Telegram Web's exact visual top-to-bottom
// order (pinned chats first via list_order > 0 ascending), falling back to
// last_message_at / last_seen_at descending for imported or off-sidebar chats.
func listChatsVisualOrder(app core.App, chatType, query string, limit, offset int) ([]map[string]any, error) {
	whereSQL := []string{}
	params := dbx.Params{"limit": limit, "offset": offset}
	if chatType != "" {
		whereSQL = append(whereSQL, "lower(COALESCE(chat_type, 'dm')) = {:ct}")
		params["ct"] = chatType
	}
	if query != "" {
		whereSQL = append(whereSQL, "(lower(COALESCE(title, '')) LIKE {:q} OR lower(COALESCE(username, '')) LIKE {:q} OR lower(COALESCE(description, '')) LIKE {:q} OR lower(COALESCE(last_message_preview, '')) LIKE {:q} OR lower(COALESCE(notes, '')) LIKE {:q})")
		params["q"] = "%" + strings.ToLower(query) + "%"
	}
	sqlStr := "SELECT id FROM chats"
	if len(whereSQL) > 0 {
		sqlStr += " WHERE " + strings.Join(whereSQL, " AND ")
	}
	sqlStr += ` ORDER BY
		CASE WHEN COALESCE(list_order, 0) > 0 THEN 0 ELSE 1 END ASC,
		CASE WHEN COALESCE(list_order, 0) > 0 THEN list_order ELSE 2147483647 END ASC,
		COALESCE(is_pinned, 0) DESC,
		last_message_at DESC,
		last_seen_at DESC,
		updated DESC
		LIMIT {:limit} OFFSET {:offset}`

	var idRows []struct {
		ID string `db:"id"`
	}
	if err := app.DB().NewQuery(sqlStr).Bind(params).All(&idRows); err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(idRows))
	topicCounts := map[string]int{}
	var tcRows []struct {
		ChatID string `db:"chat_id"`
		N      int    `db:"n"`
	}
	if err := app.DB().NewQuery(
		`SELECT chat_id, COUNT(*) AS n FROM chat_topics GROUP BY chat_id`,
	).All(&tcRows); err == nil {
		for _, tc := range tcRows {
			topicCounts[tc.ChatID] = tc.N
		}
	}
	// Also count distinct topic_names from messages for chats captured before chat_topics existed.
	var msgTopicRows []struct {
		ChatID string `db:"chat_id"`
		N      int    `db:"n"`
	}
	if err := app.DB().NewQuery(
		`SELECT chat_id, COUNT(DISTINCT TRIM(topic_name)) AS n
		 FROM messages
		 WHERE TRIM(COALESCE(topic_name, '')) != ''
		 GROUP BY chat_id`,
	).All(&msgTopicRows); err == nil {
		for _, mt := range msgTopicRows {
			if mt.N > topicCounts[mt.ChatID] {
				topicCounts[mt.ChatID] = mt.N
			}
		}
	}

	for _, row := range idRows {
		if r, err := app.FindRecordById("chats", row.ID); err == nil && r != nil {
			m := recordToMap(r)
			if tc := topicCounts[row.ID]; tc > 0 {
				m["topic_count"] = tc
			}
			out = append(out, m)
		}
	}
	return out, nil
}

type ChatTopicSummary struct {
	ID                 string `json:"id,omitempty"`
	TopicID            string `json:"topic_id,omitempty"`
	Name               string `json:"name"`
	ListOrder          int    `json:"list_order,omitempty"`
	IsPinned           bool   `json:"is_pinned,omitempty"`
	LastMessageAt      string `json:"last_message_at,omitempty"`
	LastMessagePreview string `json:"last_message_preview,omitempty"`
	MessageCount       int    `json:"message_count"`
}

func listChatTopics(app core.App, chatID string) ([]ChatTopicSummary, error) {
	// Combine authoritative message counts per topic_name with rich chat_topics metadata
	// (list_order, is_pinned, last_message_at, last_message_preview from Telegram ForumPanel).
	msgStats := map[string]struct {
		Count  int
		LastAt string
		LastTx string
	}{}
	var msgRows []struct {
		TopicName string `db:"topic_name"`
		MsgCount  int    `db:"msg_count"`
		LastAt    string `db:"last_at"`
	}
	_ = app.DB().NewQuery(
		`SELECT TRIM(topic_name) AS topic_name, COUNT(*) AS msg_count, MAX(COALESCE(sent_at, '')) AS last_at
		 FROM messages
		 WHERE chat_id = {:cid}
		   AND TRIM(COALESCE(topic_name, '')) != ''
		 GROUP BY TRIM(topic_name)`,
	).Bind(dbx.Params{"cid": chatID}).All(&msgRows)
	for _, r := range msgRows {
		msgStats[strings.ToLower(r.TopicName)] = struct {
			Count  int
			LastAt string
			LastTx string
		}{Count: r.MsgCount, LastAt: r.LastAt}
	}

	var stored []struct {
		ID                 string `db:"id"`
		TopicID            string `db:"topic_id"`
		Title              string `db:"title"`
		ListOrder          int    `db:"list_order"`
		IsPinned           bool   `db:"is_pinned"`
		LastMessageAt      string `db:"last_message_at"`
		LastMessagePreview string `db:"last_message_preview"`
		MessageCount       int    `db:"message_count"`
	}
	_ = app.DB().NewQuery(
		`SELECT id, COALESCE(topic_id, '') AS topic_id, TRIM(title) AS title,
		        COALESCE(list_order, 0) AS list_order, COALESCE(is_pinned, 0) AS is_pinned,
		        COALESCE(last_message_at, '') AS last_message_at,
		        COALESCE(last_message_preview, '') AS last_message_preview,
		        COALESCE(message_count, 0) AS message_count
		 FROM chat_topics
		 WHERE chat_id = {:cid}
		 ORDER BY
		   CASE WHEN COALESCE(list_order, 0) > 0 THEN 0 ELSE 1 END ASC,
		   CASE WHEN COALESCE(list_order, 0) > 0 THEN list_order ELSE 2147483647 END ASC,
		   COALESCE(is_pinned, 0) DESC,
		   last_message_at DESC,
		   title ASC`,
	).Bind(dbx.Params{"cid": chatID}).All(&stored)

	out := make([]ChatTopicSummary, 0, len(stored)+len(msgRows))
	seenLower := map[string]bool{}
	for _, s := range stored {
		if s.Title == "" {
			continue
		}
		key := strings.ToLower(s.Title)
		seenLower[key] = true
		count := s.MessageCount
		lastAt := s.LastMessageAt
		if st, ok := msgStats[key]; ok {
			if st.Count > count {
				count = st.Count
			}
			if lastAt == "" {
				lastAt = st.LastAt
			}
		}
		out = append(out, ChatTopicSummary{
			ID:                 s.ID,
			TopicID:            s.TopicID,
			Name:               s.Title,
			ListOrder:          s.ListOrder,
			IsPinned:           s.IsPinned,
			LastMessageAt:      lastAt,
			LastMessagePreview: s.LastMessagePreview,
			MessageCount:       count,
		})
	}
	for _, r := range msgRows {
		key := strings.ToLower(r.TopicName)
		if seenLower[key] {
			continue
		}
		out = append(out, ChatTopicSummary{
			Name:          r.TopicName,
			LastMessageAt: r.LastAt,
			MessageCount:  r.MsgCount,
		})
	}
	return out, nil
}

type ChatMemberDetail struct {
	ContactID     string `json:"contact_id"`
	TelegramID    string `json:"telegram_id,omitempty"`
	Username      string `json:"username,omitempty"`
	FullName      string `json:"full_name"`
	Phone         string `json:"phone,omitempty"`
	Bio           string `json:"bio,omitempty"`
	AvatarData    string `json:"avatar_data,omitempty"`
	IsBot         bool   `json:"is_bot,omitempty"`
	Notes         string `json:"notes,omitempty"`
	Role          string `json:"role,omitempty"`
	StatusText    string `json:"status_text,omitempty"`
	MessageCount  int    `json:"message_count"`
	LastMessageAt string `json:"last_message_at,omitempty"`
	FirstSeenAt   string `json:"first_seen_at,omitempty"`
	LastSeenAt    string `json:"last_seen_at,omitempty"`
}

func listChatMembersRich(app core.App, chatID, query string) ([]ChatMemberDetail, int, error) {
	byContact := map[string]*ChatMemberDetail{}

	// 1. Explicit chat_members rows (captured from Telegram Group Info -> Members drawer or synced messages).
	var memberRows []struct {
		ContactID   string `db:"contact_id"`
		Role        string `db:"role"`
		StatusText  string `db:"status_text"`
		FirstSeenAt string `db:"first_seen_at"`
		LastSeenAt  string `db:"last_seen_at"`
		TelegramID  string `db:"telegram_id"`
		Username    string `db:"username"`
		FullName    string `db:"full_name"`
		Phone       string `db:"phone"`
		Bio         string `db:"bio"`
		AvatarData  string `db:"avatar_data"`
		IsBot       bool   `db:"is_bot"`
		Notes       string `db:"notes"`
	}
	_ = app.DB().NewQuery(
		`SELECT cm.contact_id,
		        COALESCE(cm.role, '') AS role,
		        COALESCE(cm.status_text, '') AS status_text,
		        COALESCE(cm.first_seen_at, '') AS first_seen_at,
		        COALESCE(cm.last_seen_at, '') AS last_seen_at,
		        COALESCE(c.telegram_id, '') AS telegram_id,
		        COALESCE(c.username, '') AS username,
		        COALESCE(c.full_name, '') AS full_name,
		        COALESCE(c.phone, '') AS phone,
		        COALESCE(c.bio, '') AS bio,
		        COALESCE(c.avatar_data, '') AS avatar_data,
		        COALESCE(c.is_bot, 0) AS is_bot,
		        COALESCE(c.notes, '') AS notes
		 FROM chat_members cm
		 JOIN contacts c ON c.id = cm.contact_id
		 WHERE cm.chat_id = {:cid}`,
	).Bind(dbx.Params{"cid": chatID}).All(&memberRows)

	for _, r := range memberRows {
		byContact[r.ContactID] = &ChatMemberDetail{
			ContactID:   r.ContactID,
			TelegramID:  r.TelegramID,
			Username:    r.Username,
			FullName:    r.FullName,
			Phone:       r.Phone,
			Bio:         r.Bio,
			AvatarData:  r.AvatarData,
			IsBot:       r.IsBot,
			Notes:       r.Notes,
			Role:        r.Role,
			StatusText:  r.StatusText,
			FirstSeenAt: r.FirstSeenAt,
			LastSeenAt:  r.LastSeenAt,
		}
	}

	// 2. Aggregate message activity in this chat per sender_contact_id (also picks up members
	//    who spoke in this group before chat_members existed!).
	var msgRows []struct {
		ContactID     string `db:"sender_contact_id"`
		MsgCount      int    `db:"msg_count"`
		LastMessageAt string `db:"last_msg_at"`
		TelegramID    string `db:"telegram_id"`
		Username      string `db:"username"`
		FullName      string `db:"full_name"`
		Phone         string `db:"phone"`
		Bio           string `db:"bio"`
		AvatarData    string `db:"avatar_data"`
		IsBot         bool   `db:"is_bot"`
		Notes         string `db:"notes"`
		FirstSeenAt   string `db:"first_seen_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	_ = app.DB().NewQuery(
		`SELECT m.sender_contact_id,
		        COUNT(*) AS msg_count,
		        MAX(COALESCE(m.sent_at, '')) AS last_msg_at,
		        COALESCE(c.telegram_id, '') AS telegram_id,
		        COALESCE(c.username, '') AS username,
		        COALESCE(c.full_name, '') AS full_name,
		        COALESCE(c.phone, '') AS phone,
		        COALESCE(c.bio, '') AS bio,
		        COALESCE(c.avatar_data, '') AS avatar_data,
		        COALESCE(c.is_bot, 0) AS is_bot,
		        COALESCE(c.notes, '') AS notes,
		        COALESCE(c.first_seen_at, '') AS first_seen_at,
		        COALESCE(c.last_seen_at, '') AS last_seen_at
		 FROM messages m
		 JOIN contacts c ON c.id = m.sender_contact_id
		 WHERE m.chat_id = {:cid}
		   AND TRIM(COALESCE(m.sender_contact_id, '')) != ''
		   AND COALESCE(m.is_from_me, 0) = 0
		 GROUP BY m.sender_contact_id`,
	).Bind(dbx.Params{"cid": chatID}).All(&msgRows)

	for _, r := range msgRows {
		if existing, ok := byContact[r.ContactID]; ok {
			existing.MessageCount = r.MsgCount
			existing.LastMessageAt = r.LastMessageAt
			if existing.LastSeenAt < r.LastMessageAt {
				existing.LastSeenAt = r.LastMessageAt
			}
		} else {
			byContact[r.ContactID] = &ChatMemberDetail{
				ContactID:     r.ContactID,
				TelegramID:    r.TelegramID,
				Username:      r.Username,
				FullName:      r.FullName,
				Phone:         r.Phone,
				Bio:           r.Bio,
				AvatarData:    r.AvatarData,
				IsBot:         r.IsBot,
				Notes:         r.Notes,
				MessageCount:  r.MsgCount,
				LastMessageAt: r.LastMessageAt,
				FirstSeenAt:   r.FirstSeenAt,
				LastSeenAt:    MaxTimestamp(r.LastSeenAt, r.LastMessageAt),
			}
		}
	}

	totalCaptured := len(byContact)
	lowQ := strings.ToLower(strings.TrimSpace(query))
	out := make([]ChatMemberDetail, 0, totalCaptured)
	for _, m := range byContact {
		if lowQ != "" {
			hay := strings.ToLower(strings.Join([]string{
				m.FullName, m.Username, m.TelegramID, m.Phone, m.Bio, m.Role, m.StatusText, m.Notes,
			}, " "))
			if !strings.Contains(hay, lowQ) {
				continue
			}
		}
		out = append(out, *m)
	}

	// Sort: owners/admins first, then most active in group, then most recently seen, then name.
	roleRank := func(role string) int {
		r := strings.ToLower(strings.TrimSpace(role))
		if r == "" || r == "member" {
			return 2
		}
		if strings.Contains(r, "owner") || strings.Contains(r, "creator") {
			return 0
		}
		return 1
	}
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			ri, rj := roleRank(out[i].Role), roleRank(out[j].Role)
			swap := false
			if ri != rj {
				swap = rj < ri
			} else if out[i].MessageCount != out[j].MessageCount {
				swap = out[j].MessageCount > out[i].MessageCount
			} else if out[i].LastMessageAt != out[j].LastMessageAt {
				swap = out[j].LastMessageAt > out[i].LastMessageAt
			} else if out[i].LastSeenAt != out[j].LastSeenAt {
				swap = out[j].LastSeenAt > out[i].LastSeenAt
			} else {
				swap = strings.ToLower(out[j].FullName) < strings.ToLower(out[i].FullName)
			}
			if swap {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out, totalCaptured, nil
}

func collectSenderAvatars(app core.App, msgs []map[string]any) map[string]string {
	out := map[string]string{}
	if len(msgs) == 0 {
		return out
	}
	contactIDs := map[string]bool{}
	senderNames := map[string]bool{}
	for _, m := range msgs {
		if cid, _ := m["sender_contact_id"].(string); strings.TrimSpace(cid) != "" {
			contactIDs[strings.TrimSpace(cid)] = true
		}
		if name, _ := m["sender_name"].(string); strings.TrimSpace(name) != "" {
			senderNames[strings.ToLower(strings.TrimSpace(name))] = true
		}
	}

	var rows []struct {
		ID         string `db:"id"`
		FullName   string `db:"full_name"`
		AvatarData string `db:"avatar_data"`
	}
	if err := app.DB().NewQuery(
		`SELECT id, COALESCE(full_name, '') AS full_name, COALESCE(avatar_data, '') AS avatar_data
		 FROM contacts
		 WHERE TRIM(COALESCE(avatar_data, '')) != ''`,
	).All(&rows); err != nil {
		return out
	}
	for _, r := range rows {
		av := strings.TrimSpace(r.AvatarData)
		if av == "" {
			continue
		}
		if contactIDs[r.ID] {
			out[r.ID] = av
		}
		low := strings.ToLower(strings.TrimSpace(r.FullName))
		if low != "" && senderNames[low] {
			if _, exists := out["name:"+low]; !exists {
				out["name:"+low] = av
			}
		}
	}
	return out
}

// listChatMessagesChronological fetches the newest `limit` messages at `offset`
// (ordered newest-first by numeric Telegram message_uid when available, then
// sent_at/created) and reverses them into chronological order (oldest -> newest)
// so chat UIs always start at the latest message and scroll up for older history.
func listChatMessagesChronological(app core.App, chatID, topic string, limit, offset int) ([]map[string]any, bool, error) {
	params := dbx.Params{
		"cid":    chatID,
		"limit":  limit + 1,
		"offset": offset,
	}
	whereSQL := "chat_id = {:cid}"
	if topic != "" {
		whereSQL += " AND lower(TRIM(COALESCE(topic_name, ''))) = lower(TRIM({:topic}))"
		params["topic"] = topic
	}
	sql := `SELECT id FROM messages
		WHERE ` + whereSQL + `
		ORDER BY
			CASE
				WHEN TRIM(COALESCE(message_uid, '')) != '' AND TRIM(message_uid) NOT GLOB '*[^0-9]*'
				THEN CAST(TRIM(message_uid) AS INTEGER)
				ELSE 0
			END DESC,
			sent_at DESC,
			created DESC
		LIMIT {:limit} OFFSET {:offset}`

	var idRows []struct {
		ID string `db:"id"`
	}
	if err := app.DB().NewQuery(sql).Bind(params).All(&idRows); err != nil {
		return nil, false, err
	}

	hasMore := len(idRows) > limit
	if hasMore {
		idRows = idRows[:limit]
	}

	out := make([]map[string]any, 0, len(idRows))
	for i := len(idRows) - 1; i >= 0; i-- {
		rec, err := app.FindRecordById("messages", idRows[i].ID)
		if err != nil || rec == nil {
			continue
		}
		out = append(out, recordToMap(rec))
	}
	return out, hasMore, nil
}

// listChatMessagesAround ensures aroundMsgID is present in the returned
// chronological message slice when deep-linking via #/chats/<id>?msg=<msgId>.
func listChatMessagesAround(app core.App, chatID, topic, aroundMsgID string, limit int) ([]map[string]any, bool, int, error) {
	params := dbx.Params{"cid": chatID}
	whereSQL := "chat_id = {:cid}"
	if topic != "" {
		whereSQL += " AND lower(TRIM(COALESCE(topic_name, ''))) = lower(TRIM({:topic}))"
		params["topic"] = topic
	}
	sql := `SELECT id FROM messages
		WHERE ` + whereSQL + `
		ORDER BY
			CASE
				WHEN TRIM(COALESCE(message_uid, '')) != '' AND TRIM(message_uid) NOT GLOB '*[^0-9]*'
				THEN CAST(TRIM(message_uid) AS INTEGER)
				ELSE 0
			END DESC,
			sent_at DESC,
			created DESC`

	var allIDs []struct {
		ID string `db:"id"`
	}
	if err := app.DB().NewQuery(sql).Bind(params).All(&allIDs); err != nil {
		return nil, false, 0, err
	}

	idx := -1
	for i, row := range allIDs {
		if row.ID == aroundMsgID {
			idx = i
			break
		}
	}
	if idx < 0 || idx < limit {
		msgs, hasMore, err := listChatMessagesChronological(app, chatID, topic, limit, 0)
		return msgs, hasMore, len(msgs), err
	}

	// If within 500 messages of latest, load from offset 0 through idx+20 so the
	// user can still scroll seamlessly to latest; otherwise center a window around idx.
	offset := 0
	winLimit := idx + 20
	if winLimit > 500 {
		half := limit / 2
		offset = idx - half
		if offset < 0 {
			offset = 0
		}
		winLimit = limit
	}
	msgs, hasMore, err := listChatMessagesChronological(app, chatID, topic, winLimit, offset)
	return msgs, hasMore, offset + len(msgs), err
}

func listMessagesWithChats(app core.App, q, chatID string, limit, offset int) ([]map[string]any, error) {
	sql := `SELECT m.id, m.chat_id, m.message_uid, COALESCE(m.topic_name, '') AS topic_name, m.sender_contact_id, m.sender_name, m.sender_username,
		m.body, m.reply_preview, m.forwarded_from, m.media_type, m.sent_at, m.is_from_me, m.source,
		COALESCE(c.title, '') AS chat_title,
		COALESCE(c.chat_type, '') AS chat_type
		FROM messages m
		LEFT JOIN chats c ON c.id = m.chat_id`
	clauses := []string{}
	params := dbx.Params{"limit": limit, "offset": offset}
	if chatID != "" {
		clauses = append(clauses, "m.chat_id = {:cid}")
		params["cid"] = chatID
	}
	if q != "" {
		clauses = append(clauses, "(lower(COALESCE(m.body,'')) LIKE {:q} OR lower(COALESCE(m.sender_name,'')) LIKE {:q} OR lower(COALESCE(c.title,'')) LIKE {:q})")
		params["q"] = "%" + strings.ToLower(q) + "%"
	}
	if len(clauses) > 0 {
		sql += " WHERE " + strings.Join(clauses, " AND ")
	}
	sql += ` ORDER BY m.sent_at DESC, m.created DESC LIMIT {:limit} OFFSET {:offset}`

	var rows []struct {
		ID              string `db:"id" json:"id"`
		ChatID          string `db:"chat_id" json:"chat_id"`
		MessageUID      string `db:"message_uid" json:"message_uid"`
		TopicName       string `db:"topic_name" json:"topic_name"`
		SenderContactID string `db:"sender_contact_id" json:"sender_contact_id"`
		SenderName      string `db:"sender_name" json:"sender_name"`
		SenderUsername  string `db:"sender_username" json:"sender_username"`
		Body            string `db:"body" json:"body"`
		ReplyPreview    string `db:"reply_preview" json:"reply_preview"`
		ForwardedFrom   string `db:"forwarded_from" json:"forwarded_from"`
		MediaType       string `db:"media_type" json:"media_type"`
		SentAt          string `db:"sent_at" json:"sent_at"`
		IsFromMe        bool   `db:"is_from_me" json:"is_from_me"`
		Source          string `db:"source" json:"source"`
		ChatTitle       string `db:"chat_title" json:"chat_title"`
		ChatType        string `db:"chat_type" json:"chat_type"`
	}
	if err := app.DB().NewQuery(sql).Bind(params).All(&rows); err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		b, _ := json.Marshal(r)
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		out = append(out, m)
	}
	return out, nil
}

func recordToMap(r *core.Record) map[string]any {
	return r.PublicExport()
}

func stringArg(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return s
}

func pageBounds(m map[string]any, defLimit, maxLimit int) (int, int) {
	limit := defLimit
	offset := 0
	if m != nil {
		if v, ok := m["limit"].(float64); ok && int(v) > 0 {
			limit = int(v)
		}
		if v, ok := m["offset"].(float64); ok && int(v) >= 0 {
			offset = int(v)
		}
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	return limit, offset
}
