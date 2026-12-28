import { useMemo, useState } from "react";
import { AlertTriangle, Check, Copy, Download, Loader2, Sparkles, Terminal } from "lucide-react";
import { api, errorMessage } from "./api";
import Help from "./Help";
import { buildExtensionSetupPlan, normalizeSemver, type ExtensionSetupInfo } from "./kit";

interface ExtensionSetupCardProps {
  info?: ExtensionSetupInfo;
  origin: string;
}

export default function ExtensionSetupCard({ info, origin }: ExtensionSetupCardProps) {
  const plan = useMemo(
    () =>
      buildExtensionSetupPlan(info, {
        appId: "pocketcontext-wire",
        displayName: "PocketContext Wire",
        sourceName: "Telegram Web",
        tokenPrefix: "wire_ing_",
        serverOrigin: origin,
      }),
    [info, origin],
  );

  const [promptCopied, setPromptCopied] = useState(false);
  const [cmdCopied, setCmdCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState("");

  const copyPrompt = () => {
    void navigator.clipboard.writeText(plan.agentPrompt).then(() => {
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 2000);
    });
  };

  const copyTerminalCmd = () => {
    if (!plan.terminalCommand) return;
    void navigator.clipboard.writeText(plan.terminalCommand).then(() => {
      setCmdCopied(true);
      setTimeout(() => setCmdCopied(false), 2000);
    });
  };

  const handleEmbeddedDownload = async () => {
    setDownloading(true);
    setDownloadErr("");
    try {
      await api.downloadExtensionZip(plan.zipFilename);
    } catch (ex) {
      setDownloadErr(errorMessage(ex));
    } finally {
      setDownloading(false);
    }
  };

  const lastSeenLabel = plan.lastSeenVersion ? `v${normalizeSemver(plan.lastSeenVersion)}` : "";

  return (
    <section className="pc-card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
            <span>Chrome Extension Setup</span>
            <Help topic="autopilot" />
          </h2>
          <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
            Install the Chrome MV3 extension into a fixed local folder (<code>{plan.installDir}</code>) so upgrades
            preserve your Extension ID, Server URL, and Ingest Token.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="pc-chip pc-chip--neutral font-mono">{plan.versionLabel}</span>
          {plan.hasUpdate ? (
            <span className="pc-chip pc-chip--warn">Update available</span>
          ) : lastSeenLabel ? (
            <span className="pc-chip pc-chip--accent font-mono">Chrome {lastSeenLabel}</span>
          ) : null}
        </div>
      </div>

      {plan.hasUpdate && (
        <div
          role="status"
          className="rounded-lg border border-[var(--pc-warn)]/35 bg-[var(--pc-warn-soft)] px-4 py-3 text-xs text-[var(--pc-warn)] flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5 leading-relaxed">
            <div className="font-semibold">
              Extension update available ({lastSeenLabel} → {plan.versionLabel})
            </div>
            <div>
              Your connected Chrome extension is behind this server. Re-extract into <code>{plan.installDir}</code>{" "}
              using the prompt or download below, then click <strong>Reload (↻)</strong> on{" "}
              <strong>PocketContext Wire</strong> in <code>chrome://extensions</code>. Your Server URL and Ingest Token
              stay saved.
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" className="pc-btn pc-btn--primary" onClick={copyPrompt}>
          {promptCopied ? <Check size={15} /> : <Sparkles size={15} />}
          {promptCopied ? "Copied Agent Prompt" : "Copy Agent Prompt"}
        </button>

        {plan.githubZipUrl ? (
          <a
            href={plan.githubZipUrl}
            target="_blank"
            rel="noopener noreferrer"
            download={plan.zipFilename}
            className="pc-btn pc-btn--secondary"
          >
            <Download size={15} />
            Download .zip
          </a>
        ) : plan.embeddedAvailable ? (
          <button
            type="button"
            className="pc-btn pc-btn--secondary"
            disabled={downloading}
            onClick={() => void handleEmbeddedDownload()}
          >
            {downloading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
            {downloading ? "Downloading…" : "Download .zip"}
          </button>
        ) : null}

        {plan.githubZipUrl && plan.embeddedAvailable && (
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleEmbeddedDownload()}
            className="bg-transparent border-0 p-0 text-xs text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] underline underline-offset-2 cursor-pointer disabled:opacity-50"
          >
            {downloading ? "downloading from server…" : "or download from this server"}
          </button>
        )}
      </div>

      {downloadErr && (
        <p className="text-xs text-[var(--pc-danger)] m-0" role="alert">
          {downloadErr}
        </p>
      )}

      {plan.terminalCommand && (
        <details className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60">
          <summary className="px-3.5 py-2.5 text-xs font-medium text-[var(--pc-text)] cursor-pointer select-none flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
            <span>Terminal one-liner</span>
          </summary>
          <div className="px-3.5 pb-3.5 pt-1 space-y-2 border-t border-[var(--pc-border)]">
            <div className="flex items-start gap-2">
              <pre className="flex-1 min-w-0 m-0 p-2.5 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
                <code>{plan.terminalCommand}</code>
              </pre>
              <button type="button" className="pc-btn pc-btn--secondary pc-btn--sm" onClick={copyTerminalCmd}>
                {cmdCopied ? <Check size={13} /> : <Copy size={13} />}
                {cmdCopied ? "Copied" : "Copy"}
              </button>
            </div>
            {plan.expectedSha256 && (
              <div className="text-[11px] text-[var(--pc-text-muted)] font-mono break-all">
                SHA-256: {plan.expectedSha256}
              </div>
            )}
          </div>
        </details>
      )}

      <ol className="text-sm text-[var(--pc-text-muted)] space-y-2 pl-5 m-0 leading-relaxed">
        <li>
          Paste the <strong>Agent Prompt</strong> into your AI assistant (or extract <code>{plan.zipFilename}</code>{" "}
          into <code>{plan.installDir}</code>).
        </li>
        <li>
          Open <code>chrome://extensions</code>, enable <strong>Developer mode</strong>, and click{" "}
          {plan.hasUpdate ? (
            <>
              <strong>Reload (↻)</strong> on <strong>PocketContext Wire</strong> (or <strong>Load unpacked</strong> →{" "}
              <code>{plan.installDir}</code>).
            </>
          ) : (
            <>
              <strong>Load unpacked</strong> selecting <code>{plan.installDir}</code>.
            </>
          )}
        </li>
        <li>
          Click the <strong>PocketContext Wire</strong> icon, paste Server URL (<code>{origin}</code>) and an active{" "}
          <code>wire_ing_…</code> token, click <strong>Test connection</strong>, then use{" "}
          <code>https://web.telegram.org</code> normally (or optional read-only <strong>Autopilot</strong>).
        </li>
      </ol>
    </section>
  );
}
