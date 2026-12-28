package wireruntime

import (
	"net/url"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// EnrichmentKind identifies one category of incomplete Telegram entities
// eligible for opt-in browser Autopilot visits.
type EnrichmentKind string

const (
	EnrichmentKindDMs      EnrichmentKind = "dms"
	EnrichmentKindGroups   EnrichmentKind = "groups"
	EnrichmentKindChannels EnrichmentKind = "channels"
	EnrichmentKindContacts EnrichmentKind = "contacts"
)

// EnrichmentItem is a minimal, PII-free navigation target returned by
// GET /api/ingest/enrichment-queue for the Chrome extension Autopilot.
type EnrichmentItem struct {
	Key      string         `json:"key"`
	Kind     EnrichmentKind `json:"kind"`
	URL      string         `json:"url"`
	Priority int            `json:"priority"`
}

// ChatWatermark summarizes what Wire already stores for a single chat using
// strictly PII-free metadata (counts, numeric message UIDs, timestamps) so
// Autopilot can skip already-synced chats and stop scrolling as soon as it
// hits already-captured messages.
type ChatWatermark struct {
	MessageCount  int      `json:"message_count"`
	LatestMsgUID  string   `json:"latest_msg_uid,omitempty"`
	OldestMsgUID  string   `json:"oldest_msg_uid,omitempty"`
	KnownMsgUIDs  []string `json:"known_msg_uids,omitempty"`
	LastMessageAt string   `json:"last_message_at,omitempty"`
}

// EnrichmentQueueResponse summarizes pending enrichment items, per-kind totals,
// and PII-free per-chat sync watermarks for incremental Autopilot skip logic.
type EnrichmentQueueResponse struct {
	Items          []EnrichmentItem         `json:"items"`
	Counts         map[string]int           `json:"counts"`
	ChatWatermarks map[string]ChatWatermark `json:"chat_watermarks"`
}

type enrichmentCandidate struct {
	item   EnrichmentItem
	sortAt string
}

// NormalizeTelegramVariant returns "a" for Telegram Web A or "k" (default) for Web K.
func NormalizeTelegramVariant(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "a", "/a", "/a/", "telegram_web_a", "web_a":
		return "a"
	default:
		return "k"
	}
}

// ParseEnrichmentKinds parses a comma-separated kinds query param.
// An empty input selects all four supported kinds.
func ParseEnrichmentKinds(raw string) map[EnrichmentKind]bool {
	all := map[EnrichmentKind]bool{
		EnrichmentKindDMs:      true,
		EnrichmentKindGroups:   true,
		EnrichmentKindChannels: true,
		EnrichmentKindContacts: true,
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return all
	}
	out := map[EnrichmentKind]bool{}
	for _, part := range strings.Split(trimmed, ",") {
		switch EnrichmentKind(strings.ToLower(strings.TrimSpace(part))) {
		case EnrichmentKindDMs:
			out[EnrichmentKindDMs] = true
		case EnrichmentKindGroups:
			out[EnrichmentKindGroups] = true
		case EnrichmentKindChannels:
			out[EnrichmentKindChannels] = true
		case EnrichmentKindContacts:
			out[EnrichmentKindContacts] = true
		}
	}
	return out
}

// BuildEnrichmentQueue queries SQLite for chats/contacts missing captured
// messages across the selected kinds, returning only safe canonical
// https://web.telegram.org/{k|a}/#... URLs (never private text, titles, names,
// phone numbers, or notes), ordered by priority and recency.
func BuildEnrichmentQueue(app core.App, kinds map[EnrichmentKind]bool, limit int, variant string) (*EnrichmentQueueResponse, error) {
	if limit <= 0 {
		limit = 25
	}
	if limit > 100 {
		limit = 100
	}
	v := NormalizeTelegramVariant(variant)
	if len(kinds) == 0 {
		return &EnrichmentQueueResponse{
			Items: []EnrichmentItem{},
			Counts: map[string]int{
				string(EnrichmentKindDMs):      0,
				string(EnrichmentKindGroups):   0,
				string(EnrichmentKindChannels): 0,
				string(EnrichmentKindContacts): 0,
			},
			ChatWatermarks: map[string]ChatWatermark{},
		}, nil
	}

	dms, err := collectChatEnrichments(app, []string{"dm", "saved", ""}, EnrichmentKindDMs, 100, v)
	if err != nil {
		return nil, err
	}
	groups, err := collectChatEnrichments(app, []string{"group"}, EnrichmentKindGroups, 90, v)
	if err != nil {
		return nil, err
	}
	channels, err := collectChatEnrichments(app, []string{"channel"}, EnrichmentKindChannels, 80, v)
	if err != nil {
		return nil, err
	}
	contacts, err := collectContactEnrichments(app, v)
	if err != nil {
		return nil, err
	}
	watermarks, err := collectChatWatermarks(app)
	if err != nil {
		return nil, err
	}

	counts := map[string]int{
		string(EnrichmentKindDMs):      len(dms),
		string(EnrichmentKindGroups):   len(groups),
		string(EnrichmentKindChannels): len(channels),
		string(EnrichmentKindContacts): len(contacts),
	}

	var combined []enrichmentCandidate
	if kinds[EnrichmentKindDMs] {
		combined = append(combined, dms...)
	}
	if kinds[EnrichmentKindGroups] {
		combined = append(combined, groups...)
	}
	if kinds[EnrichmentKindChannels] {
		combined = append(combined, channels...)
	}
	if kinds[EnrichmentKindContacts] {
		combined = append(combined, contacts...)
	}

	sort.Slice(combined, func(i, j int) bool {
		if combined[i].item.Priority != combined[j].item.Priority {
			return combined[i].item.Priority > combined[j].item.Priority
		}
		if combined[i].sortAt != combined[j].sortAt {
			return combined[i].sortAt > combined[j].sortAt
		}
		return combined[i].item.Key < combined[j].item.Key
	})

	items := make([]EnrichmentItem, 0, min(limit, len(combined)))
	seenURLs := map[string]bool{}
	for _, cand := range combined {
		if seenURLs[cand.item.URL] {
			continue
		}
		seenURLs[cand.item.URL] = true
		items = append(items, cand.item)
		if len(items) >= limit {
			break
		}
	}

	return &EnrichmentQueueResponse{
		Items:          items,
		Counts:         counts,
		ChatWatermarks: watermarks,
	}, nil
}

const maxKnownUIDsPerChat = 64

func collectChatWatermarks(app core.App) (map[string]ChatWatermark, error) {
	var chatRows []struct {
		ID            string `db:"id"`
		ChatKey       string `db:"chat_key"`
		MessageCount  int    `db:"message_count"`
		LastMessageAt string `db:"last_message_at"`
	}
	if err := app.DB().NewQuery(
		`SELECT id,
			COALESCE(chat_key, '') AS chat_key,
			COALESCE(message_count, 0) AS message_count,
			COALESCE(last_message_at, '') AS last_message_at
		 FROM chats
		 WHERE COALESCE(message_count, 0) > 0
		   AND TRIM(COALESCE(chat_key, '')) != ''
		 ORDER BY CASE WHEN COALESCE(list_order, 0) > 0 THEN 0 ELSE 1 END,
		          list_order ASC,
		          last_message_at DESC
		 LIMIT 1000`,
	).All(&chatRows); err != nil {
		return nil, err
	}

	out := make(map[string]ChatWatermark, len(chatRows))
	chatIDToKey := make(map[string]string, len(chatRows))
	for _, r := range chatRows {
		key := strings.TrimSpace(r.ChatKey)
		if key == "" {
			continue
		}
		chatIDToKey[r.ID] = key
		out[key] = ChatWatermark{
			MessageCount:  r.MessageCount,
			LastMessageAt: strings.TrimSpace(r.LastMessageAt),
		}
	}
	if len(chatIDToKey) == 0 {
		return out, nil
	}

	var msgRows []struct {
		ChatID     string `db:"chat_id"`
		MessageUID string `db:"message_uid"`
	}
	if err := app.DB().NewQuery(
		`SELECT chat_id, TRIM(message_uid) AS message_uid
		 FROM messages
		 WHERE TRIM(COALESCE(message_uid, '')) != ''
		 ORDER BY chat_id ASC,
		          CASE WHEN TRIM(message_uid) GLOB '[0-9]*' THEN CAST(TRIM(message_uid) AS REAL) ELSE 0 END DESC,
		          sent_at DESC,
		          created DESC`,
	).All(&msgRows); err != nil {
		return nil, err
	}

	for _, r := range msgRows {
		key, ok := chatIDToKey[r.ChatID]
		if !ok {
			continue
		}
		uid := strings.TrimSpace(r.MessageUID)
		if uid == "" {
			continue
		}
		wm := out[key]
		if wm.LatestMsgUID == "" {
			wm.LatestMsgUID = uid
		}
		wm.OldestMsgUID = uid
		if len(wm.KnownMsgUIDs) < maxKnownUIDsPerChat {
			if len(wm.KnownMsgUIDs) == 0 || wm.KnownMsgUIDs[len(wm.KnownMsgUIDs)-1] != uid {
				wm.KnownMsgUIDs = append(wm.KnownMsgUIDs, uid)
			}
		}
		out[key] = wm
	}
	return out, nil
}

var reservedTelegramUsernames = map[string]bool{
	"me":          true,
	"login":       true,
	"auth":        true,
	"settings":    true,
	"unavailable": true,
	"unknown":     true,
	"null":        true,
	"undefined":   true,
	"404":         true,
}

func resolveTelegramHashToken(chatKey, naturalKey, username string) string {
	// Prefer numeric peer ID when present because it works for private chats,
	// private groups, and public channels alike.
	for _, raw := range []string{chatKey, naturalKey} {
		if id := NormalizeTelegramID(raw); id != "" {
			return id
		}
	}
	for _, raw := range []string{username, strings.TrimPrefix(strings.TrimSpace(chatKey), "tg:"), strings.TrimPrefix(strings.TrimSpace(naturalKey), "tg:")} {
		if u := NormalizeUsername(raw); u != "" && !reservedTelegramUsernames[u] {
			return "@" + u
		}
	}
	return ""
}

func buildTelegramVariantURL(variant, hashToken string) string {
	if hashToken == "" {
		return ""
	}
	raw := "https://web.telegram.org/" + NormalizeTelegramVariant(variant) + "/#" + hashToken
	return SanitizeTelegramEnrichmentURL(raw)
}

func collectChatEnrichments(app core.App, chatTypes []string, kind EnrichmentKind, priority int, variant string) ([]enrichmentCandidate, error) {
	placeholders := make([]string, len(chatTypes))
	for i, ct := range chatTypes {
		placeholders[i] = "'" + ct + "'"
	}
	sql := `SELECT id,
		COALESCE(natural_key, '') AS natural_key,
		COALESCE(chat_key, '') AS chat_key,
		COALESCE(username, '') AS username,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM chats
		WHERE COALESCE(message_count, 0) = 0
		  AND lower(COALESCE(chat_type, '')) IN (` + strings.Join(placeholders, ",") + `)
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 250`

	var rows []struct {
		ID            string `db:"id"`
		NaturalKey    string `db:"natural_key"`
		ChatKey       string `db:"chat_key"`
		Username      string `db:"username"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}

	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		token := resolveTelegramHashToken(r.ChatKey, r.NaturalKey, r.Username)
		safeURL := buildTelegramVariantURL(variant, token)
		if safeURL == "" || seen[safeURL] {
			continue
		}
		seen[safeURL] = true
		sortAt := r.LastMessageAt
		if sortAt == "" {
			sortAt = r.LastSeenAt
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      string(kind) + ":" + token,
				Kind:     kind,
				URL:      safeURL,
				Priority: priority,
			},
			sortAt: sortAt,
		})
	}
	return out, nil
}

func collectContactEnrichments(app core.App, variant string) ([]enrichmentCandidate, error) {
	sql := `SELECT c.id,
		COALESCE(c.telegram_id, '') AS telegram_id,
		COALESCE(c.username, '') AS username,
		COALESCE(c.last_seen_at, '') AS last_seen_at
		FROM contacts c
		WHERE (
			TRIM(COALESCE(c.telegram_id, '')) != ''
			OR TRIM(COALESCE(c.username, '')) != ''
		)
		  AND NOT EXISTS (
			SELECT 1 FROM chats ch
			WHERE (TRIM(COALESCE(c.telegram_id, '')) != '' AND ch.chat_key = 'tg:' || c.telegram_id)
			   OR (TRIM(COALESCE(c.username, '')) != '' AND (lower(ch.username) = lower(c.username) OR lower(ch.chat_key) = 'tg:@' || lower(c.username)))
		  )
		ORDER BY c.last_seen_at DESC
		LIMIT 250`

	var rows []struct {
		ID         string `db:"id"`
		TelegramID string `db:"telegram_id"`
		Username   string `db:"username"`
		LastSeenAt string `db:"last_seen_at"`
	}
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}

	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		token := ""
		if id := NormalizeTelegramID(r.TelegramID); id != "" && !strings.HasPrefix(id, "-") {
			token = id
		} else if u := NormalizeUsername(r.Username); u != "" && !reservedTelegramUsernames[u] {
			token = "@" + u
		}
		safeURL := buildTelegramVariantURL(variant, token)
		if safeURL == "" || seen[safeURL] {
			continue
		}
		seen[safeURL] = true
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "contact:" + token,
				Kind:     EnrichmentKindContacts,
				URL:      safeURL,
				Priority: 70,
			},
			sortAt: r.LastSeenAt,
		})
	}
	return out, nil
}

// SanitizeTelegramEnrichmentURL ensures the enrichment queue only ever emits
// safe, canonical read-only https://web.telegram.org/{k|a}/#<peer_id|@username>
// URLs (with query strings, credentials, custom ports, traversal segments, and
// non-Telegram hosts rejected).
func SanitizeTelegramEnrichmentURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\r\n\t\\") {
		return ""
	}
	if strings.Contains(s, "..") || strings.Contains(strings.ToLower(s), "%2e%2e") {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil {
		return ""
	}
	if u.Scheme != "https" {
		return ""
	}
	if u.User != nil || u.Port() != "" || u.RawQuery != "" {
		return ""
	}
	if !strings.EqualFold(u.Hostname(), "web.telegram.org") {
		return ""
	}
	var variantPath string
	switch u.Path {
	case "/k/", "/k":
		variantPath = "/k/"
	case "/a/", "/a":
		variantPath = "/a/"
	default:
		return ""
	}
	frag := strings.TrimSpace(u.Fragment)
	if frag == "" || strings.ContainsAny(frag, "/?&=# \t\r\n") {
		return ""
	}

	var cleanFrag string
	if id := NormalizeTelegramID(frag); id != "" && id == frag && len(id) <= 20 {
		cleanFrag = id
	} else if strings.HasPrefix(frag, "@") {
		uname := NormalizeUsername(frag)
		if uname == "" || reservedTelegramUsernames[uname] {
			return ""
		}
		cleanFrag = "@" + uname
	} else {
		return ""
	}

	return "https://web.telegram.org" + variantPath + "#" + cleanFrag
}
