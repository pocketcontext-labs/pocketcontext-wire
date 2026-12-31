package wireruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	assets "github.com/pocketcontext-labs/pocketcontext-wire"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
)

const (
	ExtensionVersionHeader    = "X-Extension-Version"
	extensionStatusSettingKey = "extension_client_status"
	extensionGithubRepo       = "pocketcontext-labs/pocketcontext-wire"
	extensionAppID            = "pocketcontext-wire"
	extensionDownloadPath     = "/api/wire/extension.zip"
	extensionInstallDir       = "~/.pocketcontext/extensions/" + extensionAppID
	extensionBundleAssetPath  = "extension/bundle/extension.zip"
	extensionMaxVersionLen    = 40
	extensionRecordThrottle   = 1 * time.Hour
)

var (
	strictSemverRe               = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)$`)
	extensionBundleFS fs.FS      = assets.Assets
	extensionNow                 = func() time.Time { return time.Now().UTC() }
)

type extensionClientStatus struct {
	Version    string `json:"version"`
	SeenAt     string `json:"seen_at"`
	TokenLabel string `json:"token_label"`
}

// ReadEmbeddedExtensionZip reads the deterministic extension ZIP embedded in the binary.
// Returns ok=false when the ZIP is absent or empty.
func ReadEmbeddedExtensionZip() (data []byte, sha256Hex string, ok bool) {
	if extensionBundleFS == nil {
		return nil, "", false
	}
	raw, err := fs.ReadFile(extensionBundleFS, extensionBundleAssetPath)
	if err != nil || len(raw) == 0 {
		return nil, "", false
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:]), true
}

func sanitizeExtensionVersion(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch >= 0x20 && ch <= 0x7e {
			b.WriteByte(ch)
		}
	}
	cleaned := strings.TrimSpace(b.String())
	if len(cleaned) > extensionMaxVersionLen {
		cleaned = strings.TrimSpace(cleaned[:extensionMaxVersionLen])
	}
	return cleaned
}

func parseStrictSemver(raw string) (major, minor, patch int, clean string, ok bool) {
	m := strictSemverRe.FindStringSubmatch(strings.TrimSpace(raw))
	if len(m) != 4 {
		return 0, 0, 0, "", false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, 0, 0, "", false
	}
	return maj, min, pat, fmt.Sprintf("%d.%d.%d", maj, min, pat), true
}

func compareStrictSemver(a, b string) (int, bool) {
	aMaj, aMin, aPat, _, aOK := parseStrictSemver(a)
	bMaj, bMin, bPat, _, bOK := parseStrictSemver(b)
	if !aOK || !bOK {
		return 0, false
	}
	if aMaj != bMaj {
		if aMaj < bMaj {
			return -1, true
		}
		return 1, true
	}
	if aMin != bMin {
		if aMin < bMin {
			return -1, true
		}
		return 1, true
	}
	if aPat != bPat {
		if aPat < bPat {
			return -1, true
		}
		return 1, true
	}
	return 0, true
}

func readExtensionClientStatus(app core.App) extensionClientStatus {
	if app == nil {
		return extensionClientStatus{}
	}
	rec, err := app.FindFirstRecordByFilter("wire_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err != nil || rec == nil {
		return extensionClientStatus{}
	}
	var st extensionClientStatus
	if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &st)
	}
	return st
}

// RecordExtensionVersion records the last-seen Chrome extension version in wire_settings.
// Writes are throttled to at most once every hour unless the reported version changes.
func RecordExtensionVersion(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, true)
}

// RecordExtensionVersionReadOnly records the Chrome extension version only when
// no version is stored yet or when the reported version has changed, avoiding
// SQLite writes on steady-state read-only (GET/HEAD) ingest requests.
func RecordExtensionVersionReadOnly(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, false)
}

func recordExtensionVersion(app core.App, version string, tokenLabel string, touchSeenAt bool) {
	if app == nil {
		return
	}
	cleanVersion := sanitizeExtensionVersion(version)
	if cleanVersion == "" {
		return
	}
	cleanLabel := strings.TrimSpace(tokenLabel)
	if len(cleanLabel) > 80 {
		cleanLabel = cleanLabel[:80]
	}

	now := extensionNow().UTC()
	rec, err := app.FindFirstRecordByFilter("wire_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err == nil && rec != nil {
		var prev extensionClientStatus
		if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
			if jsonErr := json.Unmarshal([]byte(raw), &prev); jsonErr == nil {
				if prev.Version == cleanVersion {
					if !touchSeenAt {
						return
					}
					if prev.SeenAt != "" {
						if seenAt, parseErr := time.Parse(time.RFC3339, prev.SeenAt); parseErr == nil {
							if now.Sub(seenAt) < extensionRecordThrottle {
								return
							}
						}
					}
				}
			}
		}
	} else {
		col, colErr := app.FindCollectionByNameOrId("wire_settings")
		if colErr != nil || col == nil {
			return
		}
		rec = core.NewRecord(col)
		rec.Set("key", extensionStatusSettingKey)
	}

	encoded, err := json.Marshal(extensionClientStatus{
		Version:    cleanVersion,
		SeenAt:     now.Format(time.RFC3339),
		TokenLabel: cleanLabel,
	})
	if err != nil {
		return
	}
	rec.Set("value_json", string(encoded))
	_ = app.Save(rec)
}

// ExtensionMetadata returns extension onboarding, download, and version drift metadata
// for workspace.info.
func ExtensionMetadata(app core.App) map[string]any {
	appVersion := strings.TrimSpace(buildinfo.Version)
	if appVersion == "" {
		appVersion = "dev"
	}

	releaseTag := ""
	githubZipURL := ""
	githubSha256URL := ""
	_, _, _, cleanAppVersion, isTagged := parseStrictSemver(appVersion)
	if isTagged {
		releaseTag = "v" + cleanAppVersion
		githubZipURL = fmt.Sprintf(
			"https://github.com/%s/releases/download/%s/%s-extension-%s.zip",
			extensionGithubRepo,
			releaseTag,
			extensionAppID,
			releaseTag,
		)
		githubSha256URL = githubZipURL + ".sha256"
	}

	zipData, zipSha, embeddedOK := ReadEmbeddedExtensionZip()
	status := readExtensionClientStatus(app)

	updateAvailable := false
	if isTagged && status.Version != "" {
		if cmp, ok := compareStrictSemver(status.Version, cleanAppVersion); ok && cmp < 0 {
			updateAvailable = true
		}
	}

	return map[string]any{
		"app_version":         appVersion,
		"download_path":       extensionDownloadPath,
		"embedded_available":  embeddedOK,
		"embedded_sha256":     zipSha,
		"embedded_size_bytes": len(zipData),
		"github_repo":         extensionGithubRepo,
		"github_release_tag":  releaseTag,
		"github_zip_url":      githubZipURL,
		"github_sha256_url":   githubSha256URL,
		"install_dir":         extensionInstallDir,
		"last_seen_version":   status.Version,
		"last_seen_at":        status.SeenAt,
		"last_seen_label":     status.TokenLabel,
		"update_available":    updateAvailable,
	}
}

func registerExtensionBundleRoute(e *core.ServeEvent) {
	e.Router.GET(extensionDownloadPath, func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		data, shaHex, ok := ReadEmbeddedExtensionZip()
		if !ok {
			return re.NotFoundError("Extension bundle is not embedded in this build.", nil)
		}

		suffix := "dev"
		if _, _, _, cleanVer, isTagged := parseStrictSemver(buildinfo.Version); isTagged {
			suffix = "v" + cleanVer
		}
		filename := fmt.Sprintf("%s-extension-%s.zip", extensionAppID, suffix)

		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		re.Response.Header().Set("X-Extension-SHA256", shaHex)
		re.Response.WriteHeader(http.StatusOK)
		_, err := re.Response.Write(data)
		return err
	}).Bind(apis.RequireAuth("users"))
}
