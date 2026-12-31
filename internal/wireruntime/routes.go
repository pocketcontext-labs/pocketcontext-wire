package wireruntime

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	assets "github.com/pocketcontext-labs/pocketcontext-wire"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
)

const (
	portableBackupProjectStore  = "wire.portable.project"
	portableBackupLivePathStore = "wire.portable.livepath"
)

var (
	uiDevMu  sync.RWMutex
	uiDevURL string
)

func SetUIDevURL(raw string) {
	uiDevMu.Lock()
	uiDevURL = strings.TrimSpace(raw)
	uiDevMu.Unlock()
}

func getUIDevURL() string {
	uiDevMu.RLock()
	defer uiDevMu.RUnlock()
	return uiDevURL
}

// Register wires all PocketContext Wire routes onto PocketBase.
func Register(app core.App, ctx appserver.RegisterContext) error {
	app.Store().Set(portableBackupProjectStore, ctx.Project)
	if ctx.LivePath != "" {
		app.Store().Set(portableBackupLivePathStore, ctx.LivePath)
	}

	uiFS, err := fs.Sub(assets.Assets, "ui/dist")
	if err != nil {
		uiFS = assets.Assets
	}

	app.OnServe().BindFunc(func(e *core.ServeEvent) error {
		registerAuthenticatedRoutes(e)
		registerIngestRoutes(e)
		registerPortableBackupRoute(e)
		registerExtensionBundleRoute(e)
		registerReaderRoutes(e, uiFS)
		return e.Next()
	})
	return nil
}

func registerAuthenticatedRoutes(e *core.ServeEvent) {
	e.Router.POST("/api/wire/read", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		var req struct {
			Op    string         `json:"op"`
			Input map[string]any `json:"input"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 1<<20)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid JSON request.", err)
		}
		if req.Input == nil {
			req.Input = map[string]any{}
		}
		out, err := DispatchRead(re.App, re.Request, strings.TrimSpace(req.Op), req.Input)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	}).Bind(apis.RequireAuth("users"))

	writeHandler := func(actor string) func(*core.RequestEvent) error {
		return func(re *core.RequestEvent) error {
			re.Response.Header().Set("Cache-Control", "no-store")
			var req struct {
				Op             string         `json:"op"`
				Input          map[string]any `json:"input"`
				IdempotencyKey string         `json:"idempotency_key"`
				ReportedAgent  string         `json:"reported_agent"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 16<<20)).Decode(&req); err != nil {
				return re.BadRequestError("Invalid JSON request.", err)
			}
			if req.Input == nil {
				req.Input = map[string]any{}
			}
			out, err := DispatchWrite(re.App, re.Request, strings.TrimSpace(req.Op), req.Input, actor, req.ReportedAgent, req.IdempotencyKey)
			if err != nil {
				return writeAPIError(re, err)
			}
			return re.JSON(http.StatusOK, out)
		}
	}

	e.Router.POST("/api/wire/write", writeHandler("owner")).Bind(apis.RequireAuth("users"))
	e.Router.POST("/api/wire/agent-write", writeHandler("agent")).Bind(apis.RequireAuth("users"))

	e.Router.POST("/api/wire/import-json", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		var req struct {
			Filename string `json:"filename"`
			JSONText string `json:"json_text"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 32<<20)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid JSON request.", err)
		}
		out, err := ImportTelegramJSON(re.App, req.Filename, []byte(req.JSONText))
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	}).Bind(apis.RequireAuth("users"))
}

func registerIngestRoutes(e *core.ServeEvent) {
	authorizeIngest := func(re *core.RequestEvent) (source string, tokenLabel string, ok bool) {
		readOnly := re.Request.Method == http.MethodGet || re.Request.Method == http.MethodHead
		recordExtVersion := func(label string) {
			extVer := re.Request.Header.Get(ExtensionVersionHeader)
			if readOnly {
				RecordExtensionVersionReadOnly(re.App, extVer, label)
			} else {
				RecordExtensionVersion(re.App, extVer, label)
			}
		}

		if re.Auth != nil && re.Auth.Collection().Name == "users" {
			recordExtVersion("owner-session")
			return "owner", "owner-session", true
		}
		token := strings.TrimSpace(re.Request.Header.Get("X-Wire-Ingest-Token"))
		if token == "" {
			authHeader := strings.TrimSpace(re.Request.Header.Get("Authorization"))
			if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
				token = strings.TrimSpace(authHeader[7:])
			}
		}
		var meta *IngestTokenMeta
		var valid bool
		if readOnly {
			meta, valid = ValidateIngestTokenReadOnly(re.App, token)
		} else {
			meta, valid = ValidateIngestToken(re.App, token)
		}
		if valid && meta != nil {
			recordExtVersion(meta.Label)
			return "extension", meta.Label, true
		}
		return "", "", false
	}

	e.Router.GET("/api/ingest/ping", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		src, label, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		return re.JSON(http.StatusOK, map[string]any{
			"ok":      true,
			"app":     "pocketcontext-wire",
			"version": buildinfo.Version,
			"source":  src,
			"label":   label,
		})
	})

	e.Router.GET("/api/ingest/enrichment-queue", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		q := re.Request.URL.Query()
		kinds := ParseEnrichmentKinds(q.Get("kinds"))
		limit := 25
		if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
			if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
				limit = n
			}
		}
		variant := NormalizeTelegramVariant(q.Get("variant"))
		out, err := BuildEnrichmentQueue(re.App, kinds, limit, variant)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.GET("/api/ingest/sync-backlog", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		q := re.Request.URL.Query()
		limit := 10
		if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
			if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
				limit = n
			}
		}
		waitSec := 0
		if rawWait := strings.TrimSpace(q.Get("wait")); rawWait != "" {
			if n, err := strconv.Atoi(rawWait); err == nil && n > 0 {
				if n > 4 {
					n = 4
				}
				waitSec = n
			}
		}
		out, err := ListPendingSyncBacklog(re.App, limit)
		if err != nil {
			return writeAPIError(re, err)
		}
		if len(out.Items) == 0 && waitSec > 0 {
			WaitForSyncBacklog(re.Request.Context(), time.Duration(waitSec)*time.Second)
			if re.Request.Context().Err() == nil {
				out, err = ListPendingSyncBacklog(re.App, limit)
				if err != nil {
					return writeAPIError(re, err)
				}
			}
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.POST("/api/ingest/sync-ack", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		var req struct {
			ID            string `json:"id"`
			Status        string `json:"status"`
			ResultSummary string `json:"result_summary"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 64<<10)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid sync-ack JSON.", err)
		}
		out, err := AckSyncRequest(re.App, req.ID, req.Status, req.ResultSummary)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, map[string]any{"ok": true, "request": out})
	})

	e.Router.POST("/api/ingest/batch", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		src, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		body, err := io.ReadAll(http.MaxBytesReader(re.Response, re.Request.Body, 5<<20))
		if err != nil {
			return re.BadRequestError("Batch payload exceeds 5 MiB limit or could not be read.", err)
		}
		var req IngestBatchRequest
		if err := json.Unmarshal(body, &req); err != nil {
			return re.BadRequestError("Invalid ingest batch JSON.", err)
		}
		out, err := IngestBatch(re.App, req, src)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})
}

func registerReaderRoutes(e *core.ServeEvent, uiFS fs.FS) {
	e.Router.GET("/up", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		return re.String(http.StatusOK, "ok\n")
	})

	devTarget := getUIDevURL()
	if devTarget != "" {
		if targetURL, err := url.Parse(devTarget); err == nil {
			proxy := httputil.NewSingleHostReverseProxy(targetURL)
			e.Router.GET("/", func(re *core.RequestEvent) error {
				proxy.ServeHTTP(re.Response, re.Request)
				return nil
			})
			e.Router.GET("/assets/{path...}", func(re *core.RequestEvent) error {
				proxy.ServeHTTP(re.Response, re.Request)
				return nil
			})
			return
		}
	}

	e.Router.GET("/", func(re *core.RequestEvent) error {
		data, err := fs.ReadFile(uiFS, "index.html")
		if err != nil {
			return re.String(http.StatusOK, "PocketContext Wire UI is not built yet.")
		}
		re.Response.Header().Set("Content-Type", "text/html; charset=utf-8")
		re.Response.Header().Set("Cache-Control", "no-store")
		re.Response.WriteHeader(http.StatusOK)
		_, err = re.Response.Write(data)
		return err
	})

	fileServer := http.FileServer(http.FS(uiFS))
	e.Router.GET("/assets/{path...}", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		fileServer.ServeHTTP(re.Response, re.Request)
		return nil
	})

	registerReaderIcons(e, uiFS)
}

func writeAPIError(re *core.RequestEvent, err error) error {
	var ae *apiError
	if errors.As(err, &ae) {
		return re.Error(ae.Status, ae.Message, nil)
	}
	if re.App != nil {
		re.App.Logger().Error("wire api internal error", "path", re.Request.URL.Path, "err", err)
	}
	return re.InternalServerError("Request failed.", err)
}
