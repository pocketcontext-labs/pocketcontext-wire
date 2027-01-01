import type { AutopilotConfig, AutopilotState, EnrichmentKind } from "./autopilot";
import type { WireSettings, WireStats } from "./background";
import { derivePopupControls, normalizeBackendUrl, openBackendTab, safeRuntimeMessage } from "./kit";

const enabledToggle = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabel = document.getElementById("enabledLabel") as HTMLSpanElement;
const openWireBtn = document.getElementById("openWireBtn") as HTMLButtonElement;
const queueCount = document.getElementById("queueCount") as HTMLSpanElement;
const capturedCount = document.getElementById("capturedCount") as HTMLSpanElement;
const upsertedCount = document.getElementById("upsertedCount") as HTMLSpanElement;
const statusBox = document.getElementById("statusBox") as HTMLDivElement;
const diagSummary = document.getElementById("diagSummary") as HTMLSpanElement;
const copyDiagBtn = document.getElementById("copyDiagBtn") as HTMLButtonElement;
const serverUrl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestToken = document.getElementById("ingestToken") as HTMLInputElement;
const lastSync = document.getElementById("lastSync") as HTMLSpanElement;
const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement;
const syncBtn = document.getElementById("syncBtn") as HTMLButtonElement;
const testBtn = document.getElementById("testBtn") as HTMLButtonElement;
const settingsToggleBtn = document.getElementById("settingsToggleBtn") as HTMLButtonElement;
const settingsBackBtn = document.getElementById("settingsBackBtn") as HTMLButtonElement;
const settingsTestBtn = document.getElementById("settingsTestBtn") as HTMLButtonElement;
const mainView = document.getElementById("mainView") as HTMLDivElement;
const settingsView = document.getElementById("settingsView") as HTMLDivElement;

// Autopilot UI controls (pure ON/OFF)
const apBadge = document.getElementById("apBadge") as HTMLSpanElement;
const apQuota = document.getElementById("apQuota") as HTMLSpanElement;
const apMessage = document.getElementById("apMessage") as HTMLDivElement;
const apStartBtn = document.getElementById("apStartBtn") as HTMLButtonElement;
const apStopBtn = document.getElementById("apStopBtn") as HTMLButtonElement;
const apRefreshBtn = document.getElementById("apRefreshBtn") as HTMLButtonElement;
const apSkipUnreadToggle = document.getElementById("apSkipUnreadToggle") as HTMLInputElement;
const apSkipUnchangedToggle = document.getElementById("apSkipUnchangedToggle") as HTMLInputElement;

const kindInputs: Record<EnrichmentKind, HTMLInputElement> = {
  dms: document.getElementById("apKindDms") as HTMLInputElement,
  groups: document.getElementById("apKindGroups") as HTMLInputElement,
  channels: document.getElementById("apKindChannels") as HTMLInputElement,
  contacts: document.getElementById("apKindContacts") as HTMLInputElement,
};

const kindCounts: Record<EnrichmentKind, HTMLSpanElement> = {
  dms: document.getElementById("apCountDms") as HTMLSpanElement,
  groups: document.getElementById("apCountGroups") as HTMLSpanElement,
  channels: document.getElementById("apCountChannels") as HTMLSpanElement,
  contacts: document.getElementById("apCountContacts") as HTMLSpanElement,
};

let latestDiag: Record<string, unknown> | null = null;
let latestApConfig: AutopilotConfig | null = null;
let latestServerUrl = "";
let latestTrackedCount = 0;
let syncingNow = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let settingsOpen = false;
let settingsAutoChecked = false;

function setSettingsOpen(open: boolean) {
  settingsOpen = open;
  mainView.hidden = open;
  settingsView.hidden = !open;
  settingsToggleBtn.classList.toggle("active", open);
  settingsToggleBtn.textContent = open ? "Back" : "Settings";
}

function setStatus(kind: "ok" | "err" | "info", msg: string) {
  statusBox.className = `status ${kind}`;
  statusBox.textContent = msg;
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

function renderAutopilot(cfg?: AutopilotConfig, state?: AutopilotState, configured?: boolean) {
  if (!cfg || !state) return;
  latestApConfig = cfg;

  const statusLabels: Record<AutopilotState["status"], string> = {
    idle: "Idle",
    running: "Running",
    blocked: "Blocked",
  };
  apBadge.textContent = statusLabels[state.status] || "Idle";
  apBadge.className = `ap-badge ${state.status}`;
  const skipped = Number(state.skippedUnchangedInRun || 0);
  apQuota.textContent =
    skipped > 0
      ? `${state.visitedToday} visited · ${skipped} skipped`
      : latestTrackedCount > 0
        ? `${state.visitedToday} visited · ${latestTrackedCount} tracked`
        : `${state.visitedToday} visited`;

  const isRunning = state.status === "running";
  for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
    kindInputs[kind].checked = Boolean(cfg.kinds[kind]);
    kindInputs[kind].disabled = isRunning;
    kindCounts[kind].textContent = String(state.serverCounts?.[kind] ?? 0);
  }
  apSkipUnreadToggle.checked = Boolean(cfg.skipUnread);
  apSkipUnchangedToggle.checked = Boolean(cfg.skipUnchanged);

  apMessage.textContent = state.blockedReason || state.lastMessage || "Idle.";
  apMessage.className = state.status === "blocked" ? "ap-msg err" : "ap-msg";

  apStartBtn.hidden = isRunning;
  apStartBtn.disabled = !configured;
  apStopBtn.hidden = !isRunning;
  apRefreshBtn.disabled = !configured || isRunning;

  if (isRunning && pollTimer === null) {
    pollTimer = setInterval(() => {
      void refresh();
    }, 2000);
  } else if (!isRunning && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function refreshTabDiag() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    let tab = tabs[0];
    if (!tab?.id || !tab.url?.includes("web.telegram.org")) {
      const tgTabs = await chrome.tabs.query({ url: "https://web.telegram.org/*" });
      tab = tgTabs[0];
    }
    if (tab?.id && tab.url?.includes("web.telegram.org")) {
      const diag = await chrome.tabs.sendMessage(tab.id, { type: "WIRE_GET_DIAG" });
      if (diag) {
        latestDiag = diag;
        const shortVar = String(diag.variant || "web").replace("telegram_", "");
        diagSummary.textContent = `${shortVar}: scans=${diag.scans} chats=${diag.chatsObserved} msgs=${diag.messagesObserved}`;
        return;
      }
    }
    diagSummary.textContent = "Observer: open web.telegram.org…";
  } catch {
    diagSummary.textContent = "Observer: reload web.telegram.org tab";
  }
}

function updateSyncButton(
  configured: boolean,
  queuedItems: number,
  active: boolean,
  autopilotRunning = false,
  skipUnchanged = true,
  lastError = "",
) {
  const controls = derivePopupControls({
    active,
    autopilotRunning,
    skipUnchanged,
    queuedCount: queuedItems,
    syncingNow,
    lastError,
  });
  apStartBtn.textContent = controls.primaryAutopilotLabel;
  syncBtn.disabled = !configured || !active || controls.syncButtonDisabled;
  syncBtn.textContent =
    controls.syncButtonLabel === "Sync now" ? `Sync now (${queuedItems})` : controls.syncButtonLabel;
}

function renderState(res: {
  settings: WireSettings;
  stats: WireStats;
  queueLength: number;
  autopilotConfig?: AutopilotConfig;
  autopilotState?: AutopilotState;
  trackedCount?: number;
}) {
  latestServerUrl = res.settings.wireServerUrl || "";
  latestTrackedCount = typeof res.trackedCount === "number" ? res.trackedCount : 0;
  enabledToggle.checked = res.settings.wireEnabled !== false;
  enabledLabel.textContent = enabledToggle.checked ? "Active" : "Paused";
  const normalizedBackendUrl = normalizeBackendUrl(latestServerUrl);
  openWireBtn.disabled = !normalizedBackendUrl;
  openWireBtn.title = normalizedBackendUrl
    ? `Open ${normalizedBackendUrl}`
    : "Configure Wire Server URL in Settings first";
  if (document.activeElement !== serverUrl) {
    serverUrl.value = res.settings.wireServerUrl || "";
  }
  if (document.activeElement !== ingestToken) {
    ingestToken.value = res.settings.wireIngestToken || "";
  }
  const queued = res.queueLength || 0;
  queueCount.textContent = String(queued);
  capturedCount.textContent = String(res.stats.totalCaptured || 0);
  upsertedCount.textContent = String(res.stats.totalUpserted || 0);
  lastSync.textContent = res.stats.lastSyncAt
    ? `Last sync: ${new Date(res.stats.lastSyncAt).toLocaleTimeString()}`
    : "Last sync: —";

  const configured = Boolean(res.settings.wireServerUrl && res.settings.wireIngestToken);
  if (!settingsAutoChecked) {
    settingsAutoChecked = true;
    if (!configured) setSettingsOpen(true);
  }
  updateSyncButton(
    configured,
    queued,
    enabledToggle.checked,
    res.autopilotState?.status === "running",
    res.autopilotConfig?.skipUnchanged !== false,
    res.stats.lastError || "",
  );
  renderAutopilot(res.autopilotConfig, res.autopilotState, configured);

  if (!configured) {
    setStatus("info", "Paste your Wire Server URL and Ingest Token below.");
  } else if (res.stats.lastError) {
    setStatus("err", res.stats.lastError);
  } else if (!enabledToggle.checked) {
    setStatus("info", "Capture paused. Toggle Active to resume.");
  } else {
    setStatus("ok", "Ready. Passive capture active on web.telegram.org.");
  }
}

async function refresh() {
  const res = await safeRuntimeMessage<{
    settings: WireSettings;
    stats: WireStats;
    queueLength: number;
    autopilotConfig?: AutopilotConfig;
    autopilotState?: AutopilotState;
    trackedCount?: number;
  } | null>(chrome.runtime, { type: "WIRE_GET_STATE" }, null);
  if (res) renderState(res);
  await refreshTabDiag();
}

enabledToggle.addEventListener("change", async () => {
  await safeRuntimeMessage(
    chrome.runtime,
    {
      type: "WIRE_SET_CONFIG",
      config: { wireEnabled: enabledToggle.checked },
    },
    null,
  );
  await refresh();
});

openWireBtn.addEventListener("click", (e) => {
  void (async () => {
    const res = await openBackendTab(latestServerUrl, {
      forceNewTab: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (!res.ok) setSettingsOpen(true);
  })();
});

settingsToggleBtn.addEventListener("click", () => {
  setSettingsOpen(!settingsOpen);
});

settingsBackBtn.addEventListener("click", () => {
  setSettingsOpen(false);
});

saveBtn.addEventListener("click", async () => {
  const url = normalizeUrl(serverUrl.value);
  const token = ingestToken.value.trim();
  serverUrl.value = url;
  await safeRuntimeMessage(
    chrome.runtime,
    {
      type: "WIRE_SET_CONFIG",
      config: { wireServerUrl: url, wireIngestToken: token },
    },
    null,
  );
  setStatus("ok", "Settings saved.");
  if (url && token) setSettingsOpen(false);
  await refresh();
});

async function runConnectionTest() {
  setStatus("info", "Testing connection (waking Drop if sleeping)…");
  if (settingsOpen) {
    const url = normalizeUrl(serverUrl.value);
    const token = ingestToken.value.trim();
    serverUrl.value = url;
    await safeRuntimeMessage(
      chrome.runtime,
      {
        type: "WIRE_SET_CONFIG",
        config: { wireServerUrl: url, wireIngestToken: token },
      },
      null,
    );
  }
  const res = await safeRuntimeMessage<{ ok?: boolean; label?: string; error?: string } | null>(
    chrome.runtime,
    { type: "WIRE_TEST_CONNECTION" },
    null,
  );
  if (res?.ok) {
    setStatus("ok", `Connected to Wire (${res.label || "OK"}).`);
    await safeRuntimeMessage(chrome.runtime, { type: "WIRE_AUTOPILOT_REFRESH" }, null);
    await refresh();
  } else {
    setStatus("err", res?.error || "Connection failed.");
  }
}

testBtn.addEventListener("click", () => void runConnectionTest());
settingsTestBtn.addEventListener("click", () => void runConnectionTest());

syncBtn.addEventListener("click", async () => {
  if (syncingNow) return;
  syncingNow = true;
  syncBtn.disabled = true;
  syncBtn.textContent = "Syncing…";
  setStatus("info", "Syncing entire backlog to Wire…");
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.id && tabs[0].url?.includes("web.telegram.org")) {
      await chrome.tabs.sendMessage(tabs[0].id, { type: "WIRE_FORCE_SCAN" });
    }
  } catch {
    // ignore
  }
  const res = await safeRuntimeMessage<{
    ok?: boolean;
    batches?: number;
    upserted?: number;
    remaining?: number;
    error?: string;
  } | null>(chrome.runtime, { type: "WIRE_FLUSH_NOW" }, null);
  syncingNow = false;
  if (res?.ok) {
    const batchTxt = (res.batches ?? 0) > 1 ? ` in ${res.batches} batches` : "";
    setStatus("ok", `Synced${batchTxt}! Upserted ${res.upserted} records (${res.remaining} remaining).`);
  } else {
    setStatus("err", res?.error || "Sync failed.");
  }
  await refresh();
});

copyDiagBtn.addEventListener("click", async () => {
  const state = await safeRuntimeMessage<{
    queueLength?: number;
    stats?: WireStats;
    autopilotState?: AutopilotState;
    autopilotConfig?: AutopilotConfig;
    trackedCount?: number;
  } | null>(chrome.runtime, { type: "WIRE_GET_STATE" }, null);
  const payload = {
    app: "pocketcontext-wire",
    queueLength: state?.queueLength ?? 0,
    stats: state?.stats ?? {},
    autopilot: {
      status: state?.autopilotState?.status ?? "idle",
      visitedToday: state?.autopilotState?.visitedToday ?? 0,
      skippedUnchangedInRun: state?.autopilotState?.skippedUnchangedInRun ?? 0,
      skippedToday: state?.autopilotState?.skippedToday ?? 0,
      trackedChatsCount: state?.trackedCount ?? 0,
      skipUnread: state?.autopilotConfig?.skipUnread ?? false,
      skipUnchanged: state?.autopilotConfig?.skipUnchanged ?? true,
      serverCounts: state?.autopilotState?.serverCounts ?? {},
      lastVisitedPath: state?.autopilotState?.lastVisitedPath ?? "",
      blockedReason: state?.autopilotState?.blockedReason ?? "",
    },
    tabDiag: latestDiag,
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    copyDiagBtn.textContent = "Copied!";
    setTimeout(() => {
      copyDiagBtn.textContent = "Copy debug";
    }, 1500);
  } catch {
    setStatus("err", "Clipboard write failed.");
  }
});

for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
  kindInputs[kind].addEventListener("change", async () => {
    const nextKinds = {
      ...(latestApConfig?.kinds || {
        dms: true,
        groups: true,
        channels: true,
        contacts: true,
      }),
      [kind]: kindInputs[kind].checked,
    };
    await safeRuntimeMessage(
      chrome.runtime,
      {
        type: "WIRE_AUTOPILOT_SET_CONFIG",
        config: { kinds: nextKinds },
      },
      null,
    );
    await refresh();
  });
}

apSkipUnreadToggle.addEventListener("change", async () => {
  await safeRuntimeMessage(
    chrome.runtime,
    {
      type: "WIRE_AUTOPILOT_SET_CONFIG",
      config: { skipUnread: apSkipUnreadToggle.checked },
    },
    null,
  );
  await refresh();
});

apSkipUnchangedToggle.addEventListener("change", async () => {
  await safeRuntimeMessage(
    chrome.runtime,
    {
      type: "WIRE_AUTOPILOT_SET_CONFIG",
      config: { skipUnchanged: apSkipUnchangedToggle.checked },
    },
    null,
  );
  await refresh();
});

apRefreshBtn.addEventListener("click", async () => {
  apMessage.textContent = "Checking missing items on Wire server…";
  const res = await safeRuntimeMessage<{ ok?: boolean; error?: string } | null>(
    chrome.runtime,
    { type: "WIRE_AUTOPILOT_REFRESH" },
    null,
  );
  if (!res?.ok && res?.error) {
    apMessage.textContent = res.error;
    apMessage.className = "ap-msg err";
  }
  await refresh();
});

apStartBtn.addEventListener("click", async () => {
  apMessage.textContent = "Starting Autopilot (newest → oldest)…";
  apMessage.className = "ap-msg";
  const res = await safeRuntimeMessage<{ ok?: boolean; error?: string } | null>(
    chrome.runtime,
    { type: "WIRE_AUTOPILOT_START" },
    null,
  );
  if (!res?.ok && res?.error) {
    apMessage.textContent = res.error;
    apMessage.className = "ap-msg err";
  }
  await refresh();
});

apStopBtn.addEventListener("click", async () => {
  await safeRuntimeMessage(chrome.runtime, { type: "WIRE_AUTOPILOT_STOP" }, null);
  await refresh();
});

window.addEventListener("unload", () => {
  if (pollTimer !== null) clearInterval(pollTimer);
});

void refresh().then(() => {
  if (serverUrl.value.trim() && ingestToken.value.trim()) {
    void safeRuntimeMessage(chrome.runtime, { type: "WIRE_AUTOPILOT_REFRESH" }, null).then(() => refresh());
  }
});
