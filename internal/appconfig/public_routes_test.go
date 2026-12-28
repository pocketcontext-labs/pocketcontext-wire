package appconfig

import (
	"net/http"
	"testing"
)

func TestPublicRouteAllowlistAndSecretIsolation(t *testing.T) {
	cfg, err := LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig failed: %v", err)
	}

	// Internal security collections must NEVER be exposed in server.json.
	for _, secret := range []string{"users", "ingest_tokens", "wire_settings", "sync_requests"} {
		if cfg.Listed(secret) {
			t.Fatalf("secret/internal collection %q must NOT be listed in server.json", secret)
		}
	}

	allowed := [][2]string{
		{http.MethodGet, "/"},
		{http.MethodGet, "/api/drop/sign-in"},
		{http.MethodPost, "/api/drop/sign-in"},
		{http.MethodGet, "/api/context/schema"},
		{http.MethodPost, "/api/context/query"},
		{http.MethodPost, "/api/context/search"},
		{http.MethodPost, "/api/wire/read"},
		{http.MethodPost, "/api/wire/write"},
		{http.MethodPost, "/api/wire/agent-write"},
		{http.MethodPost, "/api/wire/import-json"},
		{http.MethodGet, "/api/wire/portable-backup"},
		{http.MethodGet, "/api/wire/extension.zip"},
		{http.MethodHead, "/api/wire/extension.zip"},
		{http.MethodPost, "/api/wire/portable-restore"},
		{http.MethodGet, "/api/ingest/ping"},
		{http.MethodGet, "/api/ingest/enrichment-queue"},
		{http.MethodGet, "/api/ingest/sync-backlog"},
		{http.MethodPost, "/api/ingest/batch"},
		{http.MethodPost, "/api/ingest/sync-ack"},
		{http.MethodGet, "/favicon.ico"},
		{http.MethodGet, "/apple-touch-icon.png"},
		{http.MethodGet, "/icon-192.png"},
		{http.MethodGet, "/icon-512.png"},
		{http.MethodGet, "/icon-maskable-512.png"},
		{http.MethodGet, "/manifest.webmanifest"},
	}
	for _, tc := range allowed {
		if !cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be allowed", tc[0], tc[1])
		}
	}

	blocked := [][2]string{
		{http.MethodGet, "/api/collections/chats/records"},
		{http.MethodGet, "/api/collections/ingest_tokens/records"},
		{http.MethodPost, "/api/collections/ingest_tokens/records"},
		{http.MethodDelete, "/api/collections/messages/records/123"},
		{http.MethodGet, "/_/"},
		{http.MethodPost, "/api/bundle/token"},
		{http.MethodPost, "/api/bundle/flush"},
		{http.MethodPost, "/api/ingest/enrichment-queue"},
		{http.MethodDelete, "/api/ingest/enrichment-queue"},
		{http.MethodPost, "/api/ingest/sync-backlog"},
		{http.MethodGet, "/api/ingest/sync-ack"},
		{http.MethodGet, "/api/wire/portable-restore"},
		{http.MethodDelete, "/api/wire/portable-restore"},
		{http.MethodPost, "/api/wire/extension.zip"},
	}
	for _, tc := range blocked {
		if cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be blocked", tc[0], tc[1])
		}
	}
}
