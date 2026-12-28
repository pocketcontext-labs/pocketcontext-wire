package wireruntime

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	globalSearchDefaultLimit = 30
	globalSearchMaxLimit     = 100
	globalSearchScanMessages = 2500
	globalSearchScanChats    = 1500
	globalSearchScanContacts = 1500
)

type GlobalSearchHit struct {
	Type            string   `json:"type"`
	ID              string   `json:"id"`
	Title           string   `json:"title"`
	Subtitle        string   `json:"subtitle"`
	Snippet         string   `json:"snippet"`
	Timestamp       string   `json:"timestamp"`
	Score           float64  `json:"score"`
	MatchedFields   []string `json:"matched_fields"`
	ChatID          string   `json:"chat_id,omitempty"`
	ChatTitle       string   `json:"chat_title,omitempty"`
	ChatType        string   `json:"chat_type,omitempty"`
	TopicName       string   `json:"topic_name"`
	SenderName      string   `json:"sender_name,omitempty"`
	SenderContactID string   `json:"sender_contact_id,omitempty"`
	AvatarData      string   `json:"avatar_data"`
	MediaType       string   `json:"media_type,omitempty"`
	HasMedia        bool     `json:"has_media"`
	IsFromMe        bool     `json:"is_from_me"`
	HasNote         bool     `json:"has_note"`
	MessageCount    int      `json:"message_count"`
}

type GlobalSearchFacetBucket struct {
	Value string `json:"value"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type GlobalSearchAttributeFacets struct {
	WithNotes int `json:"with_notes"`
	WithMedia int `json:"with_media"`
	FromMe    int `json:"from_me"`
}

type GlobalSearchFacets struct {
	Types      []GlobalSearchFacetBucket   `json:"types"`
	Dates      []GlobalSearchFacetBucket   `json:"dates"`
	Attributes GlobalSearchAttributeFacets `json:"attributes"`
}

type GlobalSearchResponse struct {
	Query          string             `json:"query"`
	TookMS         int64              `json:"took_ms"`
	Total          int                `json:"total"`
	HasMore        bool               `json:"has_more"`
	HighlightTerms []string           `json:"highlight_terms"`
	Hits           []GlobalSearchHit  `json:"hits"`
	Facets         GlobalSearchFacets `json:"facets"`
}

type globalSearchParams struct {
	RawQuery  string
	Types     map[string]bool
	Date      string
	WithNotes bool
	WithMedia bool
	FromMe    bool
	Sort      string
	Limit     int
	Offset    int
	Now       time.Time
}

func runGlobalSearch(app core.App, input map[string]any) (*GlobalSearchResponse, error) {
	return runGlobalSearchAt(app, input, time.Now().UTC())
}

func runGlobalSearchAt(app core.App, input map[string]any, now time.Time) (*GlobalSearchResponse, error) {
	started := time.Now()
	p := parseGlobalSearchParams(input, now)

	pq := mirror.ParseGlobalQuery(
		p.RawQuery,
		"type", "in", "kind",
		"from", "sender", "by",
		"chat",
		"is", "has",
	)

	// Merge inline operators into structured filters.
	for _, rawType := range pq.OperatorValues("type", "in", "kind") {
		if norm := normalizeGlobalEntityType(rawType); norm != "" {
			p.Types[norm] = true
		}
	}
	for _, rawFlag := range pq.OperatorValues("is", "has") {
		switch strings.ToLower(strings.TrimSpace(rawFlag)) {
		case "note", "notes":
			p.WithNotes = true
		case "media", "photo", "video", "file", "attachment":
			p.WithMedia = true
		case "mine", "me", "sent":
			p.FromMe = true
		}
	}

	fromFilters := lowerNonEmpty(pq.OperatorValues("from", "sender", "by"))
	chatFilters := lowerNonEmpty(pq.OperatorValues("chat"))

	// Collect all scored candidates matching text, exclusions, and from:/chat: operators.
	var candidates []GlobalSearchHit

	msgHits, err := searchGlobalMessages(app, pq, fromFilters, chatFilters, p.Now)
	if err != nil {
		return nil, err
	}
	candidates = append(candidates, msgHits...)

	// from: / sender: / by: scopes strictly to messages sent by that person.
	if len(fromFilters) == 0 {
		chatHits, err := searchGlobalChats(app, pq, chatFilters, p.Now)
		if err != nil {
			return nil, err
		}
		candidates = append(candidates, chatHits...)

		// chat: scopes to chats and messages in that chat.
		if len(chatFilters) == 0 {
			contactHits, err := searchGlobalContacts(app, pq, p.Now)
			if err != nil {
				return nil, err
			}
			candidates = append(candidates, contactHits...)
		}
	}

	matchesType := func(h GlobalSearchHit) bool {
		if len(p.Types) == 0 {
			return true
		}
		return p.Types[h.Type]
	}
	matchesDate := func(h GlobalSearchHit) bool {
		return mirror.MatchesDateWindow(h.Timestamp, p.Date, p.Now)
	}
	matchesAttrs := func(h GlobalSearchHit) bool {
		if p.WithNotes && !h.HasNote {
			return false
		}
		if p.WithMedia && !h.HasMedia {
			return false
		}
		if p.FromMe && !h.IsFromMe {
			return false
		}
		return true
	}

	// Compute facet counts cleanly.
	typeCounts := map[string]int{"message": 0, "chat": 0, "contact": 0}
	dateCounts := map[string]int{"7d": 0, "30d": 0, "90d": 0, "365d": 0}
	var attrCounts GlobalSearchAttributeFacets

	filtered := make([]GlobalSearchHit, 0, len(candidates))
	for _, h := range candidates {
		okType := matchesType(h)
		okDate := matchesDate(h)
		okAttrs := matchesAttrs(h)

		// Type facet: reflects current date + attribute filters across all types.
		if okDate && okAttrs {
			typeCounts[h.Type]++
		}
		// Date facet: reflects current type + attribute filters across all timeframes.
		if okType && okAttrs {
			for _, win := range []string{"7d", "30d", "90d", "365d"} {
				if mirror.MatchesDateWindow(h.Timestamp, win, p.Now) {
					dateCounts[win]++
				}
			}
		}
		// Attribute facet: reflects current type + date filters before attribute checkboxes.
		if okType && okDate {
			if h.HasNote {
				attrCounts.WithNotes++
			}
			if h.HasMedia {
				attrCounts.WithMedia++
			}
			if h.IsFromMe {
				attrCounts.FromMe++
			}
		}

		if okType && okDate && okAttrs {
			filtered = append(filtered, h)
		}
	}

	// Sort final hits.
	if p.Sort == "newest" {
		sort.SliceStable(filtered, func(i, j int) bool {
			if filtered[i].Timestamp != filtered[j].Timestamp {
				return filtered[i].Timestamp > filtered[j].Timestamp
			}
			return filtered[i].Score > filtered[j].Score
		})
	} else {
		sort.SliceStable(filtered, func(i, j int) bool {
			if filtered[i].Score != filtered[j].Score {
				return filtered[i].Score > filtered[j].Score
			}
			return filtered[i].Timestamp > filtered[j].Timestamp
		})
	}

	total := len(filtered)
	start := p.Offset
	if start > total {
		start = total
	}
	end := start + p.Limit
	if end > total {
		end = total
	}
	pageHits := filtered[start:end]
	if pageHits == nil {
		pageHits = []GlobalSearchHit{}
	}

	highlightTerms := pq.HighlightTerms
	if highlightTerms == nil {
		highlightTerms = []string{}
	}

	return &GlobalSearchResponse{
		Query:          p.RawQuery,
		TookMS:         time.Since(started).Milliseconds(),
		Total:          total,
		HasMore:        end < total,
		HighlightTerms: highlightTerms,
		Hits:           pageHits,
		Facets: GlobalSearchFacets{
			Types: []GlobalSearchFacetBucket{
				{Value: "message", Label: "Messages", Count: typeCounts["message"]},
				{Value: "chat", Label: "Chats", Count: typeCounts["chat"]},
				{Value: "contact", Label: "Contacts", Count: typeCounts["contact"]},
			},
			Dates: []GlobalSearchFacetBucket{
				{Value: "7d", Label: "Last 7 days", Count: dateCounts["7d"]},
				{Value: "30d", Label: "Last 30 days", Count: dateCounts["30d"]},
				{Value: "90d", Label: "Last 90 days", Count: dateCounts["90d"]},
				{Value: "365d", Label: "Last year", Count: dateCounts["365d"]},
			},
			Attributes: attrCounts,
		},
	}, nil
}

func parseGlobalSearchParams(input map[string]any, now time.Time) globalSearchParams {
	rawQ := strings.TrimSpace(stringArg(input, "query"))
	if rawQ == "" {
		rawQ = strings.TrimSpace(stringArg(input, "q"))
	}

	types := map[string]bool{}
	if input != nil {
		switch raw := input["types"].(type) {
		case []string:
			for _, v := range raw {
				if norm := normalizeGlobalEntityType(v); norm != "" {
					types[norm] = true
				}
			}
		case []any:
			for _, item := range raw {
				if s, ok := item.(string); ok {
					if norm := normalizeGlobalEntityType(s); norm != "" {
						types[norm] = true
					}
				}
			}
		case string:
			for _, part := range strings.Split(raw, ",") {
				if norm := normalizeGlobalEntityType(part); norm != "" {
					types[norm] = true
				}
			}
		}
		if single := stringArg(input, "type"); single != "" {
			for _, part := range strings.Split(single, ",") {
				if norm := normalizeGlobalEntityType(part); norm != "" {
					types[norm] = true
				}
			}
		}
	}

	dateWin := strings.ToLower(strings.TrimSpace(stringArg(input, "date")))
	if dateWin == "" {
		dateWin = strings.ToLower(strings.TrimSpace(stringArg(input, "date_range")))
	}
	switch dateWin {
	case "7d", "30d", "90d", "365d":
	default:
		dateWin = "all"
	}

	sortMode := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))
	if sortMode != "newest" {
		sortMode = "relevance"
	}

	limit, offset := pageBounds(input, globalSearchDefaultLimit, globalSearchMaxLimit)

	return globalSearchParams{
		RawQuery:  rawQ,
		Types:     types,
		Date:      dateWin,
		WithNotes: boolArg(input, "with_notes"),
		WithMedia: boolArg(input, "with_media"),
		FromMe:    boolArg(input, "from_me"),
		Sort:      sortMode,
		Limit:     limit,
		Offset:    offset,
		Now:       now,
	}
}

func normalizeGlobalEntityType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "message", "messages", "msg", "msgs":
		return "message"
	case "chat", "chats", "conversation", "conversations", "group", "groups", "channel", "channels", "dm":
		return "chat"
	case "contact", "contacts", "person", "people", "user", "users":
		return "contact"
	default:
		return ""
	}
}

func boolArg(m map[string]any, key string) bool {
	if m == nil {
		return false
	}
	switch v := m[key].(type) {
	case bool:
		return v
	case string:
		s := strings.ToLower(strings.TrimSpace(v))
		return s == "1" || s == "true" || s == "yes"
	case float64:
		return v != 0
	default:
		return false
	}
}

func lowerNonEmpty(vals []string) []string {
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if low := strings.ToLower(strings.TrimSpace(v)); low != "" {
			out = append(out, low)
		}
	}
	return out
}

func buildTextPreFilter(pq mirror.ParsedQuery, cols []string, params dbx.Params) string {
	if !pq.HasTextQuery() || len(cols) == 0 {
		return ""
	}
	tokens := make([]string, 0, len(pq.Phrases)+len(pq.Terms))
	tokens = append(tokens, pq.Phrases...)
	tokens = append(tokens, pq.Terms...)
	if len(tokens) > 6 {
		tokens = tokens[:6]
	}

	var clauses []string
	for idx, tok := range tokens {
		key := fmt.Sprintf("tq%d", idx)
		params[key] = "%" + strings.ToLower(tok) + "%"
		orParts := make([]string, 0, len(cols))
		for _, col := range cols {
			orParts = append(orParts, fmt.Sprintf("lower(COALESCE(%s, '')) LIKE {:%s}", col, key))
		}
		clauses = append(clauses, "("+strings.Join(orParts, " OR ")+")")
	}
	return strings.Join(clauses, " AND ")
}

func searchGlobalMessages(app core.App, pq mirror.ParsedQuery, fromFilters, chatFilters []string, now time.Time) ([]GlobalSearchHit, error) {
	params := dbx.Params{"limit": globalSearchScanMessages}
	cols := []string{
		"m.body",
		"m.media_caption",
		"m.reply_preview",
		"m.forwarded_from",
		"m.sender_name",
		"m.sender_username",
		"m.topic_name",
		"m.link_preview_title",
		"m.link_preview_desc",
		"c.title",
		"c.username",
	}

	whereParts := []string{}
	if pre := buildTextPreFilter(pq, cols, params); pre != "" {
		whereParts = append(whereParts, pre)
	}
	for i, cf := range chatFilters {
		k := fmt.Sprintf("cf%d", i)
		params[k] = "%" + cf + "%"
		whereParts = append(whereParts, fmt.Sprintf("(lower(COALESCE(c.title,'')) LIKE {:%s} OR lower(COALESCE(c.username,'')) LIKE {:%s})", k, k))
	}

	sqlStr := `SELECT
		m.id,
		COALESCE(m.chat_id, '') AS chat_id,
		COALESCE(m.topic_name, '') AS topic_name,
		COALESCE(m.sender_contact_id, '') AS sender_contact_id,
		COALESCE(m.sender_name, '') AS sender_name,
		COALESCE(m.sender_username, '') AS sender_username,
		COALESCE(m.body, '') AS body,
		COALESCE(m.media_type, '') AS media_type,
		COALESCE(m.media_caption, '') AS media_caption,
		(TRIM(COALESCE(m.media_type, '')) != '' OR TRIM(COALESCE(m.media_thumb_data, '')) != '') AS has_media,
		COALESCE(m.reply_preview, '') AS reply_preview,
		COALESCE(m.forwarded_from, '') AS forwarded_from,
		COALESCE(m.link_preview_title, '') AS link_preview_title,
		COALESCE(m.link_preview_desc, '') AS link_preview_desc,
		COALESCE(m.sent_at, '') AS sent_at,
		COALESCE(m.last_seen_at, '') AS last_seen_at,
		COALESCE(m.is_from_me, 0) AS is_from_me,
		COALESCE(c.title, '') AS chat_title,
		COALESCE(c.chat_type, '') AS chat_type,
		COALESCE(c.username, '') AS chat_username,
		COALESCE(c.avatar_data, '') AS chat_avatar_data
	FROM messages m
	LEFT JOIN chats c ON c.id = m.chat_id`
	if len(whereParts) > 0 {
		sqlStr += " WHERE " + strings.Join(whereParts, " AND ")
	}
	sqlStr += " ORDER BY COALESCE(m.sent_at, m.last_seen_at, m.created) DESC LIMIT {:limit}"

	var rows []struct {
		ID               string `db:"id"`
		ChatID           string `db:"chat_id"`
		TopicName        string `db:"topic_name"`
		SenderContactID  string `db:"sender_contact_id"`
		SenderName       string `db:"sender_name"`
		SenderUsername   string `db:"sender_username"`
		Body             string `db:"body"`
		MediaType        string `db:"media_type"`
		MediaCaption     string `db:"media_caption"`
		HasMedia         bool   `db:"has_media"`
		ReplyPreview     string `db:"reply_preview"`
		ForwardedFrom    string `db:"forwarded_from"`
		LinkPreviewTitle string `db:"link_preview_title"`
		LinkPreviewDesc  string `db:"link_preview_desc"`
		SentAt           string `db:"sent_at"`
		LastSeenAt       string `db:"last_seen_at"`
		IsFromMe         bool   `db:"is_from_me"`
		ChatTitle        string `db:"chat_title"`
		ChatType         string `db:"chat_type"`
		ChatUsername     string `db:"chat_username"`
		ChatAvatarData   string `db:"chat_avatar_data"`
	}
	if err := app.DB().NewQuery(sqlStr).Bind(params).All(&rows); err != nil {
		return nil, err
	}

	out := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if !matchesSenderFilters(r.SenderName, r.SenderUsername, r.IsFromMe, fromFilters) {
			continue
		}
		if !matchesChatFilters(r.ChatTitle, r.ChatUsername, chatFilters) {
			continue
		}

		fields := []mirror.ScoredField{
			{Name: "body", Text: r.Body, Weight: 1.3},
			{Name: "media_caption", Text: r.MediaCaption, Weight: 1.15},
			{Name: "topic", Text: r.TopicName, Weight: 1.1},
			{Name: "sender", Text: strings.TrimSpace(r.SenderName + " " + r.SenderUsername), Weight: 1.05},
			{Name: "chat", Text: strings.TrimSpace(r.ChatTitle + " " + r.ChatUsername), Weight: 0.9},
			{Name: "link_preview", Text: strings.TrimSpace(r.LinkPreviewTitle + " " + r.LinkPreviewDesc), Weight: 0.85},
			{Name: "reply", Text: r.ReplyPreview, Weight: 0.7},
			{Name: "forwarded_from", Text: r.ForwardedFrom, Weight: 0.7},
		}
		score, matched, matchedFields := mirror.ScoreTextFields(pq, fields)
		if !matched {
			continue
		}
		ts := firstNonEmpty(r.SentAt, r.LastSeenAt)
		score += mirror.RecencyScoreBoost(ts, now)

		snippetSource := firstNonEmpty(r.Body, r.MediaCaption, r.LinkPreviewTitle, r.ReplyPreview)
		if snippetSource == "" && r.MediaType != "" {
			snippetSource = "[" + r.MediaType + "]"
		}
		snippet := mirror.BuildCenteredSnippet(snippetSource, pq.HighlightTerms, 220)

		chatTitle := firstNonEmpty(r.ChatTitle, r.ChatUsername, "Chat")
		senderName := r.SenderName
		if senderName == "" {
			if r.IsFromMe {
				senderName = "You"
			} else if r.SenderUsername != "" {
				senderName = "@" + strings.TrimPrefix(r.SenderUsername, "@")
			} else {
				senderName = chatTitle
			}
		}

		subtitleParts := []string{senderName}
		if r.TopicName != "" {
			subtitleParts = append(subtitleParts, "# "+r.TopicName)
		}

		if matchedFields == nil {
			matchedFields = []string{}
		}
		out = append(out, GlobalSearchHit{
			Type:            "message",
			ID:              r.ID,
			Title:           chatTitle,
			Subtitle:        strings.Join(subtitleParts, " · "),
			Snippet:         snippet,
			Timestamp:       ts,
			Score:           score,
			MatchedFields:   matchedFields,
			ChatID:          r.ChatID,
			ChatTitle:       chatTitle,
			ChatType:        r.ChatType,
			TopicName:       r.TopicName,
			SenderName:      senderName,
			SenderContactID: r.SenderContactID,
			AvatarData:      r.ChatAvatarData,
			MediaType:       r.MediaType,
			HasMedia:        r.HasMedia,
			IsFromMe:        r.IsFromMe,
			HasNote:         false,
			MessageCount:    0,
		})
	}
	return out, nil
}

func searchGlobalChats(app core.App, pq mirror.ParsedQuery, chatFilters []string, now time.Time) ([]GlobalSearchHit, error) {
	params := dbx.Params{"limit": globalSearchScanChats}
	cols := []string{
		"title",
		"username",
		"description",
		"last_message_preview",
		"notes",
		"folder",
	}

	whereParts := []string{}
	if pre := buildTextPreFilter(pq, cols, params); pre != "" {
		whereParts = append(whereParts, pre)
	}
	for i, cf := range chatFilters {
		k := fmt.Sprintf("cf%d", i)
		params[k] = "%" + cf + "%"
		whereParts = append(whereParts, fmt.Sprintf("(lower(COALESCE(title,'')) LIKE {:%s} OR lower(COALESCE(username,'')) LIKE {:%s})", k, k))
	}

	sqlStr := `SELECT
		id,
		COALESCE(chat_key, '') AS chat_key,
		COALESCE(chat_type, 'dm') AS chat_type,
		COALESCE(title, '') AS title,
		COALESCE(username, '') AS username,
		COALESCE(description, '') AS description,
		COALESCE(avatar_data, '') AS avatar_data,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at,
		COALESCE(last_message_preview, '') AS last_message_preview,
		COALESCE(message_count, 0) AS message_count,
		COALESCE(notes, '') AS notes,
		COALESCE(folder, '') AS folder
	FROM chats`
	if len(whereParts) > 0 {
		sqlStr += " WHERE " + strings.Join(whereParts, " AND ")
	}
	sqlStr += " ORDER BY COALESCE(last_message_at, last_seen_at, updated) DESC LIMIT {:limit}"

	var rows []struct {
		ID                 string `db:"id"`
		ChatKey            string `db:"chat_key"`
		ChatType           string `db:"chat_type"`
		Title              string `db:"title"`
		Username           string `db:"username"`
		Description        string `db:"description"`
		AvatarData         string `db:"avatar_data"`
		LastMessageAt      string `db:"last_message_at"`
		LastSeenAt         string `db:"last_seen_at"`
		LastMessagePreview string `db:"last_message_preview"`
		MessageCount       int    `db:"message_count"`
		Notes              string `db:"notes"`
		Folder             string `db:"folder"`
	}
	if err := app.DB().NewQuery(sqlStr).Bind(params).All(&rows); err != nil {
		return nil, err
	}

	out := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if !matchesChatFilters(r.Title, r.Username, chatFilters) {
			continue
		}

		fields := []mirror.ScoredField{
			{Name: "title", Text: r.Title, Weight: 1.5},
			{Name: "username", Text: r.Username, Weight: 1.3},
			{Name: "notes", Text: r.Notes, Weight: 1.25},
			{Name: "description", Text: r.Description, Weight: 1.0},
			{Name: "last_message", Text: r.LastMessagePreview, Weight: 0.85},
			{Name: "folder", Text: r.Folder, Weight: 0.7},
		}
		score, matched, matchedFields := mirror.ScoreTextFields(pq, fields)
		if !matched {
			continue
		}
		ts := firstNonEmpty(r.LastMessageAt, r.LastSeenAt)
		score += mirror.RecencyScoreBoost(ts, now)

		title := firstNonEmpty(r.Title, formatAtHandle(r.Username), r.ChatKey, "Chat")
		subtitle := formatAtHandle(r.Username)
		snippetSource := pickBestSnippetSource(pq.HighlightTerms, r.Notes, r.Description, r.LastMessagePreview)
		snippet := mirror.BuildCenteredSnippet(snippetSource, pq.HighlightTerms, 220)

		if matchedFields == nil {
			matchedFields = []string{}
		}
		out = append(out, GlobalSearchHit{
			Type:          "chat",
			ID:            r.ID,
			Title:         title,
			Subtitle:      subtitle,
			Snippet:       snippet,
			Timestamp:     ts,
			Score:         score,
			MatchedFields: matchedFields,
			ChatID:        r.ID,
			ChatTitle:     title,
			ChatType:      firstNonEmpty(r.ChatType, "dm"),
			AvatarData:    r.AvatarData,
			HasNote:       strings.TrimSpace(r.Notes) != "",
			MessageCount:  r.MessageCount,
		})
	}
	return out, nil
}

func searchGlobalContacts(app core.App, pq mirror.ParsedQuery, now time.Time) ([]GlobalSearchHit, error) {
	params := dbx.Params{"limit": globalSearchScanContacts}
	cols := []string{
		"full_name",
		"username",
		"phone",
		"bio",
		"notes",
		"telegram_id",
	}

	whereParts := []string{}
	if pre := buildTextPreFilter(pq, cols, params); pre != "" {
		whereParts = append(whereParts, pre)
	}

	sqlStr := `SELECT
		id,
		COALESCE(telegram_id, '') AS telegram_id,
		COALESCE(username, '') AS username,
		COALESCE(full_name, '') AS full_name,
		COALESCE(phone, '') AS phone,
		COALESCE(bio, '') AS bio,
		COALESCE(avatar_data, '') AS avatar_data,
		COALESCE(notes, '') AS notes,
		COALESCE(last_seen_at, '') AS last_seen_at,
		COALESCE(updated, '') AS updated
	FROM contacts`
	if len(whereParts) > 0 {
		sqlStr += " WHERE " + strings.Join(whereParts, " AND ")
	}
	sqlStr += " ORDER BY COALESCE(last_seen_at, updated) DESC LIMIT {:limit}"

	var rows []struct {
		ID         string `db:"id"`
		TelegramID string `db:"telegram_id"`
		Username   string `db:"username"`
		FullName   string `db:"full_name"`
		Phone      string `db:"phone"`
		Bio        string `db:"bio"`
		AvatarData string `db:"avatar_data"`
		Notes      string `db:"notes"`
		LastSeenAt string `db:"last_seen_at"`
		Updated    string `db:"updated"`
	}
	if err := app.DB().NewQuery(sqlStr).Bind(params).All(&rows); err != nil {
		return nil, err
	}

	out := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		fields := []mirror.ScoredField{
			{Name: "full_name", Text: r.FullName, Weight: 1.5},
			{Name: "username", Text: r.Username, Weight: 1.35},
			{Name: "notes", Text: r.Notes, Weight: 1.25},
			{Name: "bio", Text: r.Bio, Weight: 1.05},
			{Name: "phone", Text: r.Phone, Weight: 1.0},
			{Name: "telegram_id", Text: r.TelegramID, Weight: 0.7},
		}
		score, matched, matchedFields := mirror.ScoreTextFields(pq, fields)
		if !matched {
			continue
		}
		ts := firstNonEmpty(r.LastSeenAt, r.Updated)
		score += mirror.RecencyScoreBoost(ts, now)

		subtitle := formatAtHandle(r.Username)
		title := firstNonEmpty(r.FullName, subtitle, r.Phone, r.TelegramID, "Contact")
		snippetSource := pickBestSnippetSource(pq.HighlightTerms, r.Notes, r.Bio, r.Phone)
		snippet := mirror.BuildCenteredSnippet(snippetSource, pq.HighlightTerms, 220)

		if matchedFields == nil {
			matchedFields = []string{}
		}
		out = append(out, GlobalSearchHit{
			Type:          "contact",
			ID:            r.ID,
			Title:         title,
			Subtitle:      subtitle,
			Snippet:       snippet,
			Timestamp:     ts,
			Score:         score,
			MatchedFields: matchedFields,
			AvatarData:    r.AvatarData,
			HasNote:       strings.TrimSpace(r.Notes) != "",
		})
	}
	return out, nil
}

func matchesSenderFilters(senderName, senderUsername string, isFromMe bool, filters []string) bool {
	if len(filters) == 0 {
		return true
	}
	hay := strings.ToLower(strings.TrimSpace(senderName + " " + senderUsername + " @" + strings.TrimPrefix(senderUsername, "@")))
	for _, f := range filters {
		clean := strings.TrimPrefix(f, "@")
		if clean == "me" || clean == "mine" || clean == "self" {
			if !isFromMe {
				return false
			}
			continue
		}
		if !strings.Contains(hay, f) && !strings.Contains(hay, clean) {
			return false
		}
	}
	return true
}

func matchesChatFilters(chatTitle, chatUsername string, filters []string) bool {
	if len(filters) == 0 {
		return true
	}
	hay := strings.ToLower(strings.TrimSpace(chatTitle + " " + chatUsername + " @" + strings.TrimPrefix(chatUsername, "@")))
	for _, f := range filters {
		clean := strings.TrimPrefix(f, "@")
		if !strings.Contains(hay, f) && !strings.Contains(hay, clean) {
			return false
		}
	}
	return true
}

func formatAtHandle(username string) string {
	u := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(username), "@"))
	if u == "" {
		return ""
	}
	return "@" + u
}

func pickBestSnippetSource(highlightTerms []string, candidates ...string) string {
	for _, term := range highlightTerms {
		lowTerm := strings.ToLower(term)
		for _, c := range candidates {
			if strings.TrimSpace(c) != "" && strings.Contains(strings.ToLower(c), lowTerm) {
				return c
			}
		}
	}
	return firstNonEmpty(candidates...)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
