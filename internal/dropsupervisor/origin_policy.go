package dropsupervisor

import (
	"net/http"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

var wireExtensionOriginPolicy = mirror.ExtensionOriginPolicy{
	TokenHeader: "X-Wire-Ingest-Token",
	Routes: []mirror.RouteRule{
		{Method: http.MethodPost, Path: "/api/ingest/batch"},
		{Method: http.MethodPost, Path: "/api/ingest/sync-ack"},
		{Method: http.MethodGet, Path: "/api/ingest/ping"},
		{Method: http.MethodHead, Path: "/api/ingest/ping"},
		{Method: http.MethodGet, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodHead, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodGet, Path: "/api/ingest/sync-backlog"},
		{Method: http.MethodHead, Path: "/api/ingest/sync-backlog"},
	},
}

// rewriteExtensionIngestOrigin allows Chrome extension background fetches
// (Origin: chrome-extension://...) to reach Wire's write-only ingest endpoints
// without triggering pocketcontext-core's browser-website Origin guard.
//
// Strictly scoped:
//   - only Wire's allowlisted /api/ingest/* routes
//   - only when X-Wire-Ingest-Token is present
//   - only when Origin starts with "chrome-extension://"
//   - strips Origin, Cookie, and Authorization so only the revocable write-only
//     ingest token can authenticate the forwarded request.
func rewriteExtensionIngestOrigin(in *http.Request, out *http.Request) {
	wireExtensionOriginPolicy.Rewrite(in, out)
}
