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
			"counts":                  counts,
		}, nil

	case "stats.overview":
		counts, err := overviewCounts(app)
		if err != nil {
			return nil, err
		}
		runs, _ := listRecords(app, "ingest_runs", "", "-created", 10, 0)
		return map[string]any{
			"counts":      counts,
			"recent_runs": runs,
		}, nil

	case "chat.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		chatType := NormalizeChatType(stringArg(input, "chat_type"))
		clauses := []string{}
		params := dbx.Params{}
		if chatType != "" {
			clauses = append(clauses, "chat_type = {:ct}")
			params["ct"] = chatType
		}
		if q != "" {
			clauses = append(clauses, "(title ~ {:q} || username ~ {:q} || description ~ {:q} || last_message_preview ~ {:q} || notes ~ {:q})")
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "chats", strings.Join(clauses, " && "), params, "-last_message_at,-last_seen_at", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "chat.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("chats", id)
		if err != nil {
			return nil, notFound("chat not found")
		}
		msgs, _ := listRecordsFiltered(app, "messages", "chat_id = {:id}", dbx.Params{"id": id}, "sent_at,created", 300, 0)
		return map[string]any{
			"chat":     recordToMap(rec),
			"messages": msgs,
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

	case "ingest.runs":
		limit, offset := pageBounds(input, 30, 100)
		items, err := listRecords(app, "ingest_runs", "", "-created", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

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
		return map[string]any{
			"mcp_redirect_exceptions": redirects,
			"host":                    r.Host,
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

func listMessagesWithChats(app core.App, q, chatID string, limit, offset int) ([]map[string]any, error) {
	sql := `SELECT m.id, m.chat_id, m.message_uid, m.sender_contact_id, m.sender_name, m.sender_username,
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
