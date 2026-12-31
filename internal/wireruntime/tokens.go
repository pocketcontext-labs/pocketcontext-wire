package wireruntime

import (
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	ingestTokenPrefix        = "wire_ing_"
	ingestTokenTouchThrottle = 1 * time.Hour
)

var tokenNow = func() time.Time { return time.Now().UTC() }

func hashIngestToken(plain string) string {
	return mirror.HashIngestToken(plain)
}

func CreateIngestToken(app core.App, label string) (plain string, meta IngestTokenMeta, err error) {
	label = strings.TrimSpace(label)
	if label == "" {
		label = "Chrome Extension"
	}
	if len(label) > 80 {
		return "", IngestTokenMeta{}, badRequest("token label must be at most 80 characters")
	}
	plain, prefix, hash, err := mirror.GenerateIngestToken(ingestTokenPrefix)
	if err != nil {
		return "", IngestTokenMeta{}, err
	}

	col, err := app.FindCollectionByNameOrId("ingest_tokens")
	if err != nil {
		return "", IngestTokenMeta{}, err
	}
	rec := core.NewRecord(col)
	rec.Set("label", label)
	rec.Set("token_prefix", prefix)
	rec.Set("token_hash", hash)
	rec.Set("last_used_at", "")
	rec.Set("revoked_at", "")
	if err := app.Save(rec); err != nil {
		return "", IngestTokenMeta{}, err
	}
	meta = IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  rec.GetString("last_used_at"),
		RevokedAt:   rec.GetString("revoked_at"),
		Created:     rec.GetString("created"),
	}
	return plain, meta, nil
}

func ListIngestTokens(app core.App) ([]IngestTokenMeta, error) {
	records, err := app.FindRecordsByFilter("ingest_tokens", "", "-created", 100, 0)
	if err != nil {
		return nil, err
	}
	out := make([]IngestTokenMeta, 0, len(records))
	for _, r := range records {
		out = append(out, IngestTokenMeta{
			ID:          r.Id,
			Label:       r.GetString("label"),
			TokenPrefix: r.GetString("token_prefix"),
			LastUsedAt:  r.GetString("last_used_at"),
			RevokedAt:   r.GetString("revoked_at"),
			Created:     r.GetString("created"),
		})
	}
	return out, nil
}

func RevokeIngestToken(app core.App, id string) (IngestTokenMeta, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return IngestTokenMeta{}, badRequest("token id is required")
	}
	rec, err := app.FindRecordById("ingest_tokens", id)
	if err != nil {
		return IngestTokenMeta{}, notFound("ingest token not found")
	}
	if rec.GetString("revoked_at") == "" {
		rec.Set("revoked_at", NowUTC())
		if err := app.Save(rec); err != nil {
			return IngestTokenMeta{}, err
		}
	}
	return IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  rec.GetString("last_used_at"),
		RevokedAt:   rec.GetString("revoked_at"),
		Created:     rec.GetString("created"),
	}, nil
}

func ValidateIngestToken(app core.App, rawToken string) (*IngestTokenMeta, bool) {
	return validateIngestToken(app, rawToken, true)
}

func ValidateIngestTokenReadOnly(app core.App, rawToken string) (*IngestTokenMeta, bool) {
	return validateIngestToken(app, rawToken, false)
}

func validateIngestToken(app core.App, rawToken string, touch bool) (*IngestTokenMeta, bool) {
	token := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(token, ingestTokenPrefix) || len(token) < len(ingestTokenPrefix)+16 {
		return nil, false
	}
	wantHash := hashIngestToken(token)
	rec, err := app.FindFirstRecordByFilter("ingest_tokens", "token_hash = {:h}", dbx.Params{"h": wantHash})
	if err != nil || rec == nil {
		return nil, false
	}
	gotHash := rec.GetString("token_hash")
	if !mirror.VerifyIngestTokenHash(token, gotHash) {
		return nil, false
	}
	if rec.GetString("revoked_at") != "" {
		return nil, false
	}
	lastUsedAt := rec.GetString("last_used_at")
	if touch {
		now := tokenNow().UTC()
		shouldWrite := lastUsedAt == ""
		if !shouldWrite {
			if prev, parseErr := time.Parse(time.RFC3339, lastUsedAt); parseErr != nil || now.Sub(prev) >= ingestTokenTouchThrottle {
				shouldWrite = true
			}
		}
		if shouldWrite {
			lastUsedAt = now.Format(time.RFC3339)
			rec.Set("last_used_at", lastUsedAt)
			_ = app.Save(rec)
		}
	}
	return &IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  lastUsedAt,
		RevokedAt:   "",
		Created:     rec.GetString("created"),
	}, true
}

const mcpRedirectsSettingKey = "mcp_redirect_exceptions"

func MCPRedirectExceptions(app core.App) ([]string, error) {
	rec, err := app.FindFirstRecordByFilter("wire_settings", "key = {:k}", dbx.Params{"k": mcpRedirectsSettingKey})
	if err != nil || rec == nil {
		return nil, nil
	}
	var out []string
	if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out, nil
}

func SetMCPRedirectExceptions(app core.App, uris []string) ([]string, error) {
	cleaned := make([]string, 0, len(uris))
	seen := map[string]bool{}
	for _, raw := range uris {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		u, err := url.Parse(s)
		if err != nil || (u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))) {
			return nil, badRequest("redirect URI must be https:// or loopback http://")
		}
		if !seen[s] {
			seen[s] = true
			cleaned = append(cleaned, s)
		}
	}
	encoded, err := json.Marshal(cleaned)
	if err != nil {
		return nil, err
	}
	rec, err := app.FindFirstRecordByFilter("wire_settings", "key = {:k}", dbx.Params{"k": mcpRedirectsSettingKey})
	if err != nil || rec == nil {
		col, err := app.FindCollectionByNameOrId("wire_settings")
		if err != nil {
			return nil, err
		}
		rec = core.NewRecord(col)
		rec.Set("key", mcpRedirectsSettingKey)
	}
	rec.Set("value_json", string(encoded))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return cleaned, nil
}
