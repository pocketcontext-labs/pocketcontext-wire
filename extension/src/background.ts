import type { StructuredBatch, StructuredChat, StructuredContact, StructuredMessage } from "./dom";
import { countStructuredEntities } from "./dom";

interface QueuedBatch {
  surface: string;
  pageUrl: string;
  capturedAt: string;
  structured: StructuredBatch;
}

interface WireSettings {
  wireServerUrl: string;
  wireIngestToken: string;
  wireEnabled: boolean;
}

interface WireStats {
  totalCaptured: number;
  totalUpserted: number;
  lastSyncAt: string;
  lastError: string;
  lastStatus: string;
}

const MAX_QUEUE = 120;
const FLUSH_ALARM = "wire_flush_queue";
const FLUSH_DEBOUNCE_MS = 3000;

let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let enqueueChain: Promise<void> = Promise.resolve();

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

async function flushQueue(): Promise<{ ok: boolean; upserted?: number; error?: string }> {
  if (flushing) return { ok: true };
  flushing = true;
  try {
    const settings = await getSettings();
    if (!settings.wireEnabled) return { ok: true };
    if (!settings.wireServerUrl || !settings.wireIngestToken) {
      await updateStats({ lastStatus: "Set Server URL & Ingest Token to sync." });
      return { ok: false, error: "Server URL and Ingest Token are required." };
    }

    await enqueueChain;
    const queue = await getQueue();
    if (queue.length === 0) return { ok: true, upserted: 0 };

    const slice = queue.slice(0, 15);
    const contacts: StructuredContact[] = [];
    const chats: StructuredChat[] = [];
    const messages: StructuredMessage[] = [];

    for (const b of slice) {
      contacts.push(...(b.structured.contacts || []));
      chats.push(...(b.structured.chats || []));
      messages.push(...(b.structured.messages || []));
    }

    const last = slice[slice.length - 1];
    const resp = await fetch(`${settings.wireServerUrl}/api/ingest/batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Wire-Ingest-Token": settings.wireIngestToken,
      },
      body: JSON.stringify({
        source: "extension",
        surface: last.surface,
        page_url: last.pageUrl,
        observed_at: last.capturedAt,
        contacts,
        chats,
        messages,
      }),
    });

    if (!resp.ok) {
      const msg =
        resp.status === 401
          ? "HTTP 401 — Ingest token rejected or revoked."
          : resp.status === 403
            ? "HTTP 403 — Server rejected request origin."
            : `HTTP ${resp.status} — Sync failed.`;
      await updateStats({ lastError: msg, lastStatus: msg });
      return { ok: false, error: msg };
    }

    const data = (await resp.json()) as { items_upserted?: number };
    const upserted = Number(data.items_upserted || 0);

    // Re-read queue in case new batches arrived during fetch.
    await enqueueChain;
    const latest = await getQueue();
    await setQueue(latest.slice(slice.length));

    const prev = await getStats();
    await updateStats({
      totalUpserted: prev.totalUpserted + upserted,
      lastSyncAt: new Date().toISOString(),
      lastError: "",
      lastStatus: `Synced ${upserted} item${upserted === 1 ? "" : "s"}`,
    });
    return { ok: true, upserted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error";
    await updateStats({ lastError: msg, lastStatus: `Sync error: ${msg}` });
    return { ok: false, error: msg };
  } finally {
    flushing = false;
  }
}

async function testConnection(): Promise<{ ok: boolean; label?: string; error?: string }> {
  const settings = await getSettings();
  if (!settings.wireServerUrl || !settings.wireIngestToken) {
    return { ok: false, error: "Enter Server URL and Ingest Token first." };
  }
  try {
    const resp = await fetch(`${settings.wireServerUrl}/api/ingest/ping`, {
      method: "GET",
      headers: { "X-Wire-Ingest-Token": settings.wireIngestToken },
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
  }
}

chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) void flushQueue();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "WIRE_CAPTURE_BATCH" && msg.structured) {
    void enqueueBatch({
      surface: msg.surface || "telegram_web",
      pageUrl: msg.pageUrl || "",
      capturedAt: msg.capturedAt || new Date().toISOString(),
      structured: msg.structured as StructuredBatch,
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "WIRE_FLUSH_NOW") {
    void flushQueue().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "WIRE_TEST_CONNECTION") {
    void testConnection().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "WIRE_GET_STATE") {
    void Promise.all([getSettings(), getQueue(), getStats()]).then(([settings, queue, stats]) => {
      sendResponse({ settings, queueLength: queue.length, stats });
    });
    return true;
  }
  return false;
});
