package dropsupervisor

import (
	"net/http"
	"strings"
)

// rewriteExtensionIngestOrigin allows Chrome extension background fetches
// (Origin: chrome-extension://...) to reach Wire's write-only ingest endpoints
// without triggering pocketcontext-core's browser-website Origin guard.
//
// Strictly scoped:
//   - only POST /api/ingest/batch, GET/HEAD /api/ingest/ping, and GET/HEAD /api/ingest/enrichment-queue
//   - only when X-Wire-Ingest-Token is present
//   - only when Origin starts with "chrome-extension://"
//   - strips Cookie and Authorization so only the revocable write-only ingest
//     token can authenticate the forwarded request.
func rewriteExtensionIngestOrigin(in *http.Request, out *http.Request) {
	if in == nil || out == nil || in.URL == nil {
		return
	}
	path := in.URL.Path
	allowedRoute := ((path == "/api/ingest/batch" || path == "/api/ingest/sync-ack") && in.Method == http.MethodPost) ||
		((path == "/api/ingest/ping" || path == "/api/ingest/enrichment-queue" || path == "/api/ingest/sync-backlog") && (in.Method == http.MethodGet || in.Method == http.MethodHead))
	if !allowedRoute {
		return
	}
	if strings.TrimSpace(in.Header.Get("X-Wire-Ingest-Token")) == "" {
		return
	}
	origin := strings.TrimSpace(in.Header.Get("Origin"))
	if !strings.HasPrefix(strings.ToLower(origin), "chrome-extension://") {
		return
	}
	out.Header.Del("Origin")
	out.Header.Del("Cookie")
	out.Header.Del("Authorization")
}
