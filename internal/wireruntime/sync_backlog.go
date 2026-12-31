package wireruntime

import (
	"context"
	"net/url"
	"strings"
	"sync"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const (
	syncRequestTTL     = 10 * time.Minute
	syncRequestDedup   = 12 * time.Second
	syncBacklogMaxWait = 4 * time.Second
)

// SyncBacklogItem is the strictly PII-free payload returned to the Chrome
// extension by GET /api/ingest/sync-backlog. It contains only canonical
// Telegram peer/topic identifiers and a validated https://web.telegram.org URL.
type SyncBacklogItem struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	ChatKey     string `json:"chat_key,omitempty"`
	TopicID     string `json:"topic_id,omitempty"`
	TelegramURL string `json:"telegram_url"`
	Status      string `json:"status"`
	RequestedAt string `json:"requested_at"`
}

// SyncBacklogResponse is returned by GET /api/ingest/sync-backlog.
type SyncBacklogResponse struct {
	Items        []SyncBacklogItem `json:"items"`
	PendingCount int               `json:"pending_count"`
}

// SyncRequestRecord is the owner-facing representation of a sync request.
type SyncRequestRecord struct {
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	ChatID        string `json:"chat_id,omitempty"`
	ChatKey       string `json:"chat_key,omitempty"`
	TopicName     string `json:"topic_name,omitempty"`
	TopicID       string `json:"topic_id,omitempty"`
	ContactID     string `json:"contact_id,omitempty"`
	TelegramURL   string `json:"telegram_url"`
	Status        string `json:"status"`
	ResultSummary string `json:"result_summary,omitempty"`
	RequestedAt   string `json:"requested_at"`
	ClaimedAt     string `json:"claimed_at,omitempty"`
	CompletedAt   string `json:"completed_at,omitempty"`
}

type syncBacklogSignal struct {
	mu sync.Mutex
	ch chan struct{}
}

func newSyncBacklogSignal() *syncBacklogSignal {
	return &syncBacklogSignal{ch: make(chan struct{})}
}

func (s *syncBacklogSignal) notify() {
	s.mu.Lock()
	close(s.ch)
	s.ch = make(chan struct{})
	s.mu.Unlock()
}

func (s *syncBacklogSignal) waitCh() <-chan struct{} {
	s.mu.Lock()
	ch := s.ch
	s.mu.Unlock()
	return ch
}

var globalSyncSignal = newSyncBacklogSignal()

// NotifySyncBacklog wakes any waiting extension backlog listeners immediately.
func NotifySyncBacklog() {
	globalSyncSignal.notify()
}

// WaitForSyncBacklog blocks until either a new sync request is enqueued,
// maxWait elapses (strictly capped at 4s so Drop suspend drains quickly), or ctx cancels.
func WaitForSyncBacklog(ctx context.Context, maxWait time.Duration) {
	if maxWait <= 0 {
		return
	}
	if maxWait > syncBacklogMaxWait {
		maxWait = syncBacklogMaxWait
	}
	ch := globalSyncSignal.waitCh()
	timer := time.NewTimer(maxWait)
	defer timer.Stop()
	select {
	case <-ch:
	case <-timer.C:
	case <-ctx.Done():
	}
}

// NormalizeSyncVariant returns "k" for Web K or "a" (default) for Web A.
func NormalizeSyncVariant(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "k", "/k", "/k/", "telegram_web_k", "web_k":
		return "k"
	default:
		return "a"
	}
}

// DetectPreferredTelegramVariant inspects the most recent extension ingest run
// to see whether the user is using Telegram Web K (/k/) or Web A (/a/, default).
func DetectPreferredTelegramVariant(app core.App) string {
	if app == nil {
		return "a"
	}
	var row struct {
		PageURL string `db:"page_url"`
		Surface string `db:"surface"`
	}
	err := app.DB().NewQuery(
		`SELECT COALESCE(page_url, '') AS page_url, COALESCE(surface, '') AS surface
		 FROM ingest_runs
		 WHERE TRIM(COALESCE(page_url, '')) != '' OR TRIM(COALESCE(surface, '')) != ''
		 ORDER BY created DESC
		 LIMIT 1`,
	).One(&row)
	if err != nil {
		return "a"
	}
	if strings.Contains(strings.ToLower(row.PageURL), "web.telegram.org/k") ||
		strings.EqualFold(strings.TrimSpace(row.Surface), "telegram_web_k") {
		return "k"
	}
	return "a"
}

// SanitizeTelegramSyncURL validates and canonicalizes a Telegram Web URL for
// on-demand sync backlog items. Allows:
//   - https://web.telegram.org/{a|k}/
//   - https://web.telegram.org/{a|k}/#<peerId>
//   - https://web.telegram.org/{a|k}/#<peerId>_<topicId>
//   - https://web.telegram.org/{a|k}/#@<username>
func SanitizeTelegramSyncURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\r\n\t\\") {
		return ""
	}
	if strings.Contains(s, "..") || strings.Contains(strings.ToLower(s), "%2e%2e") {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.RawQuery != "" {
		return ""
	}
	if !strings.EqualFold(u.Hostname(), "web.telegram.org") {
		return ""
	}
	var variantPath string
	switch u.Path {
	case "/a/", "/a", "/":
		variantPath = "/a/"
	case "/k/", "/k":
		variantPath = "/k/"
	default:
		return ""
	}
	frag := strings.TrimSpace(u.Fragment)
	if frag == "" {
		return "https://web.telegram.org" + variantPath
	}
	if strings.ContainsAny(frag, "/?&=# \t\r\n") {
		return ""
	}
	if strings.HasPrefix(frag, "@") {
		uname := NormalizeUsername(frag)
		if uname == "" || reservedTelegramUsernames[uname] {
			return ""
		}
		return "https://web.telegram.org" + variantPath + "#@" + uname
	}
	// Forum topic hash: -1001234567890_42
	if strings.Contains(frag, "_") {
		parts := strings.SplitN(frag, "_", 2)
		peer := NormalizeTelegramID(parts[0])
		tid := NormalizeTelegramID(parts[1])
		if peer == "" || peer != parts[0] || tid == "" || tid != parts[1] || strings.HasPrefix(tid, "-") || len(peer) > 20 || len(tid) > 12 {
			return ""
		}
		return "https://web.telegram.org" + variantPath + "#" + peer + "_" + tid
	}
	if id := NormalizeTelegramID(frag); id != "" && id == frag && len(id) <= 20 {
		return "https://web.telegram.org" + variantPath + "#" + id
	}
	return ""
}

func buildTelegramResourceURL(variant, peerToken, topicID string) string {
	v := NormalizeSyncVariant(variant)
	base := "https://web.telegram.org/" + v + "/"
	if peerToken == "" {
		return base
	}
	if topicID != "" && !strings.HasPrefix(peerToken, "@") {
		if tid := NormalizeTelegramID(topicID); tid != "" && !strings.HasPrefix(tid, "-") {
			if candidate := SanitizeTelegramSyncURL(base + "#" + peerToken + "_" + tid); candidate != "" {
				return candidate
			}
		}
	}
	if candidate := SanitizeTelegramSyncURL(base + "#" + peerToken); candidate != "" {
		return candidate
	}
	return base
}

func normalizeSyncKind(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "chat", "topic", "members", "contact", "overview":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "overview"
	}
}

func expireStaleSyncRequests(app core.App, now time.Time) {
	cutoff := now.UTC().Format(time.RFC3339)
	var exists struct {
		HasExpired int `db:"has_expired"`
	}
	if err := app.DB().NewQuery(
		`SELECT 1 AS has_expired
		 FROM sync_requests
		 WHERE status IN ('pending', 'claimed')
		   AND TRIM(COALESCE(expires_at, '')) != ''
		   AND expires_at < {:now}
		 LIMIT 1`,
	).Bind(dbx.Params{"now": cutoff}).One(&exists); err != nil || exists.HasExpired == 0 {
		return
	}
	_, _ = app.DB().NewQuery(
		`UPDATE sync_requests
		 SET status = 'failed',
		     result_summary = CASE WHEN TRIM(COALESCE(result_summary, '')) = '' THEN 'Timed out waiting for extension.' ELSE result_summary END,
		     completed_at = {:now}
		 WHERE status IN ('pending', 'claimed')
		   AND TRIM(COALESCE(expires_at, '')) != ''
		   AND expires_at < {:now}`,
	).Bind(dbx.Params{"now": cutoff}).Execute()
}

func syncRequestFromRecord(r *core.Record) SyncRequestRecord {
	return SyncRequestRecord{
		ID:            r.Id,
		Kind:          r.GetString("kind"),
		ChatID:        r.GetString("chat_id"),
		ChatKey:       r.GetString("chat_key"),
		TopicName:     r.GetString("topic_name"),
		TopicID:       r.GetString("topic_id"),
		ContactID:     r.GetString("contact_id"),
		TelegramURL:   r.GetString("telegram_url"),
		Status:        r.GetString("status"),
		ResultSummary: r.GetString("result_summary"),
		RequestedAt:   r.GetString("requested_at"),
		ClaimedAt:     r.GetString("claimed_at"),
		CompletedAt:   r.GetString("completed_at"),
	}
}

// EnqueueSyncRequest resolves the canonical Telegram Web URL for a mirror resource,
// persists a pending sync task into sync_requests, and immediately wakes any
// connected Wire Chrome extension listening on /api/ingest/sync-backlog.
func EnqueueSyncRequest(app core.App, input map[string]any) (*SyncRequestRecord, error) {
	now := time.Now().UTC()
	expireStaleSyncRequests(app, now)

	kind := normalizeSyncKind(stringArg(input, "kind"))
	chatID := strings.TrimSpace(stringArg(input, "chat_id"))
	chatKey := strings.TrimSpace(stringArg(input, "chat_key"))
	topicName := strings.TrimSpace(stringArg(input, "topic_name"))
	topicID := NormalizeTelegramID(stringArg(input, "topic_id"))
	contactID := strings.TrimSpace(stringArg(input, "contact_id"))
	rawVariant := strings.TrimSpace(stringArg(input, "variant"))
	variant := DetectPreferredTelegramVariant(app)
	if rawVariant != "" {
		variant = NormalizeSyncVariant(rawVariant)
	}

	peerToken := ""
	if chatID != "" {
		if chatRec, err := app.FindRecordById("chats", chatID); err == nil && chatRec != nil {
			if chatKey == "" {
				chatKey = strings.TrimSpace(chatRec.GetString("chat_key"))
			}
			peerToken = resolveTelegramHashToken(
				chatRec.GetString("chat_key"),
				chatRec.GetString("natural_key"),
				chatRec.GetString("username"),
			)
			if topicID == "" && topicName != "" {
				var tpRow struct {
					TopicID string `db:"topic_id"`
				}
				if err := app.DB().NewQuery(
					`SELECT COALESCE(topic_id, '') AS topic_id
					 FROM chat_topics
					 WHERE chat_id = {:cid} AND lower(TRIM(title)) = lower(TRIM({:t}))
					 LIMIT 1`,
				).Bind(dbx.Params{"cid": chatID, "t": topicName}).One(&tpRow); err == nil {
					topicID = NormalizeTelegramID(tpRow.TopicID)
				}
			}
		}
	}

	if peerToken == "" && contactID != "" {
		if cRec, err := app.FindRecordById("contacts", contactID); err == nil && cRec != nil {
			tgID := NormalizeTelegramID(cRec.GetString("telegram_id"))
			uname := NormalizeUsername(cRec.GetString("username"))
			if tgID != "" && !strings.HasPrefix(tgID, "-") {
				peerToken = tgID
				if chatKey == "" {
					chatKey = "tg:" + tgID
				}
			} else if uname != "" && !reservedTelegramUsernames[uname] {
				peerToken = "@" + uname
				if chatKey == "" {
					chatKey = "tg:@" + uname
				}
			}
		}
	}

	if peerToken == "" && chatKey != "" {
		peerToken = resolveTelegramHashToken(chatKey, "", "")
	}

	telegramURL := buildTelegramResourceURL(variant, peerToken, topicID)
	if rawURL := SanitizeTelegramSyncURL(stringArg(input, "telegram_url")); rawURL != "" && peerToken == "" {
		telegramURL = rawURL
	}

	// Deduplicate rapid repeat clicks on the exact same resource within 12s.
	recentCutoff := now.Add(-syncRequestDedup).Format(time.RFC3339)
	existing, _ := app.FindRecordsByFilter(
		"sync_requests",
		"status = 'pending' && kind = {:k} && telegram_url = {:u} && requested_at >= {:since}",
		"-requested_at",
		1,
		0,
		dbx.Params{"k": kind, "u": telegramURL, "since": recentCutoff},
	)
	if len(existing) > 0 {
		out := syncRequestFromRecord(existing[0])
		NotifySyncBacklog()
		return &out, nil
	}

	col, err := app.FindCollectionByNameOrId("sync_requests")
	if err != nil {
		return nil, err
	}
	rec := core.NewRecord(col)
	rec.Set("kind", kind)
	rec.Set("chat_id", chatID)
	rec.Set("chat_key", chatKey)
	rec.Set("topic_name", topicName)
	rec.Set("topic_id", topicID)
	rec.Set("contact_id", contactID)
	rec.Set("telegram_url", telegramURL)
	rec.Set("status", "pending")
	rec.Set("result_summary", "")
	rec.Set("requested_at", now.Format(time.RFC3339))
	rec.Set("expires_at", now.Add(syncRequestTTL).Format(time.RFC3339))
	if err := app.Save(rec); err != nil {
		return nil, err
	}

	NotifySyncBacklog()
	out := syncRequestFromRecord(rec)
	return &out, nil
}

// ListPendingSyncBacklog returns pending PII-free sync requests oldest-first
// (FIFO) for the Chrome extension to claim and execute immediately.
func ListPendingSyncBacklog(app core.App, limit int) (*SyncBacklogResponse, error) {
	if limit <= 0 {
		limit = 10
	}
	if limit > 25 {
		limit = 25
	}
	expireStaleSyncRequests(app, time.Now().UTC())

	recs, err := app.FindRecordsByFilter(
		"sync_requests",
		"status = 'pending'",
		"requested_at",
		limit,
		0,
	)
	if err != nil {
		return nil, err
	}

	items := make([]SyncBacklogItem, 0, len(recs))
	for _, r := range recs {
		safeURL := SanitizeTelegramSyncURL(r.GetString("telegram_url"))
		if safeURL == "" {
			continue
		}
		items = append(items, SyncBacklogItem{
			ID:          r.Id,
			Kind:        normalizeSyncKind(r.GetString("kind")),
			ChatKey:     strings.TrimSpace(r.GetString("chat_key")),
			TopicID:     NormalizeTelegramID(r.GetString("topic_id")),
			TelegramURL: safeURL,
			Status:      r.GetString("status"),
			RequestedAt: r.GetString("requested_at"),
		})
	}

	var countRow struct {
		N int `db:"n"`
	}
	_ = app.DB().NewQuery(`SELECT COUNT(*) AS n FROM sync_requests WHERE status = 'pending'`).One(&countRow)

	return &SyncBacklogResponse{
		Items:        items,
		PendingCount: countRow.N,
	}, nil
}

// AckSyncRequest updates a sync_requests item from the Chrome extension
// ("claimed" | "done" | "failed").
func AckSyncRequest(app core.App, id, status, resultSummary string) (*SyncRequestRecord, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, badRequest("id is required")
	}
	status = strings.ToLower(strings.TrimSpace(status))
	switch status {
	case "claimed", "done", "failed":
	default:
		return nil, badRequest("status must be claimed, done, or failed")
	}
	rec, err := app.FindRecordById("sync_requests", id)
	if err != nil {
		return nil, notFound("sync request not found")
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	rec.Set("status", status)
	if summary := strings.TrimSpace(resultSummary); summary != "" {
		if len(summary) > 400 {
			summary = summary[:400]
		}
		rec.Set("result_summary", summary)
	}
	if status == "claimed" && rec.GetString("claimed_at") == "" {
		rec.Set("claimed_at", nowISO)
	}
	if status == "done" || status == "failed" {
		rec.Set("completed_at", nowISO)
	}
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	out := syncRequestFromRecord(rec)
	return &out, nil
}

// GetSyncRequestStatus returns status for one sync request (when id is provided)
// and the total count of active pending/claimed sync requests.
func GetSyncRequestStatus(app core.App, id string) (map[string]any, error) {
	expireStaleSyncRequests(app, time.Now().UTC())
	var counts struct {
		Pending int `db:"pending"`
		Claimed int `db:"claimed"`
	}
	_ = app.DB().NewQuery(
		`SELECT
			SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
			SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed
		 FROM sync_requests`,
	).One(&counts)

	out := map[string]any{
		"pending_count": counts.Pending,
		"claimed_count": counts.Claimed,
	}
	if id = strings.TrimSpace(id); id != "" {
		rec, err := app.FindRecordById("sync_requests", id)
		if err != nil {
			return nil, notFound("sync request not found")
		}
		out["request"] = syncRequestFromRecord(rec)
	}
	return out, nil
}
