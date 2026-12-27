package wireruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"time"
)

const idAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789"

// RecordID derives a deterministic 15-character PocketBase-compatible ID from
// a collection name and natural key.
func RecordID(collection, naturalKey string) string {
	sum := sha256.Sum256([]byte(collection + ":" + naturalKey))
	out := make([]byte, 15)
	for i := 0; i < 15; i++ {
		out[i] = idAlphabet[int(sum[i])%len(idAlphabet)]
	}
	return string(out)
}

// ShortHash returns the first 16 hex chars of SHA-256 for composite natural keys.
func ShortHash(parts ...string) string {
	h := sha256.New()
	for i, p := range parts {
		if i > 0 {
			h.Write([]byte{0})
		}
		h.Write([]byte(strings.TrimSpace(p)))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

var nonSlugRe = regexp.MustCompile(`[^a-z0-9]+`)

// Slugify produces a lowercase ASCII-safe slug for fallback keys.
func Slugify(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = nonSlugRe.ReplaceAllString(s, "-")
	return strings.Trim(s, "-")
}

// NormalizeUsername cleans a Telegram @username into lowercase without leading @.
func NormalizeUsername(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "https://t.me/")
	s = strings.TrimPrefix(s, "http://t.me/")
	s = strings.TrimPrefix(s, "t.me/")
	s = strings.TrimPrefix(s, "@")
	s = strings.Trim(s, "/")
	if idx := strings.IndexAny(s, "?#/"); idx >= 0 {
		s = s[:idx]
	}
	s = strings.ToLower(strings.TrimSpace(s))
	if len(s) < 3 || len(s) > 64 {
		return ""
	}
	for _, r := range s {
		if !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_') {
			return ""
		}
	}
	return s
}

// NormalizeTelegramID strips Telegram export/DOM prefixes like "user12345" or "channel12345"
// into a clean canonical peer ID string while preserving negative sign for groups/channels.
func NormalizeTelegramID(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.TrimPrefix(s, "#")
	s = strings.TrimPrefix(s, "peer:")
	s = strings.TrimPrefix(s, "tg:")
	if strings.HasPrefix(s, "user") {
		rest := strings.TrimPrefix(s, "user")
		if isDigits(rest) {
			return rest
		}
	}
	if strings.HasPrefix(s, "channel") {
		rest := strings.TrimPrefix(s, "channel")
		if isDigits(rest) {
			return "-100" + rest
		}
	}
	if strings.HasPrefix(s, "chat") {
		rest := strings.TrimPrefix(s, "chat")
		if isDigits(rest) {
			return "-" + rest
		}
	}
	if strings.HasPrefix(s, "-") && isDigits(s[1:]) {
		return s
	}
	if isDigits(s) {
		return s
	}
	return ""
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// CanonicalChatKey normalizes Telegram chat identifiers across Web K (#-100..., #12345),
// Web A (#@username, #-100...), and Telegram Desktop JSON exports into one canonical key.
func CanonicalChatKey(rawKey, rawUsername, rawTitle string) string {
	if id := NormalizeTelegramID(rawKey); id != "" {
		return "tg:" + id
	}
	if u := NormalizeUsername(rawUsername); u != "" {
		return "tg:@" + u
	}
	if u := NormalizeUsername(strings.TrimPrefix(strings.TrimSpace(rawKey), "#")); u != "" {
		return "tg:@" + u
	}
	if k := strings.TrimSpace(rawKey); k != "" {
		return "tg:" + strings.ToLower(k)
	}
	if slug := Slugify(rawTitle); slug != "" {
		return "title:" + slug
	}
	return ""
}

// NormalizeChatType normalizes Telegram chat types to dm, group, channel, or saved.
func NormalizeChatType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "dm", "direct", "personal_chat", "private", "user", "bot_chat":
		return "dm"
	case "group", "basic_group", "private_group", "public_group", "private_supergroup", "public_supergroup", "supergroup":
		return "group"
	case "channel", "private_channel", "public_channel":
		return "channel"
	case "saved", "saved_messages":
		return "saved"
	default:
		return ""
	}
}

func MinTimestamp(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	if a <= b {
		return a
	}
	return b
}

func MaxTimestamp(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	if a >= b {
		return a
	}
	return b
}

func NowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}
