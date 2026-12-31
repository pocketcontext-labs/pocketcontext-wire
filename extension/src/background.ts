// Manifest V3 Background Service Worker for PocketContext Wire.
// Owns persistent queue (chrome.storage.local), Drop sleep/wake-friendly batching,
// opt-in full-speed ON/OFF Autopilot (walks Telegram sidebar newest -> oldest,
// downloads chat & Forum topic history), and popup state API.

import { buildIngestHeaders, startDevHotReloadPolling } from "./kit";
import type {
  StructuredBatch,
  StructuredChat,
  StructuredContact,
  StructuredMember,
  StructuredMessage,
  StructuredTopic,
} from "./dom";
import { countStructuredEntities } from "./dom";
import {
  CURRENT_GROUP_SYNC_VERSION,
  defaultAutopilotConfig,
  defaultAutopilotState,
  detectTelegramVariantFromURL,
  isBlockedTelegramURL,
  isRateLimitHTTPStatus,
  mergeChatWatermark,
  pruneAttempted,
  sanitizeAutopilotConfig,
  selectedKindsList,
  type AttemptedMap,
  type AutopilotConfig,
  type AutopilotState,
  type AutopilotStepRequest,
  type AutopilotStepResult,
  type ChatWatermark,
  type EnrichmentKind,
  type LocalSyncedChat,
  type TelegramVariant,
} from "./autopilot";

interface QueuedBatch {
  surface: string;
  pageUrl: string;
  capturedAt: string;
  structured: StructuredBatch;
}

export interface WireSettings {
  wireServerUrl: string;
  wireIngestToken: string;
  wireEnabled: boolean;
}

export interface WireStats {
  totalCaptured: number;
  totalUpserted: number;
  lastSyncAt: string;
  lastError: string;
  lastStatus: string;
}

const MAX_QUEUE = 180;
const FLUSH_ALARM = "wire_flush_queue";
const AUTOPILOT_WATCHDOG_ALARM = "wire_autopilot_step";
const FLUSH_DEBOUNCE_MS = 3000;

const STORAGE_AUTOPILOT_CFG = "wire_autopilot_config";
const STORAGE_AUTOPILOT_STATE = "wire_autopilot_state";
const STORAGE_AUTOPILOT_ATTEMPTED = "wire_autopilot_attempted";
const STORAGE_AUTOPILOT_WATERMARKS = "wire_autopilot_watermarks";
const STORAGE_AUTOPILOT_SYNCED = "wire_autopilot_synced";

let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let enqueueChain: Promise<void> = Promise.resolve();
let autopilotStateChain: Promise<unknown> = Promise.resolve();
let autopilotLoopPromise: Promise<void> | null = null;
let autopilotCancelEpoch = 0;
let pendingResetSidebarTop = false;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeServerUrl(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    return u.origin;
  } catch {
    return s.replace(/\/+$/, "");
  }
}

async function getSettings(): Promise<WireSettings> {
  const res = await chrome.storage.local.get({
    wireServerUrl: "",
    wireIngestToken: "",
    wireEnabled: true,
  });
  return {
    wireServerUrl: normalizeServerUrl(res.wireServerUrl as string),
    wireIngestToken: String(res.wireIngestToken || "").trim(),
    wireEnabled: res.wireEnabled !== false,
  };
}

async function setSettings(partial: Partial<WireSettings>): Promise<WireSettings> {
  const cur = await getSettings();
  const next: WireSettings = {
    wireServerUrl:
      partial.wireServerUrl !== undefined ? normalizeServerUrl(partial.wireServerUrl) : cur.wireServerUrl,
    wireIngestToken:
      partial.wireIngestToken !== undefined ? String(partial.wireIngestToken || "").trim() : cur.wireIngestToken,
    wireEnabled: partial.wireEnabled !== undefined ? Boolean(partial.wireEnabled) : cur.wireEnabled,
  };
  await chrome.storage.local.set(next);
  if (!next.wireEnabled) {
    const apState = await getAutopilotState();
    if (apState.status === "running") {
      await stopAutopilot("Stopped: capture paused.");
    }
  } else if (next.wireServerUrl && next.wireIngestToken) {
    void ensureBacklogWatcher();
  }
  return next;
}

async function getQueue(): Promise<QueuedBatch[]> {
  const res = await chrome.storage.local.get({ wireQueue: [] });
  return Array.isArray(res.wireQueue) ? (res.wireQueue as QueuedBatch[]) : [];
}

async function setQueue(q: QueuedBatch[]): Promise<void> {
  await chrome.storage.local.set({ wireQueue: q.slice(-MAX_QUEUE) });
}

async function getStats(): Promise<WireStats> {
  const res = await chrome.storage.local.get({
    wireStats: {
      totalCaptured: 0,
      totalUpserted: 0,
      lastSyncAt: "",
      lastError: "",
      lastStatus: "Idle",
    },
  });
  return res.wireStats as WireStats;
}

async function updateStats(patch: Partial<WireStats>): Promise<WireStats> {
  const prev = await getStats();
  const next = { ...prev, ...patch };
  await chrome.storage.local.set({ wireStats: next });
  return next;
}

async function enqueueBatch(item: QueuedBatch): Promise<void> {
  enqueueChain = enqueueChain.then(async () => {
    const settings = await getSettings();
    if (!settings.wireEnabled) return;
    const q = await getQueue();
    q.push(item);
    await setQueue(q);
    const prev = await getStats();
    await updateStats({
      totalCaptured: prev.totalCaptured + countStructuredEntities(item.structured),
      lastStatus: `Queued ${q.length} batch${q.length === 1 ? "" : "es"}`,
    });
  });
  await enqueueChain;
  scheduleFlush();
}

function scheduleFlush(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushQueue();
  }, FLUSH_DEBOUNCE_MS);
}

async function flushQueue(): Promise<{ ok: boolean; upserted: number; remaining: number; error?: string }> {
  if (flushing) {
    const q = await getQueue();
    return { ok: true, upserted: 0, remaining: q.length };
  }
  flushing = true;
  try {
    const settings = await getSettings();
    const queue = await getQueue();
    if (!settings.wireEnabled) return { ok: true, upserted: 0, remaining: queue.length };
    if (!settings.wireServerUrl || !settings.wireIngestToken) {
      await updateStats({ lastStatus: "Set Server URL & Ingest Token to sync." });
      return { ok: false, upserted: 0, remaining: queue.length, error: "Server URL and Ingest Token are required." };
    }

    await enqueueChain;
    const latestBefore = await getQueue();
    if (latestBefore.length === 0) return { ok: true, upserted: 0, remaining: 0 };

    const slice = latestBefore.slice(0, 15);
    const contacts: StructuredContact[] = [];
    const chats: StructuredChat[] = [];
    const topics: StructuredTopic[] = [];
    const members: StructuredMember[] = [];
    const messages: StructuredMessage[] = [];

    for (const b of slice) {
      contacts.push(...(b.structured.contacts || []));
      chats.push(...(b.structured.chats || []));
      topics.push(...(b.structured.topics || []));
      members.push(...(b.structured.members || []));
      messages.push(...(b.structured.messages || []));
    }

    const last = slice[slice.length - 1];
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25_000);
    try {
      const resp = await fetch(`${settings.wireServerUrl}/api/ingest/batch`, {
        method: "POST",
        headers: buildIngestHeaders("X-Wire-Ingest-Token", settings.wireIngestToken, {
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          source: "extension",
          surface: last.surface,
          page_url: last.pageUrl,
          observed_at: last.capturedAt,
          contacts,
          chats,
          topics,
          members,
          messages,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const msg =
          resp.status === 401
            ? "HTTP 401 — Ingest token rejected or revoked."
            : resp.status === 403
              ? "HTTP 403 — Server rejected request origin."
              : `HTTP ${resp.status} — Sync failed.`;
        await updateStats({ lastError: msg, lastStatus: msg });
        return { ok: false, upserted: 0, remaining: latestBefore.length, error: msg };
      }

      const data = (await resp.json()) as { items_upserted?: number };
      const upserted = Number(data.items_upserted || 0);

      await enqueueChain;
      const latestAfter = await getQueue();
      const rest = latestAfter.slice(slice.length);
      await setQueue(rest);

      const prev = await getStats();
      await updateStats({
        totalUpserted: prev.totalUpserted + upserted,
        lastSyncAt: new Date().toISOString(),
        lastError: "",
        lastStatus: `Synced ${upserted} item${upserted === 1 ? "" : "s"}`,
      });
      return { ok: true, upserted, remaining: rest.length };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error";
    await updateStats({ lastError: msg, lastStatus: `Sync error: ${msg}` });
    return { ok: false, upserted: 0, remaining: (await getQueue()).length, error: msg };
  } finally {
    flushing = false;
  }
}

async function flushAllQueued(
  maxBatches = 20,
): Promise<{ ok: boolean; upserted: number; remaining: number; batches: number; error?: string }> {
  await enqueueChain;
  let remaining = (await getQueue()).length;
  if (remaining === 0) {
    return { ok: true, upserted: 0, remaining: 0, batches: 0 };
  }
  let totalUpserted = 0;
  let batches = 0;
  for (let i = 0; i < maxBatches; i++) {
    const res = await flushQueue();
    totalUpserted += res.upserted;
    remaining = res.remaining;
    if (!res.ok) {
      return { ok: false, upserted: totalUpserted, remaining, batches, error: res.error };
    }
    batches += 1;
    if (remaining === 0) break;
  }
  return { ok: true, upserted: totalUpserted, remaining, batches };
}

async function testConnection(): Promise<{ ok: boolean; label?: string; error?: string }> {
  const settings = await getSettings();
  if (!settings.wireServerUrl || !settings.wireIngestToken) {
    return { ok: false, error: "Enter Server URL and Ingest Token first." };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${settings.wireServerUrl}/api/ingest/ping`, {
      method: "GET",
      headers: buildIngestHeaders("X-Wire-Ingest-Token", settings.wireIngestToken),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        ok: false,
        error: resp.status === 401 ? "HTTP 401: Invalid or revoked token." : `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as { label?: string };
    return { ok: true, label: data.label || "Connected" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Connection failed" };
  } finally {
    clearTimeout(timeoutId);
  }
}

// --- Opt-in Full-Speed ON/OFF Autopilot (walks Telegram sidebar newest -> oldest) ---

async function getAutopilotConfig(): Promise<AutopilotConfig> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_CFG);
  return sanitizeAutopilotConfig((res[STORAGE_AUTOPILOT_CFG] || {}) as Partial<AutopilotConfig>, defaultAutopilotConfig());
}

async function setAutopilotConfig(partial: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  const cur = await getAutopilotConfig();
  const next = sanitizeAutopilotConfig(partial, cur);
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_CFG]: next });
  return next;
}

async function getAutopilotState(): Promise<AutopilotState> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_STATE);
  const today = todayKey();
  const raw = (res[STORAGE_AUTOPILOT_STATE] || {}) as Partial<AutopilotState>;
  const s: AutopilotState = {
    ...defaultAutopilotState(today),
    ...raw,
    status: raw.status === "running" || raw.status === "blocked" ? raw.status : "idle",
  };
  if (!s.serverCounts) {
    s.serverCounts = { dms: 0, groups: 0, channels: 0, contacts: 0 };
  }
  if (s.dayKey !== today) {
    s.dayKey = today;
    s.visitedToday = 0;
    s.skippedToday = 0;
    s.skippedUnchangedInRun = 0;
  }
  if (typeof s.skippedToday !== "number" || !Number.isFinite(s.skippedToday)) {
    s.skippedToday = 0;
  }
  if (typeof s.skippedUnchangedInRun !== "number" || !Number.isFinite(s.skippedUnchangedInRun)) {
    s.skippedUnchangedInRun = 0;
  }
  return s;
}

async function saveAutopilotState(state: AutopilotState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_STATE]: state });
}

function mutateAutopilotState(mutator: (state: AutopilotState) => void): Promise<AutopilotState> {
  const next = autopilotStateChain.then(async () => {
    const state = await getAutopilotState();
    mutator(state);
    await saveAutopilotState(state);
    return state;
  });
  autopilotStateChain = next.catch(() => {});
  return next;
}

async function getAttemptedMap(): Promise<AttemptedMap> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_ATTEMPTED);
  return pruneAttempted((res[STORAGE_AUTOPILOT_ATTEMPTED] || {}) as AttemptedMap, Date.now());
}

async function markChatKeysAttempted(chatKeys: string[]): Promise<void> {
  const valid = chatKeys.filter(Boolean);
  if (valid.length === 0) return;
  const map = await getAttemptedMap();
  const now = Date.now();
  for (const k of valid) {
    map[k] = now;
  }
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_ATTEMPTED]: map });
}

async function clearAttemptedHistory(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_ATTEMPTED]: {} });
}

async function getCachedWatermarks(): Promise<Record<string, ChatWatermark>> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_WATERMARKS);
  const raw = res[STORAGE_AUTOPILOT_WATERMARKS];
  return raw && typeof raw === "object" ? (raw as Record<string, ChatWatermark>) : {};
}

async function saveCachedWatermarks(map: Record<string, ChatWatermark>): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_WATERMARKS]: map });
}

async function getLocalSyncedMap(): Promise<Record<string, LocalSyncedChat>> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_SYNCED);
  const raw = res[STORAGE_AUTOPILOT_SYNCED];
  return raw && typeof raw === "object" ? (raw as Record<string, LocalSyncedChat>) : {};
}

async function saveLocalSyncedMap(map: Record<string, LocalSyncedChat>): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_SYNCED]: map });
}

async function clearLocalSyncedMap(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_SYNCED]: {} });
}

async function sendAbortToTab(tabId: number | null): Promise<void> {
  if (tabId === null) return;
  try {
    await new Promise<void>((resolve) => {
      chrome.tabs.sendMessage(tabId, { type: "WIRE_AUTOPILOT_ABORT" }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  } catch {
    // ignore
  }
}

async function findTelegramTab(preferredTabId: number | null): Promise<number | null> {
  if (preferredTabId !== null) {
    try {
      const t = await chrome.tabs.get(preferredTabId);
      if (t.id !== undefined && typeof t.url === "string" && t.url.startsWith("https://web.telegram.org/")) {
        return t.id;
      }
    } catch {
      // Tab closed; search other open Telegram Web tabs.
    }
  }
  try {
    const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active[0]?.id !== undefined && active[0].url?.startsWith("https://web.telegram.org/")) {
      return active[0].id;
    }
    const allTg = await chrome.tabs.query({ url: "https://web.telegram.org/*" });
    if (allTg[0]?.id !== undefined) {
      return allTg[0].id;
    }
  } catch {
    // ignore
  }
  return null;
}

async function detectPreferredTelegramVariant(preferredTabId?: number | null): Promise<TelegramVariant> {
  const tabId = await findTelegramTab(preferredTabId ?? null);
  if (tabId !== null) {
    try {
      const t = await chrome.tabs.get(tabId);
      return detectTelegramVariantFromURL(t.url);
    } catch {
      // ignore
    }
  }
  return "k";
}

async function fetchEnrichmentCounts(
  kinds: EnrichmentKind[],
  variant: TelegramVariant,
): Promise<{
  ok: boolean;
  counts: Record<EnrichmentKind, number>;
  chatWatermarks: Record<string, ChatWatermark>;
  error?: string;
}> {
  const emptyCounts: Record<EnrichmentKind, number> = {
    dms: 0,
    groups: 0,
    channels: 0,
    contacts: 0,
  };
  const cfg = await getSettings();
  if (!cfg.wireServerUrl || !cfg.wireIngestToken) {
    return {
      ok: false,
      counts: emptyCounts,
      chatWatermarks: {},
      error: "Configure Wire Server URL and Ingest Token first.",
    };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20_000);
  try {
    const qs = new URLSearchParams({
      kinds: (kinds.length > 0 ? kinds : ["dms", "groups", "channels", "contacts"]).join(","),
      limit: "25",
      variant,
    });
    const resp = await fetch(`${cfg.wireServerUrl}/api/ingest/enrichment-queue?${qs.toString()}`, {
      method: "GET",
      headers: buildIngestHeaders("X-Wire-Ingest-Token", cfg.wireIngestToken),
      signal: controller.signal,
    });
    if (resp.status === 401) {
      return { ok: false, counts: emptyCounts, chatWatermarks: {}, error: "Ingest token rejected (HTTP 401)." };
    }
    if (!resp.ok) {
      return { ok: false, counts: emptyCounts, chatWatermarks: {}, error: `Server returned HTTP ${resp.status}.` };
    }
    const data = (await resp.json()) as {
      counts?: Partial<Record<EnrichmentKind, number>>;
      chat_watermarks?: Record<string, ChatWatermark>;
    };
    const chatWatermarks =
      data.chat_watermarks && typeof data.chat_watermarks === "object" ? data.chat_watermarks : {};
    return {
      ok: true,
      counts: {
        dms: Number(data.counts?.dms || 0),
        groups: Number(data.counts?.groups || 0),
        channels: Number(data.counts?.channels || 0),
        contacts: Number(data.counts?.contacts || 0),
      },
      chatWatermarks,
    };
  } catch (err) {
    return {
      ok: false,
      counts: emptyCounts,
      chatWatermarks: {},
      error: err instanceof Error ? err.message : "Failed to fetch enrichment counts",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function tripAutopilotCircuitBreaker(reason: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_WATCHDOG_ALARM);
  const cur = await getAutopilotState();
  await sendAbortToTab(cur.tabId);
  return mutateAutopilotState((s) => {
    s.status = "blocked";
    s.tabId = null;
    s.blockedReason = reason;
    s.lastMessage = reason;
    s.lastActionAt = new Date().toISOString();
  });
}

async function stopAutopilot(
  message = "Stopped by user. Passive mode continues capturing deltas.",
): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_WATCHDOG_ALARM);
  const cur = await getAutopilotState();
  await sendAbortToTab(cur.tabId);
  return mutateAutopilotState((s) => {
    s.status = "idle";
    s.tabId = null;
    s.lastMessage = message;
    s.lastActionAt = new Date().toISOString();
  });
}

function triggerAutopilotLoop(): Promise<void> {
  if (autopilotLoopPromise) return autopilotLoopPromise;
  const p = runAutopilotLoop().finally(() => {
    if (autopilotLoopPromise === p) {
      autopilotLoopPromise = null;
    }
  });
  autopilotLoopPromise = p;
  return p;
}

async function sendAutopilotStepToTab(
  tabId: number,
  request: AutopilotStepRequest,
): Promise<AutopilotStepResult> {
  try {
    const resp = (await chrome.tabs.sendMessage(tabId, {
      type: "WIRE_AUTOPILOT_STEP",
      request,
    })) as AutopilotStepResult | undefined;
    if (!resp) {
      return { ok: false, error: "Reload your web.telegram.org tab after updating Wire." };
    }
    return resp;
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && /Receiving end does not exist/i.test(err.message)
          ? "Reload your web.telegram.org tab so the Wire extension script attaches."
          : err instanceof Error
            ? err.message
            : "Could not reach Telegram Web tab.",
    };
  }
}

async function runAutopilotLoop(): Promise<void> {
  const myEpoch = autopilotCancelEpoch;
  try {
    while (autopilotCancelEpoch === myEpoch) {
      const [cfg, apCfg, state] = await Promise.all([getSettings(), getAutopilotConfig(), getAutopilotState()]);
      if (state.status !== "running") return;

      if (!cfg.wireEnabled || !cfg.wireServerUrl || !cfg.wireIngestToken) {
        await stopAutopilot("Stopped: capture paused or server not configured.");
        return;
      }

      const kinds = selectedKindsList(apCfg);
      if (kinds.length === 0) {
        await stopAutopilot("Stopped: select at least one category.");
        return;
      }

      const tabId = await findTelegramTab(state.tabId);
      if (tabId === null) {
        await stopAutopilot("Open https://web.telegram.org in Chrome, then click Start.");
        return;
      }
      if (state.tabId !== tabId) {
        await mutateAutopilotState((s) => {
          s.tabId = tabId;
        });
      }

      const [attemptedMap, chatWatermarks, localSynced] = await Promise.all([
        getAttemptedMap(),
        getCachedWatermarks(),
        getLocalSyncedMap(),
      ]);
      const resetTop = pendingResetSidebarTop;
      pendingResetSidebarTop = false;

      await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        const skipPart = s.skippedToday > 0 ? `, ${s.skippedToday} skipped` : "";
        s.lastMessage = `Checking next chat (${s.visitedToday} synced${skipPart})…`;
        s.lastActionAt = new Date().toISOString();
      });

      const stepReq: AutopilotStepRequest = {
        attemptedKeys: Object.keys(attemptedMap),
        kinds: apCfg.kinds,
        settleMs: apCfg.settleMs,
        scrollSteps: apCfg.scrollSteps,
        skipUnread: apCfg.skipUnread,
        skipUnchanged: apCfg.skipUnchanged,
        resetSidebarTop: resetTop,
        chatWatermarks,
        localSynced,
      };

      const stepRes = await sendAutopilotStepToTab(tabId, stepReq);
      if (autopilotCancelEpoch !== myEpoch || stepRes.canceled) return;

      if (stepRes.blockedReason) {
        await tripAutopilotCircuitBreaker(stepRes.blockedReason);
        return;
      }

      if (!stepRes.ok) {
        await stopAutopilot(stepRes.error || "Autopilot stopped: could not inspect Telegram Web.");
        return;
      }

      const sidebarSkipped = stepRes.skippedSidebarKeys || [];
      const keysToMark = [...sidebarSkipped];
      if (stepRes.visitedKey) keysToMark.push(stepRes.visitedKey);
      if (stepRes.effectiveChatKey && stepRes.effectiveChatKey !== stepRes.visitedKey) {
        keysToMark.push(stepRes.effectiveChatKey);
      }
      await markChatKeysAttempted(keysToMark);

      if ((await getQueue()).length > 0) {
        await flushAllQueued(8);
      }

      if (stepRes.exhausted) {
        if (sidebarSkipped.length > 0) {
          await mutateAutopilotState((s) => {
            s.skippedToday += sidebarSkipped.length;
            s.skippedUnchangedInRun += sidebarSkipped.length;
          });
        }
        const finalState = await getAutopilotState();
        void refreshAutopilotCounts();
        const unreadNote =
          stepRes.skippedUnread && stepRes.skippedUnread > 0
            ? `, ${stepRes.skippedUnread} unread`
            : "";
        const skippedNote =
          finalState.skippedUnchangedInRun > 0
            ? `, skipped ${finalState.skippedUnchangedInRun} unchanged`
            : "";
        await stopAutopilot(
          `Done! Visited ${finalState.visitedToday} chat${finalState.visitedToday === 1 ? "" : "s"}${skippedNote}${unreadNote}. Passive mode now tracks deltas.`,
        );
        return;
      }

      // Persist local sync record & optimistically update cached server watermark.
      const primaryKey = stepRes.effectiveChatKey || stepRes.visitedKey || "";
      if (stepRes.visitedKey || primaryKey) {
        const nextLocalSynced = { ...localSynced };
        const prevWm = chatWatermarks[primaryKey] || (stepRes.visitedKey ? chatWatermarks[stepRes.visitedKey] : undefined);
        const syncedEntry: LocalSyncedChat = {
          chatKey: primaryKey || stepRes.visitedKey || "",
          dayKey: stepRes.sidebarSnapshot?.dayKey ?? "",
          clock: stepRes.sidebarSnapshot?.clock ?? "",
          preview: stepRes.sidebarSnapshot?.preview ?? "",
          sidebarSignature: stepRes.sidebarSignature || "",
          latestMsgUid: stepRes.latestMsgUid || prevWm?.latest_msg_uid || "",
          emptyHistory:
            stepRes.chatType !== "group" &&
            stepRes.chatType !== "channel" &&
            (stepRes.messagesExtracted || 0) === 0 &&
            (stepRes.newMessagesSent || 0) === 0 &&
            (prevWm?.message_count || 0) === 0,
          syncVersion: CURRENT_GROUP_SYNC_VERSION,
          syncedAt: Date.now(),
        };
        if (stepRes.visitedKey) nextLocalSynced[stepRes.visitedKey] = syncedEntry;
        if (primaryKey) nextLocalSynced[primaryKey] = syncedEntry;
        await saveLocalSyncedMap(nextLocalSynced);

        const capturedUids = stepRes.capturedMsgUids || [];
        if (capturedUids.length > 0 || stepRes.latestMsgUid) {
          const nextWatermarks = { ...chatWatermarks };
          const merged = mergeChatWatermark(prevWm, capturedUids, stepRes.latestMsgUid);
          if (merged.message_count > 0) {
            if (primaryKey) nextWatermarks[primaryKey] = merged;
            if (stepRes.visitedKey && stepRes.visitedKey !== primaryKey) {
              nextWatermarks[stepRes.visitedKey] = merged;
            }
            await saveCachedWatermarks(nextWatermarks);
          }
        }
      }

      const wasSkipped = stepRes.action === "skipped";
      const detailParts: string[] = [];
      if ((stepRes.topicsVisited || 0) > 0) detailParts.push(`${stepRes.topicsVisited} topics`);
      if ((stepRes.topicsSkipped || 0) > 0) detailParts.push(`${stepRes.topicsSkipped} topics skipped`);
      if ((stepRes.newMessagesSent || 0) > 0) {
        detailParts.push(`+${stepRes.newMessagesSent} new msgs`);
      } else if ((stepRes.messagesExtracted || 0) > 0 && !wasSkipped) {
        detailParts.push(`${stepRes.messagesExtracted} msgs`);
      }
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(", ")})` : "";
      const visitedLabel = `${stepRes.visitedLabel || stepRes.visitedKey || "chat"}${detailSuffix}`;

      const latest = await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        const skippedDelta = sidebarSkipped.length + (wasSkipped ? 1 : 0);
        s.skippedToday += skippedDelta;
        s.skippedUnchangedInRun += skippedDelta;
        if (!wasSkipped) {
          s.visitedToday += 1;
        }
        s.lastVisitedPath = visitedLabel;
        if (wasSkipped) {
          s.lastMessage = `Skipped unchanged: ${stepRes.visitedLabel || stepRes.visitedKey || "chat"}`;
        } else if (stepRes.action === "delta") {
          s.lastMessage = `Delta synced: ${visitedLabel}`;
        } else {
          s.lastMessage = `Downloaded ${s.visitedToday} · last: ${visitedLabel}`;
        }
        s.lastActionAt = new Date().toISOString();
      });
      if (latest.status !== "running" || autopilotCancelEpoch !== myEpoch) return;

      if (!wasSkipped && latest.visitedToday % 3 === 1) {
        void refreshAutopilotCounts();
      }

      // Watchdog alarm ensures the loop resumes if the MV3 service worker ever sleeps mid-run.
      await chrome.alarms.create(AUTOPILOT_WATCHDOG_ALARM, { delayInMinutes: 1 });
    }
  } catch (err) {
    if (autopilotCancelEpoch !== myEpoch) return;
    const msg = err instanceof Error ? err.message : "Autopilot error";
    await stopAutopilot(`Stopped: ${msg}`);
  }
}

async function startAutopilot(): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const cfg = await getSettings();
  const apCfg = await getAutopilotConfig();
  const prevState = await getAutopilotState();
  if (!cfg.wireServerUrl || !cfg.wireIngestToken) {
    return { ok: false, state: prevState, error: "Configure Wire Server URL and Ingest Token first." };
  }
  if (!cfg.wireEnabled) {
    return { ok: false, state: prevState, error: "Enable Wire capture (Active) before starting Autopilot." };
  }
  const kinds = selectedKindsList(apCfg);
  if (kinds.length === 0) {
    return { ok: false, state: prevState, error: "Select at least one category to download." };
  }

  const attachTabId = await findTelegramTab(prevState.tabId);
  if (attachTabId === null) {
    return {
      ok: false,
      state: prevState,
      error: "Open https://web.telegram.org in Chrome first, then click Start.",
    };
  }

  autopilotCancelEpoch += 1;
  const startEpoch = autopilotCancelEpoch;
  await chrome.alarms.clear(AUTOPILOT_WATCHDOG_ALARM);
  await sendAbortToTab(prevState.tabId);
  if (autopilotLoopPromise) {
    await autopilotLoopPromise.catch(() => {});
  }

  // Always start from the top of the Telegram chat list (newest -> oldest).
  await clearAttemptedHistory();
  pendingResetSidebarTop = true;

  const started = await mutateAutopilotState((s) => {
    s.blockedReason = "";
    s.status = "running";
    s.skippedUnchangedInRun = 0;
    s.tabId = attachTabId;
    s.lastMessage = "Fetching sync watermarks from Wire…";
    s.lastActionAt = new Date().toISOString();
  });

  // Load fresh server watermarks BEFORE step 1 so already-captured chats skip immediately.
  await refreshAutopilotCounts();
  if (autopilotCancelEpoch === startEpoch) {
    void triggerAutopilotLoop();
  }
  return { ok: true, state: started };
}

async function refreshAutopilotCounts(): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const apCfg = await getAutopilotConfig();
  const kinds = selectedKindsList(apCfg);
  const variant = await detectPreferredTelegramVariant();
  const fetched = await fetchEnrichmentCounts(kinds, variant);
  if (!fetched.ok) {
    return { ok: false, state: await getAutopilotState(), error: fetched.error };
  }
  await saveCachedWatermarks(fetched.chatWatermarks);
  if (Object.keys(fetched.chatWatermarks).length === 0) {
    await clearLocalSyncedMap();
  }
  const updated = await mutateAutopilotState((s) => {
    s.serverCounts = fetched.counts;
  });
  return { ok: true, state: updated };
}

// --- Instant Backend Sync Backlog Watcher (triggered by "Open in Telegram" links in Wire UI) ---

interface SyncBacklogItem {
  id: string;
  kind: "chat" | "topic" | "members" | "contact" | "overview";
  chat_key?: string;
  topic_id?: string;
  telegram_url: string;
  status: string;
  requested_at: string;
}

interface TargetedSyncResponse {
  ok: boolean;
  summary: string;
  messagesCaptured?: number;
  chatsCaptured?: number;
  error?: string;
  blockedReason?: string;
}

let backlogWatcherPromise: Promise<void> | null = null;
let backlogProcessing = false;
const activeSyncIds = new Set<string>();

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tabMatchesServerOrigin(tabUrl: string | undefined, serverUrl: string): boolean {
  if (!tabUrl || !serverUrl) return false;
  try {
    return new URL(tabUrl).origin === new URL(serverUrl).origin;
  } catch {
    return tabUrl.startsWith(serverUrl);
  }
}

async function hasActiveWireServerTab(serverUrl: string): Promise<boolean> {
  if (!serverUrl) return false;
  try {
    const activeTabs = await chrome.tabs.query({ active: true });
    return activeTabs.some((t) => tabMatchesServerOrigin(t.url || t.pendingUrl, serverUrl));
  } catch {
    return false;
  }
}

async function fetchSyncBacklog(waitSec: number): Promise<SyncBacklogItem[]> {
  const cfg = await getSettings();
  if (!cfg.wireEnabled || !cfg.wireServerUrl || !cfg.wireIngestToken) return [];
  const clampedWait = Math.max(0, Math.min(4, Math.floor(waitSec)));
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), (clampedWait + 8) * 1000);
  try {
    const resp = await fetch(`${cfg.wireServerUrl}/api/ingest/sync-backlog?limit=5&wait=${clampedWait}`, {
      method: "GET",
      headers: buildIngestHeaders("X-Wire-Ingest-Token", cfg.wireIngestToken),
      signal: controller.signal,
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as { items?: SyncBacklogItem[] };
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
}

async function ackSyncRequest(id: string, status: "claimed" | "done" | "failed", resultSummary = ""): Promise<void> {
  const cfg = await getSettings();
  if (!cfg.wireServerUrl || !cfg.wireIngestToken || !id) return;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);
  try {
    await fetch(`${cfg.wireServerUrl}/api/ingest/sync-ack`, {
      method: "POST",
      headers: buildIngestHeaders("X-Wire-Ingest-Token", cfg.wireIngestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ id, status, result_summary: resultSummary }),
      signal: controller.signal,
    });
  } catch {
    // ignore
  } finally {
    clearTimeout(timeoutId);
  }
}

function setSyncBadge(active: boolean): void {
  try {
    if (active) {
      void chrome.action.setBadgeBackgroundColor({ color: "#0f766e" });
      void chrome.action.setBadgeText({ text: "SYNC" });
    } else {
      void chrome.action.setBadgeText({ text: "" });
    }
  } catch {
    // ignore
  }
}

async function waitForTabComplete(tabId: number, timeoutMs = 12_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === "complete") return;
    } catch {
      return;
    }
    await sleepMs(250);
  }
}

function extractUrlHash(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).hash || "";
  } catch {
    const idx = raw.indexOf("#");
    return idx >= 0 ? raw.slice(idx) : "";
  }
}

async function findOrOpenTelegramTabForSync(
  telegramUrl: string,
  kind: SyncBacklogItem["kind"],
): Promise<number | null> {
  const targetHash = extractUrlHash(telegramUrl);
  try {
    const tgTabs = await chrome.tabs.query({ url: "https://web.telegram.org/*" });

    // 1. Prefer a Telegram tab already at (or navigating to) the exact target hash
    //    (e.g., the tab just opened by clicking "Open in Telegram" in Wire UI).
    if (targetHash) {
      const exactMatches = tgTabs.filter((t) => {
        const uHash = extractUrlHash(t.url) || extractUrlHash(t.pendingUrl);
        return uHash === targetHash;
      });
      const activeExact = exactMatches.find((t) => t.active && t.id !== undefined) || exactMatches[0];
      if (activeExact?.id !== undefined) {
        return activeExact.id;
      }
    }

    // 2. For top-level overview sync, use the active/first open Telegram Web tab without navigating it away.
    if (kind === "overview") {
      const activeTg = tgTabs.find((t) => t.active && t.id !== undefined) || tgTabs[0];
      if (activeTg?.id !== undefined) {
        return activeTg.id;
      }
    }

    // 3. Reuse an existing Telegram Web tab by navigating it to the requested resource URL.
    const existing = tgTabs.find((t) => t.active && t.id !== undefined) || tgTabs[0];
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { url: telegramUrl });
      return existing.id;
    }

    // 4. No Telegram Web tab is open yet — open one cleanly.
    const created = await chrome.tabs.create({ url: telegramUrl, active: true });
    return created.id ?? null;
  } catch {
    return null;
  }
}

async function sendTargetedSyncToTab(tabId: number, item: SyncBacklogItem): Promise<TargetedSyncResponse> {
  const payload = {
    type: "WIRE_SYNC_TARGET",
    request: {
      id: item.id,
      kind: item.kind,
      chatKey: item.chat_key || "",
      topicId: item.topic_id || "",
      telegramUrl: item.telegram_url,
    },
  };
  let lastErr = "Could not reach Telegram Web tab.";
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const resp = (await chrome.tabs.sendMessage(tabId, payload)) as TargetedSyncResponse | undefined;
      if (resp) return resp;
      lastErr = "Empty response from Telegram Web tab.";
    } catch (err) {
      lastErr = err instanceof Error ? err.message : "Could not reach Telegram Web tab.";
      if (!/Receiving end does not exist|message port closed/i.test(lastErr)) {
        break;
      }
    }
    await sleepMs(450);
  }
  return { ok: false, summary: lastErr, error: lastErr };
}

async function processSyncBacklogItem(item: SyncBacklogItem): Promise<void> {
  if (!item.id || activeSyncIds.has(item.id)) return;
  activeSyncIds.add(item.id);
  setSyncBadge(true);
  try {
    // If Autopilot is actively walking the sidebar, pause it cleanly so it doesn't fight this user request.
    const apState = await getAutopilotState();
    if (apState.status === "running") {
      await stopAutopilot("Paused to sync requested Telegram link.");
    }

    await ackSyncRequest(item.id, "claimed", "Syncing via Chrome extension…");
    await updateStats({ lastStatus: "Syncing requested Telegram resource…" });

    // Brief pause so a brand-new tab opened by clicking the Wire link is registered in chrome.tabs.
    await sleepMs(350);

    const tabId = await findOrOpenTelegramTabForSync(item.telegram_url, item.kind);
    if (tabId === null) {
      await ackSyncRequest(item.id, "failed", "Could not open Telegram Web tab.");
      await updateStats({ lastStatus: "Sync failed: could not open Telegram Web tab." });
      return;
    }

    await waitForTabComplete(tabId, 12_000);
    const res = await sendTargetedSyncToTab(tabId, item);

    // Flush immediately (bypassing the 3s passive debounce) so the Wire mirror updates right away!
    if ((await getQueue()).length > 0) {
      await flushAllQueued(15);
    }

    if (res.ok) {
      await ackSyncRequest(item.id, "done", res.summary || "Synced");
      await updateStats({
        lastSyncAt: new Date().toISOString(),
        lastError: "",
        lastStatus: res.summary || "Synced requested Telegram resource",
      });
    } else {
      const reason = res.blockedReason || res.error || res.summary || "Sync failed";
      await ackSyncRequest(item.id, "failed", reason);
      await updateStats({ lastError: reason, lastStatus: `Sync failed: ${reason}` });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Sync failed";
    await ackSyncRequest(item.id, "failed", msg);
    await updateStats({ lastError: msg, lastStatus: `Sync failed: ${msg}` });
  } finally {
    activeSyncIds.delete(item.id);
    if (activeSyncIds.size === 0) {
      setSyncBadge(false);
    }
  }
}

async function drainSyncBacklog(items: SyncBacklogItem[]): Promise<void> {
  if (backlogProcessing || items.length === 0) return;
  backlogProcessing = true;
  try {
    for (const item of items) {
      await processSyncBacklogItem(item);
    }
  } finally {
    backlogProcessing = false;
  }
}

async function checkSyncBacklogOnce(): Promise<void> {
  if (backlogProcessing) return;
  const items = await fetchSyncBacklog(0);
  if (items.length > 0) {
    await drainSyncBacklog(items);
  }
}

function ensureBacklogWatcher(): Promise<void> {
  if (backlogWatcherPromise) return backlogWatcherPromise;
  const run = async () => {
    while (true) {
      const cfg = await getSettings();
      if (!cfg.wireEnabled || !cfg.wireServerUrl || !cfg.wireIngestToken) {
        return;
      }
      const wireActive = await hasActiveWireServerTab(cfg.wireServerUrl);
      if (!wireActive) {
        return;
      }
      if (backlogProcessing) {
        await sleepMs(400);
        continue;
      }
      const items = await fetchSyncBacklog(4);
      if (items.length > 0) {
        await drainSyncBacklog(items);
      } else {
        await sleepMs(1000);
      }
    }
  };
  const p = run().finally(() => {
    if (backlogWatcherPromise === p) {
      backlogWatcherPromise = null;
    }
  });
  backlogWatcherPromise = p;
  return p;
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  void ensureBacklogWatcher();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  void chrome.alarms.clear(AUTOPILOT_WATCHDOG_ALARM);
  void mutateAutopilotState((s) => {
    if (s.status === "running") {
      s.status = "idle";
      s.tabId = null;
      s.lastMessage = "Stopped after browser restart. Click Start to run Autopilot.";
    }
  });
  void ensureBacklogWatcher();
});

chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushAllQueued(5);
    void ensureBacklogWatcher();
  } else if (alarm.name === AUTOPILOT_WATCHDOG_ALARM) {
    void triggerAutopilotLoop();
  }
});

chrome.tabs.onActivated.addListener(() => {
  void ensureBacklogWatcher();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const urlToCheck = changeInfo.url || tab.url || "";
  if (urlToCheck.startsWith("https://web.telegram.org/")) {
    if (changeInfo.url || changeInfo.status === "complete") {
      void checkSyncBacklogOnce();
    }
  } else if (urlToCheck) {
    void getSettings().then((cfg) => {
      if (tabMatchesServerOrigin(urlToCheck, cfg.wireServerUrl)) {
        void ensureBacklogWatcher();
      }
    });
  }
  const blocked = isBlockedTelegramURL(urlToCheck);
  if (!blocked) return;
  void getAutopilotState().then((state) => {
    if (state.status === "running" && state.tabId !== null && state.tabId === tabId) {
      void tripAutopilotCircuitBreaker(blocked);
    }
  });
});

// Start backlog watcher immediately on service worker wakeup if a Wire tab is active.
void ensureBacklogWatcher();

chrome.tabs.onRemoved.addListener((tabId) => {
  void getAutopilotState().then((state) => {
    if (state.tabId !== null && state.tabId === tabId) {
      if (state.status === "running") {
        void stopAutopilot("Stopped: Telegram Web tab was closed.");
      } else {
        void mutateAutopilotState((s) => {
          if (s.tabId === tabId) s.tabId = null;
        });
      }
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "WIRE_CAPTURE_BATCH" && msg.structured) {
    void enqueueBatch({
      surface: msg.surface || "telegram_web",
      pageUrl: msg.pageUrl || "",
      capturedAt: msg.capturedAt || new Date().toISOString(),
      structured: msg.structured as StructuredBatch,
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === "WIRE_TELEGRAM_READY") {
    void checkSyncBacklogOnce();
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === "WIRE_USER_ACTIVITY") {
    return false;
  }
  if (msg.type === "WIRE_RATE_LIMIT") {
    const status = Number(msg.status || 0);
    const reason =
      typeof msg.reason === "string" && msg.reason
        ? msg.reason
        : `Circuit breaker: Telegram rate limit (HTTP ${status})`;
    if (isRateLimitHTTPStatus(status) || typeof msg.reason === "string") {
      void getAutopilotState().then((state) => {
        if (state.status === "running" || (state.tabId !== null && sender.tab?.id === state.tabId)) {
          void tripAutopilotCircuitBreaker(reason);
        }
      });
    }
    return false;
  }
  if (msg.type === "WIRE_SET_CONFIG") {
    void setSettings(msg.config || {}).then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }
  if (msg.type === "WIRE_FLUSH_NOW") {
    void flushAllQueued(30).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "WIRE_TEST_CONNECTION") {
    void testConnection().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "WIRE_GET_STATE") {
    void Promise.all([
      getSettings(),
      getQueue(),
      getStats(),
      getAutopilotConfig(),
      getAutopilotState(),
      getLocalSyncedMap(),
      getCachedWatermarks(),
    ]).then(([settings, queue, stats, autopilotConfig, autopilotState, localSynced, watermarks]) => {
      const trackedKeys = new Set<string>([...Object.keys(localSynced), ...Object.keys(watermarks)]);
      sendResponse({
        settings,
        queueLength: queue.length,
        stats,
        autopilotConfig,
        autopilotState,
        trackedCount: trackedKeys.size,
      });
    });
    return true;
  }
  if (msg.type === "WIRE_AUTOPILOT_SET_CONFIG") {
    void setAutopilotConfig(msg.config || {}).then((autopilotConfig) => sendResponse({ ok: true, autopilotConfig }));
    return true;
  }
  if (msg.type === "WIRE_AUTOPILOT_REFRESH") {
    void refreshAutopilotCounts().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "WIRE_AUTOPILOT_START") {
    void startAutopilot().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "WIRE_AUTOPILOT_STOP") {
    void stopAutopilot().then((state) => sendResponse({ ok: true, state }));
    return true;
  }
  if (msg.type === "WIRE_AUTOPILOT_CLEAR_HISTORY") {
    void clearAttemptedHistory().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

if (process.env.DEV_HOT_RELOAD === "1") {
  startDevHotReloadPolling(
    { bridgeUrl: "http://127.0.0.1:18999" },
    { reloadExtension: () => chrome.runtime.reload() },
  );
}
