// Strictly passive Telegram Web content script (isolated world).
// Observes rendered DOM mutations on web.telegram.org without mutating DOM,
// triggering clicks/scrolls, or making network requests.

import {
  countStructuredEntities,
  detectTelegramVariant,
  extractTelegramFromDOM,
  type StructuredBatch,
} from "./dom";

let enabled = true;
let lastHref = location.href;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
const sentFingerprints = new Set<string>();
const MAX_FP = 8000;

const diag = {
  variant: detectTelegramVariant(location.href),
  scans: 0,
  batchesSent: 0,
  chatsObserved: 0,
  messagesObserved: 0,
  contactsObserved: 0,
  lastScanAt: "",
};

function rememberFP(fp: string): boolean {
  if (sentFingerprints.has(fp)) return false;
  sentFingerprints.add(fp);
  if (sentFingerprints.size > MAX_FP) {
    const first = sentFingerprints.values().next().value;
    if (first) sentFingerprints.delete(first);
  }
  return true;
}

function filterNew(batch: StructuredBatch): StructuredBatch {
  const contacts = batch.contacts.filter((c) =>
    rememberFP(`ct:${c.telegram_id || ""}|${c.username || ""}|${c.full_name || ""}|${c.phone || ""}|${(c.bio || "").slice(0, 40)}`),
  );
  const chats = batch.chats.filter((ch) =>
    rememberFP(`ch:${ch.chat_key}|${ch.title || ""}|${ch.member_count || 0}|${(ch.last_message_preview || "").slice(0, 60)}`),
  );
  const messages = batch.messages.filter((m) =>
    rememberFP(`m:${m.chat_key}|${m.message_uid || ""}|${m.sender_name || ""}|${m.body.slice(0, 120)}`),
  );
  return { contacts, chats, messages };
}

function runPassiveScan(): void {
  if (!enabled) return;
  try {
    const raw = extractTelegramFromDOM(document, location.href);
    diag.variant = detectTelegramVariant(location.href);
    diag.scans += 1;
    diag.lastScanAt = new Date().toISOString();

    const fresh = filterNew(raw);
    if (countStructuredEntities(fresh) === 0) return;

    diag.chatsObserved += fresh.chats.length;
    diag.contactsObserved += fresh.contacts.length;
    diag.messagesObserved += fresh.messages.length;
    diag.batchesSent += 1;

    chrome.runtime.sendMessage(
      {
        type: "WIRE_CAPTURE_BATCH",
        surface: diag.variant,
        pageUrl: location.href,
        capturedAt: new Date().toISOString(),
        structured: fresh,
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  } catch {
    // Passive observer must never interfere with Telegram Web.
  }
}

function scheduleScan(delayMs = 1200): void {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    scanTimer = null;
    runPassiveScan();
  }, delayMs);
}

chrome.storage.local.get({ wireEnabled: true }, (res) => {
  enabled = res.wireEnabled !== false;
  if (enabled) scheduleScan(1500);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.wireEnabled) {
    enabled = changes.wireEnabled.newValue !== false;
    if (enabled) scheduleScan(500);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "WIRE_GET_DIAG") {
    sendResponse({
      ...diag,
      enabled,
      url: location.origin + location.pathname,
    });
    return true;
  }
  if (msg?.type === "WIRE_FORCE_SCAN") {
    runPassiveScan();
    sendResponse({ ok: true });
    return true;
  }
  return false;
});

const observer = new MutationObserver(() => {
  if (!enabled) return;
  if (location.href !== lastHref) {
    lastHref = location.href;
    scheduleScan(900);
    return;
  }
  scheduleScan(1600);
});

if (document.body) {
  observer.observe(document.body, { childList: true, subtree: true });
}
window.addEventListener("hashchange", () => scheduleScan(800));
setInterval(() => {
  if (enabled && document.visibilityState === "visible") {
    runPassiveScan();
  }
}, 15_000);
