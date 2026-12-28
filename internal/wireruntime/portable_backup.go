package wireruntime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
)

const (
	maxPortableRestoreBytes int64 = 256 << 20
	multipartHeaderHeadroom int64 = 4 << 20
)

var (
	wireScrubTables    = []string{"ingest_tokens", "sync_requests"}
	wirePreserveTables = []string{"ingest_tokens", "sync_requests", "wire_settings"}
)

func resolvePortablePaths(re *core.RequestEvent) (liveDB, projectDir, storageDir, cacheDir string, err error) {
	p, _ := re.App.Store().Get(portableBackupProjectStore).(*appserver.Project)

	if lp, ok := re.App.Store().Get(portableBackupLivePathStore).(string); ok && lp != "" {
		if _, statErr := os.Stat(lp); statErr == nil {
			liveDB = lp
		}
	}
	if liveDB == "" && p != nil {
		if lp := appserver.NewStore(p).LivePath(); lp != "" {
			if _, statErr := os.Stat(lp); statErr == nil {
				liveDB = lp
			}
		}
		if liveDB == "" && p.DB != "" {
			if _, statErr := os.Stat(p.DB); statErr == nil {
				liveDB = p.DB
			}
		}
	}
	if liveDB == "" && re.App != nil && re.App.DataDir() != "" {
		candidate := filepath.Join(re.App.DataDir(), "data.db")
		if _, statErr := os.Stat(candidate); statErr == nil {
			liveDB = candidate
		}
	}

	if p != nil {
		if p.DB != "" {
			projectDir = filepath.Dir(p.DB)
		}
		storageDir = p.StorageDir()
		cacheDir = p.Cache
	}
	if projectDir == "" && re.App != nil {
		projectDir = re.App.DataDir()
	}
	if storageDir == "" && projectDir != "" {
		storageDir = filepath.Join(projectDir, "storage")
	}
	if cacheDir == "" && re.App != nil {
		cacheDir = re.App.DataDir()
	}
	if liveDB == "" || cacheDir == "" {
		return "", "", "", "", errors.New("project database unavailable")
	}
	if mkErr := os.MkdirAll(cacheDir, 0700); mkErr != nil {
		return "", "", "", "", mkErr
	}
	return liveDB, projectDir, storageDir, cacheDir, nil
}

func registerPortableBackupRoute(e *core.ServeEvent) {
	e.Router.GET("/api/wire/portable-backup", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		liveDB, projectDir, _, cacheDir, err := resolvePortablePaths(re)
		if err != nil {
			return re.InternalServerError("Project unavailable.", err)
		}
		tmpDir, err := os.MkdirTemp(cacheDir, ".portable-backup-")
		if err != nil {
			return re.InternalServerError("Could not allocate backup scratch.", err)
		}
		defer os.RemoveAll(tmpDir)
		outPath := filepath.Join(tmpDir, "backup.zip")
		if err := CreatePortableBackup(re.Request.Context(), outPath, liveDB, projectDir, tmpDir, nil, portablebackup.DefaultMaxBytes); err != nil {
			return re.InternalServerError("Could not create portable backup.", err)
		}
		f, err := os.Open(outPath)
		if err != nil {
			return re.InternalServerError("Could not read backup.", err)
		}
		defer f.Close()
		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="pocketcontext-wire-%s.zip"`, time.Now().UTC().Format("20060102-150405")))
		re.Response.WriteHeader(http.StatusOK)
		_, err = io.Copy(re.Response, f)
		return err
	}).Bind(apis.RequireAuth("users"))

	e.Router.POST("/api/wire/portable-restore", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		liveDB, _, storageDir, cacheDir, err := resolvePortablePaths(re)
		if err != nil {
			return re.InternalServerError("Project unavailable.", err)
		}
		tmpDir, err := os.MkdirTemp(cacheDir, ".portable-restore-")
		if err != nil {
			return re.InternalServerError("Could not allocate restore scratch.", err)
		}
		defer os.RemoveAll(tmpDir)

		tmpZip := filepath.Join(tmpDir, "upload.zip")
		if err := streamRestoreArchiveToFile(re, tmpZip, maxPortableRestoreBytes); err != nil {
			if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
				return re.Error(http.StatusRequestEntityTooLarge, "Backup archive exceeds the 256 MiB limit.", err)
			}
			return re.BadRequestError(err.Error(), err)
		}

		res, err := mirror.RestorePortableBackupInPlace(re.Request.Context(), mirror.RestoreInPlaceOptions{
			ExpectedApp:      "wire",
			ArchivePath:      tmpZip,
			TargetDBPath:     liveDB,
			TargetStorageDir: storageDir,
			TempDir:          tmpDir,
			MaxBytes:         maxPortableRestoreBytes,
			PreserveTables:   wirePreserveTables,
		})
		if err != nil {
			if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
				return re.Error(http.StatusRequestEntityTooLarge, "Backup archive exceeds the 256 MiB limit.", err)
			}
			if errors.Is(err, portablebackup.ErrInvalidArchive) {
				return re.BadRequestError(err.Error(), err)
			}
			return re.InternalServerError("Could not restore portable backup.", err)
		}

		// Touch wire_settings through PocketBase ORM so standalone write-back
		// marks the working copy dirty and persists the restored data to wire.db.
		recordLastPortableRestore(re.App, res)

		return re.JSON(http.StatusOK, map[string]any{
			"ok":         true,
			"app":        res.App,
			"version":    res.Version,
			"format":     res.Format,
			"created_at": res.CreatedAt,
			"total_rows": res.TotalRows,
			"tables":     res.Tables,
		})
	}).Bind(apis.RequireAuth("users"))
}

func streamRestoreArchiveToFile(re *core.RequestEvent, dstPath string, maxBytes int64) error {
	mediaType, _, _ := mime.ParseMediaType(re.Request.Header.Get("Content-Type"))

	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("create restore archive file: %w", err)
	}
	defer func() {
		_ = dst.Close()
	}()

	var src io.Reader
	if mediaType == "multipart/form-data" {
		re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, maxBytes+multipartHeaderHeadroom)
		mr, err := re.Request.MultipartReader()
		if err != nil {
			return fmt.Errorf("invalid multipart upload: %w", err)
		}
		var filePart io.ReadCloser
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					return portablebackup.ErrArchiveTooLarge
				}
				return fmt.Errorf("read multipart upload: %w", err)
			}
			if part.FormName() == "file" {
				filePart = part
				break
			}
			_ = part.Close()
		}
		if filePart == nil {
			return errors.New(`missing backup archive in multipart form field "file"`)
		}
		defer filePart.Close()
		src = filePart
	} else {
		re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, maxBytes+1)
		src = re.Request.Body
	}

	n, copyErr := io.Copy(dst, io.LimitReader(src, maxBytes+1))
	closeErr := dst.Close()
	if copyErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(copyErr, &maxErr) {
			return portablebackup.ErrArchiveTooLarge
		}
		return fmt.Errorf("read backup archive: %w", copyErr)
	}
	if closeErr != nil {
		return fmt.Errorf("save backup archive: %w", closeErr)
	}
	if n > maxBytes {
		return portablebackup.ErrArchiveTooLarge
	}
	if n == 0 {
		return errors.New("uploaded backup archive is empty")
	}
	return nil
}

func recordLastPortableRestore(app core.App, res *mirror.RestoreInPlaceResult) {
	if app == nil || res == nil {
		return
	}
	col, err := app.FindCollectionByNameOrId("wire_settings")
	if err != nil || col == nil {
		return
	}
	payload, err := json.Marshal(map[string]any{
		"restored_at": time.Now().UTC().Format(time.RFC3339),
		"version":     res.Version,
		"format":      res.Format,
		"total_rows":  res.TotalRows,
	})
	if err != nil {
		return
	}
	rec, err := app.FindFirstRecordByFilter("wire_settings", "key = {:key}", map[string]any{"key": "last_portable_restore"})
	if err != nil || rec == nil {
		rec = core.NewRecord(col)
		rec.Set("key", "last_portable_restore")
	}
	rec.Set("value_json", string(payload))
	_ = app.Save(rec)
}

// CreatePortableBackup creates a sanitized drop-backup/v1 ZIP archive.
// Both PocketBase auth secrets and write-only/transient tables are scrubbed.
func CreatePortableBackup(ctx context.Context, outPath, liveDB, projectDir, tempDir string, extra []portablebackup.ExtraFile, maxBytes int64) error {
	return portablebackup.Create(ctx, outPath, portablebackup.CreateOptions{
		App:                "wire",
		Version:            buildinfo.Version,
		LiveDB:             liveDB,
		LocalDir:           projectDir,
		StoreLocalPrefixes: []string{"storage"},
		ExtraLocal:         extra,
		MaxBytes:           maxBytes,
		TempDir:            tempDir,
		SanitizeDB: func(ctx context.Context, dbPath string) error {
			if err := portablebackup.ScrubPocketBaseAuthSnapshot(ctx, dbPath); err != nil {
				return err
			}
			return mirror.ScrubTables(ctx, dbPath, wireScrubTables...)
		},
	})
}

func ReconcileRestoredOwner(ctx context.Context, dbPath, ownerEmail string, localMode, _ bool) error {
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	if ownerEmail != "" {
		if _, err := db.ExecContext(ctx, "UPDATE users SET email = ? WHERE id = (SELECT id FROM users ORDER BY created LIMIT 1)", ownerEmail); err != nil {
			return err
		}
	}
	_ = localMode
	return nil
}
