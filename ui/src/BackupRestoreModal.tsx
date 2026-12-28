import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Loader2, Upload, X } from "lucide-react";
import { api, errorMessage, type PortableRestoreResult } from "./api";

interface BackupRestoreModalProps {
  open: boolean;
  onClose: () => void;
  onRestored: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export default function BackupRestoreModal({ open, onClose, onRestored }: BackupRestoreModalProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<PortableRestoreResult | null>(null);
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const busy = downloading || restoring;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  const handleClose = () => {
    if (busy) return;
    setError("");
    setDownloadNotice("");
    onClose();
  };

  const handleDownload = async () => {
    setDownloading(true);
    setError("");
    setDownloadNotice("");
    try {
      await api.downloadPortableBackup();
      setDownloadNotice("Portable backup download started.");
    } catch (ex) {
      setError(errorMessage(ex));
    } finally {
      setDownloading(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedFile || restoring) return;
    setRestoring(true);
    setError("");
    setRestoreResult(null);
    setDownloadNotice("");
    try {
      const res = await api.restorePortableBackup(selectedFile);
      setRestoreResult(res);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      onRestored();
    } catch (ex) {
      setError(errorMessage(ex));
    } finally {
      setRestoring(false);
    }
  };

  const tableSummary = restoreResult
    ? Object.entries(restoreResult.tables || {})
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <div
      className="pc-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Backup & Restore"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="pc-dialog-content space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold m-0">Backup &amp; Restore</h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5">
              Move your Wire archive seamlessly between PocketContext Drop and local standalone installations.
            </p>
          </div>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            onClick={handleClose}
            disabled={busy}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg px-3.5 py-2.5 text-xs bg-[var(--pc-danger-soft)] text-[var(--pc-danger)]"
          >
            {error}
          </div>
        )}

        {/* Section 1: Download Portable Backup */}
        <section className="rounded-xl border border-[var(--pc-border)] p-4 space-y-3 bg-[var(--pc-surface-subtle)]/45">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold m-0">Download Portable Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
              Creates a sanitized <code>drop-backup/v1</code> ZIP archive containing all chats, contacts, messages,
              topics, members, and private notes. Passwords, sign-in sessions, and Chrome ingest tokens are scrubbed.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={busy}
              className="pc-btn pc-btn--primary pc-btn--sm"
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {downloading ? "Preparing backup…" : "Download Portable Backup (.zip)"}
            </button>
            {downloadNotice && (
              <span className="text-xs text-[var(--pc-accent)] inline-flex items-center gap-1">
                <CheckCircle2 size={14} />
                {downloadNotice}
              </span>
            )}
          </div>
        </section>

        {/* Section 2: Restore from Backup */}
        <section className="rounded-xl border border-[var(--pc-border)] p-4 space-y-3.5">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold m-0">Restore from Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
              Upload a PocketContext Wire <code>.zip</code> backup exported from Drop or from the CLI.
            </p>
          </div>

          <div className="rounded-lg px-3.5 py-2.5 text-xs bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] flex items-start gap-2.5 leading-relaxed">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
            <span>
              Restoring replaces your current workspace data (chats, contacts, messages, topics, members, and notes)
              with the archive&apos;s contents. Your current sign-in session and Chrome ingest tokens remain active.
            </span>
          </div>

          <div className="space-y-2">
            <label htmlFor="wire-restore-file" className="block text-xs font-medium text-[var(--pc-text-muted)]">
              Portable backup archive (.zip, max 256 MiB)
            </label>
            <input
              ref={fileInputRef}
              id="wire-restore-file"
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setSelectedFile(f);
                setError("");
                setRestoreResult(null);
              }}
              className="pc-input text-xs file:mr-3 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-medium file:bg-[var(--pc-surface-subtle)] file:text-[var(--pc-text)]"
            />
            {selectedFile && (
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Selected: <strong className="text-[var(--pc-text)]">{selectedFile.name}</strong> (
                {formatBytes(selectedFile.size)})
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleRestore()}
              disabled={!selectedFile || busy}
              className="pc-btn pc-btn--secondary pc-btn--sm"
            >
              {restoring ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              {restoring ? "Restoring backup…" : "Restore Backup"}
            </button>
            <button type="button" onClick={handleClose} disabled={busy} className="pc-btn pc-btn--ghost pc-btn--sm">
              Close
            </button>
          </div>

          {restoreResult && (
            <div
              role="status"
              className="rounded-lg px-3.5 py-3 text-xs bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] space-y-1.5"
            >
              <div className="font-semibold inline-flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                <span>
                  Restored {restoreResult.total_rows.toLocaleString()} records from Wire{" "}
                  {restoreResult.version || restoreResult.format}.
                </span>
              </div>
              {tableSummary.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {tableSummary.map(([tbl, count]) => (
                    <span key={tbl} className="pc-chip pc-chip--neutral">
                      {tbl}: {count.toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
