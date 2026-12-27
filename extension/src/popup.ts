const serverUrlEl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestTokenEl = document.getElementById("ingestToken") as HTMLInputElement;
const enabledToggleEl = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabelEl = document.getElementById("enabledLabel") as HTMLElement;
const queueCountEl = document.getElementById("queueCount") as HTMLElement;
const capturedCountEl = document.getElementById("capturedCount") as HTMLElement;
const upsertedCountEl = document.getElementById("upsertedCount") as HTMLElement;
const statusBoxEl = document.getElementById("statusBox") as HTMLElement;
const lastSyncEl = document.getElementById("lastSync") as HTMLElement;
const diagSummaryEl = document.getElementById("diagSummary") as HTMLElement;

let latestDiag: Record<string, unknown> | null = null;

function setStatus(kind: "ok" | "err" | "info", msg: string) {
  statusBoxEl.className = `status ${kind}`;
  statusBoxEl.textContent = msg;
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    return new URL(withProto).origin;
  } catch {
    return s.replace(/\/+$/, "");
  }
}

async function refreshState() {
  const res = await chrome.runtime.sendMessage({ type: "WIRE_GET_STATE" });
  if (!res) return;
  const { settings, queueLength, stats } = res;
  if (!serverUrlEl.value && settings.wireServerUrl) serverUrlEl.value = settings.wireServerUrl;
  if (!ingestTokenEl.value && settings.wireIngestToken) ingestTokenEl.value = settings.wireIngestToken;
  enabledToggleEl.checked = settings.wireEnabled !== false;
  enabledLabelEl.textContent = enabledToggleEl.checked ? "Active" : "Paused";
  queueCountEl.textContent = String(queueLength || 0);
  capturedCountEl.textContent = String(stats.totalCaptured || 0);
  upsertedCountEl.textContent = String(stats.totalUpserted || 0);
  lastSyncEl.textContent = stats.lastSyncAt
    ? `Last sync: ${new Date(stats.lastSyncAt).toLocaleTimeString()}`
    : "Last sync: —";
  if (stats.lastError) setStatus("err", stats.lastError);
  else if (stats.lastStatus) setStatus("info", stats.lastStatus);

  // Query active Telegram Web tab for passive diagnostics.
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab?.id && tab.url?.includes("web.telegram.org")) {
      const diag = await chrome.tabs.sendMessage(tab.id, { type: "WIRE_GET_DIAG" });
      if (diag) {
        latestDiag = diag;
        diagSummaryEl.textContent = `${diag.variant}: ${diag.scans} scans · ${diag.chatsObserved} chats · ${diag.messagesObserved} msgs`;
      }
    } else {
      diagSummaryEl.textContent = "Open web.telegram.org to capture passively";
    }
  } catch {
    diagSummaryEl.textContent = "Reload web.telegram.org tab after install";
  }
}

document.getElementById("saveBtn")?.addEventListener("click", async () => {
  const url = normalizeUrl(serverUrlEl.value);
  const token = ingestTokenEl.value.trim();
  serverUrlEl.value = url;
  await chrome.storage.local.set({ wireServerUrl: url, wireIngestToken: token });
  setStatus("ok", "Settings saved.");
  void refreshState();
});

enabledToggleEl.addEventListener("change", async () => {
  const enabled = enabledToggleEl.checked;
  enabledLabelEl.textContent = enabled ? "Active" : "Paused";
  await chrome.storage.local.set({ wireEnabled: enabled });
});

document.getElementById("syncBtn")?.addEventListener("click", async () => {
  setStatus("info", "Syncing…");
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.id && tabs[0].url?.includes("web.telegram.org")) {
      await chrome.tabs.sendMessage(tabs[0].id, { type: "WIRE_FORCE_SCAN" });
    }
  } catch {
    // ignore if not on Telegram tab
  }
  const res = await chrome.runtime.sendMessage({ type: "WIRE_FLUSH_NOW" });
  if (res?.ok) setStatus("ok", `Synced ${res.upserted ?? 0} item(s).`);
  else setStatus("err", res?.error || "Sync failed.");
  void refreshState();
});

document.getElementById("testBtn")?.addEventListener("click", async () => {
  setStatus("info", "Testing connection…");
  const url = normalizeUrl(serverUrlEl.value);
  const token = ingestTokenEl.value.trim();
  await chrome.storage.local.set({ wireServerUrl: url, wireIngestToken: token });
  const res = await chrome.runtime.sendMessage({ type: "WIRE_TEST_CONNECTION" });
  if (res?.ok) setStatus("ok", `Connected (${res.label || "ok"}).`);
  else setStatus("err", res?.error || "Connection failed.");
});

document.getElementById("copyDiagBtn")?.addEventListener("click", async () => {
  const state = await chrome.runtime.sendMessage({ type: "WIRE_GET_STATE" });
  const payload = {
    app: "pocketcontext-wire",
    queueLength: state?.queueLength ?? 0,
    stats: state?.stats ?? {},
    tabDiag: latestDiag,
  };
  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
  setStatus("ok", "Copied passive debug JSON (no message text).");
});

void refreshState();
