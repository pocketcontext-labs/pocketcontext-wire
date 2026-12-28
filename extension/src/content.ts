// Telegram Web content script (isolated world).
// 100% passive DOM observer by default (never mutates DOM, clicks, or scrolls).
// When the user explicitly starts opt-in Autopilot, executes strictly read-only
// navigation steps inside the open Telegram Web tab with incremental watermark
// skip & delta-stop optimization (skips up-to-date chats/topics and stops
// scrolling immediately once already-stored messages are reached).

import {
  buildSidebarSignature,
  canFastSkipSidebarChat,
  evaluateVisibleMessagesAgainstWatermark,
  extractSidebarSnapshot,
  isMessageAlreadyStored,
  mergeChatWatermark,
  type AutopilotStepRequest,
  type AutopilotStepResult,
  type ChatWatermark,
} from "./autopilot";
import {
  countStructuredEntities,
  detectTelegramVariant,
  extractChatKeyFromHash,
  extractTelegramFromDOM,
  extractTopicRowTitle,
  findForumTopicRows,
  findOpenForumPanel,
  inspectSidebarRows,
  isTopicRowUnread,
  type ExtractDOMHint,
  type SidebarChatRow,
  type StructuredBatch,
} from "./dom";

let enabled = true;
let lastHref = location.href;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
const sentFingerprints = new Set<string>();
const MAX_FP = 12000;

let autopilotCancelEpoch = 0;
let autopilotStepActive = false;
let knownServerWatermarks: Record<string, ChatWatermark> = {};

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

const blobAvatarCache = new Map<string, string>();
const blobMediaCache = new Map<string, string>();

function shrinkLoadedImageToDataURI(img: HTMLImageElement): string {
  try {
    if (!img.complete || img.naturalWidth < 8 || img.naturalHeight < 8) return "";
    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = Math.floor((img.naturalWidth - side) / 2);
    const sy = Math.floor((img.naturalHeight - side) / 2);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    let dataUri = canvas.toDataURL("image/webp", 0.78);
    if (!dataUri.startsWith("data:image/webp;base64,")) {
      dataUri = canvas.toDataURL("image/jpeg", 0.8);
    }
    return dataUri.length <= 44_000 ? dataUri : "";
  } catch {
    return "";
  }
}

function shrinkLoadedMediaToDataURI(img: HTMLImageElement, maxDim = 480): string {
  try {
    if (!img.complete || img.naturalWidth < 16 || img.naturalHeight < 16) return "";
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(16, Math.round(img.naturalWidth * scale));
    const h = Math.max(16, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(img, 0, 0, w, h);
    for (const q of [0.76, 0.58, 0.42]) {
      let dataUri = canvas.toDataURL("image/webp", q);
      if (!dataUri.startsWith("data:image/webp;base64,")) {
        dataUri = canvas.toDataURL("image/jpeg", q);
      }
      if (dataUri.length <= 96_000) return dataUri;
    }
    return "";
  } catch {
    return "";
  }
}

function hydrateSameOriginAvatarsInBatch(batch: StructuredBatch): void {
  const allBlobImgs = Array.from(document.querySelectorAll<HTMLImageElement>('img[src^="blob:"]'));
  const resolveInline = (rawUrl?: string): string => {
    if (!rawUrl) return "";
    if (/^data:image\/(webp|jpeg|png);base64,/i.test(rawUrl)) return rawUrl;
    if (!rawUrl.startsWith("blob:")) return "";
    const cached = blobAvatarCache.get(rawUrl);
    if (cached !== undefined) return cached;
    const match = allBlobImgs.find((i) => i.src === rawUrl || i.getAttribute("src") === rawUrl);
    const dataUri = match ? shrinkLoadedImageToDataURI(match) : "";
    if (dataUri) {
      if (blobAvatarCache.size >= 300) {
        const oldest = blobAvatarCache.keys().next().value;
        if (oldest) blobAvatarCache.delete(oldest);
      }
      blobAvatarCache.set(rawUrl, dataUri);
    }
    return dataUri;
  };

  const resolveMedia = (rawUrl?: string): string => {
    if (!rawUrl) return "";
    if (/^data:image\/(webp|jpeg|png);base64,/i.test(rawUrl)) return rawUrl.length <= 96_000 ? rawUrl : "";
    if (!rawUrl.startsWith("blob:")) return "";
    const cached = blobMediaCache.get(rawUrl);
    if (cached !== undefined) return cached;
    const match = allBlobImgs.find((i) => i.src === rawUrl || i.getAttribute("src") === rawUrl);
    const dataUri = match ? shrinkLoadedMediaToDataURI(match, 480) : "";
    if (dataUri) {
      if (blobMediaCache.size >= 240) {
        const oldest = blobMediaCache.keys().next().value;
        if (oldest) blobMediaCache.delete(oldest);
      }
      blobMediaCache.set(rawUrl, dataUri);
    }
    return dataUri;
  };

  for (const c of batch.chats) {
    if (!c.avatar_data && c.avatar_url) {
      const inline = resolveInline(c.avatar_url);
      if (inline) c.avatar_data = inline;
      delete c.avatar_url;
    }
  }
  for (const c of batch.contacts) {
    if (!c.avatar_data && c.avatar_url) {
      const inline = resolveInline(c.avatar_url);
      if (inline) c.avatar_data = inline;
      delete c.avatar_url;
    }
  }
  for (const m of batch.members || []) {
    if (!m.avatar_data && m.avatar_url) {
      const inline = resolveInline(m.avatar_url);
      if (inline) m.avatar_data = inline;
      delete m.avatar_url;
    }
  }
  for (const msg of batch.messages || []) {
    if (!msg.media_thumb_data && msg.media_thumb_url) {
      const inline = resolveMedia(msg.media_thumb_url);
      if (inline) msg.media_thumb_data = inline;
      delete msg.media_thumb_url;
    }
  }
}

function filterNew(
  batch: StructuredBatch,
  opts: {
    forceChats?: boolean;
    skipMessages?: boolean;
    watermarks?: Record<string, ChatWatermark>;
    isForumTopic?: boolean;
  } = {},
): StructuredBatch {
  const contacts = opts.forceChats
    ? batch.contacts
    : batch.contacts.filter((c) =>
        rememberFP(
          `ct:${c.telegram_id || ""}|${c.username || ""}|${c.full_name || ""}|${c.phone || ""}|${(c.bio || "").slice(0, 40)}|${c.avatar_url || c.avatar_data || ""}`,
        ),
      );
  const chats = opts.forceChats
    ? batch.chats
    : batch.chats.filter((ch) =>
        rememberFP(
          `ch:${ch.chat_key}|${ch.chat_type || ""}|${ch.title || ""}|${ch.member_count || 0}|${ch.list_order ?? ""}|${ch.is_pinned ?? ""}|${ch.last_message_status || ""}|${(ch.last_message_preview || "").slice(0, 60)}|${ch.avatar_url || ch.avatar_data || ""}`,
        ),
      );
  const rawTopics = batch.topics || [];
  const topics = opts.forceChats
    ? rawTopics
    : rawTopics.filter((tp) =>
        rememberFP(
          `tp:${tp.chat_key}|${tp.topic_id || ""}|${tp.title}|${tp.list_order ?? ""}|${tp.is_pinned ?? ""}|${(tp.last_message_preview || "").slice(0, 60)}`,
        ),
      );
  const rawMembers = batch.members || [];
  const members = opts.forceChats
    ? rawMembers
    : rawMembers.filter((mb) =>
        rememberFP(
          `mb:${mb.chat_key}|${mb.telegram_id || mb.full_name || ""}|${mb.role || ""}|${mb.status_text || ""}|${mb.avatar_url || mb.avatar_data || ""}`,
        ),
      );
  const activeWatermarks = opts.watermarks || knownServerWatermarks;
  const messages = opts.skipMessages
    ? []
    : batch.messages.filter((m) => {
        // During Autopilot watermarked delta sync, skip messages already in server DB.
        // During passive browsing, allow rich metadata upgrades (images, reactions, checkmarks, quotes) via fingerprint dedup!
        if (opts.watermarks && m.message_uid) {
          const wm = activeWatermarks[m.chat_key];
          if (isMessageAlreadyStored(m.message_uid, wm, Boolean(opts.isForumTopic))) {
            return false;
          }
        }
        return rememberFP(
          `m:${m.chat_key}|${m.message_uid || ""}|${m.topic_name || ""}|${m.sender_name || ""}|${m.reply_sender || ""}|${m.media_thumb_url || m.media_thumb_data ? "img" : ""}|${m.link_preview_title || ""}|${m.reactions || ""}|${m.delivery_status || ""}|${m.body.slice(0, 120)}`,
        );
      });
  return { contacts, chats, topics, members, messages };
}

function isVisibleEl(el: Element | null): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden) return false;
  const style = window.getComputedStyle(htmlEl);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = htmlEl.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function detectTelegramBlockedDOM(): string | null {
  const hasChatList = Boolean(
    document.querySelector("a.chatlist-chat, li.chatlist-chat, .ListItem.Chat, .chat-list .ListItem"),
  );
  if (!hasChatList) {
    const authEl = document.querySelector(
      "#auth-pages .page-signQR, #auth-pages .page-sign, #auth-pages .page-password, #auth-qr-form, #auth-phone-number-form, #auth-code-form, #auth-password-form",
    );
    if (isVisibleEl(authEl)) {
      return "Circuit breaker: Telegram Web login screen detected (sign in to continue).";
    }
  }

  const toasts = Array.from(document.querySelectorAll(".toast, .Notification, .popup-description, .alert"));
  for (const toast of toasts) {
    if (!isVisibleEl(toast)) continue;
    const txt = (toast.textContent || "").trim();
    if (/FLOOD_WAIT|too many requests|troppi tentativi/i.test(txt)) {
      return `Circuit breaker: Telegram rate limit detected (${txt.slice(0, 80)})`;
    }
  }
  return null;
}

interface ScanOptions {
  forceAll?: boolean;
  forceChats?: boolean;
  skipMessages?: boolean;
  watermarks?: Record<string, ChatWatermark>;
  isForumTopic?: boolean;
  hint?: ExtractDOMHint;
}

interface ScanOutcome {
  variant: string;
  messagesVisible: number;
  newMessagesSent: number;
  capturedMsgUids: string[];
  chatsVisible: number;
  freshEntities: number;
  blockedReason: string | null;
}

function runPassiveScan(optsOrForce: boolean | ScanOptions = false): ScanOutcome {
  const opts: ScanOptions = typeof optsOrForce === "boolean" ? { forceAll: optsOrForce } : optsOrForce;
  const variant = detectTelegramVariant(location.href);
  diag.variant = variant;
  const blockedReason = detectTelegramBlockedDOM();
  if (blockedReason && /rate limit|FLOOD_WAIT/i.test(blockedReason)) {
    try {
      chrome.runtime.sendMessage({ type: "WIRE_RATE_LIMIT", reason: blockedReason }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // ignore
    }
  }
  if (!enabled) {
    return {
      variant,
      messagesVisible: 0,
      newMessagesSent: 0,
      capturedMsgUids: [],
      chatsVisible: 0,
      freshEntities: 0,
      blockedReason,
    };
  }
  try {
    const raw = extractTelegramFromDOM(document, location.href, Date.now(), opts.hint);
    diag.scans += 1;
    diag.lastScanAt = new Date().toISOString();

    const toSend = opts.forceAll
      ? {
          contacts: raw.contacts,
          chats: raw.chats,
          topics: raw.topics || [],
          members: raw.members || [],
          messages: opts.skipMessages ? [] : raw.messages,
        }
      : filterNew(raw, {
          forceChats: opts.forceChats,
          skipMessages: opts.skipMessages,
          watermarks: opts.watermarks,
          isForumTopic: opts.isForumTopic,
        });
    const sendCount = countStructuredEntities(toSend);
    const capturedMsgUids = toSend.messages.map((m) => m.message_uid || "").filter(Boolean);
    if (sendCount > 0) {
      hydrateSameOriginAvatarsInBatch(toSend);
      if (!opts.forceAll) {
        diag.chatsObserved += toSend.chats.length;
        diag.contactsObserved += toSend.contacts.length;
        diag.messagesObserved += toSend.messages.length;
      }
      diag.batchesSent += 1;

      chrome.runtime.sendMessage(
        {
          type: "WIRE_CAPTURE_BATCH",
          surface: diag.variant,
          pageUrl: location.href,
          capturedAt: new Date().toISOString(),
          structured: toSend,
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    }
    return {
      variant,
      messagesVisible: raw.messages.length,
      newMessagesSent: toSend.messages.length,
      capturedMsgUids,
      chatsVisible: raw.chats.length,
      freshEntities: sendCount,
      blockedReason,
    };
  } catch {
    return {
      variant,
      messagesVisible: 0,
      newMessagesSent: 0,
      capturedMsgUids: [],
      chatsVisible: 0,
      freshEntities: 0,
      blockedReason,
    };
  }
}

function scheduleScan(delayMs = 1200): void {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    scanTimer = null;
    runPassiveScan(false);
  }, delayMs);
}

// --- Opt-in strictly read-only Telegram Web full-chat Autopilot step runner ---

async function sleepCancelable(ms: number, epoch: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return false;
    const chunk = Math.min(200, deadline - Date.now());
    await new Promise((r) => window.setTimeout(r, chunk));
  }
  return autopilotCancelEpoch === epoch;
}

function dispatchReadOnlyClick(target: HTMLElement): void {
  try {
    target.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "nearest" });
  } catch {
    // ignore
  }
  const rect = target.getBoundingClientRect();
  const clientX = Math.round(rect.left + rect.width / 2);
  const clientY = Math.round(rect.top + rect.height / 2);
  const common: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  };
  if (typeof PointerEvent === "function") {
    target.dispatchEvent(new PointerEvent("pointerdown", { ...common, pointerId: 1, pointerType: "mouse", buttons: 1 }));
  }
  target.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
  if (typeof PointerEvent === "function") {
    target.dispatchEvent(new PointerEvent("pointerup", { ...common, pointerId: 1, pointerType: "mouse", buttons: 0 }));
  }
  target.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
  target.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
}

function findScrollableAncestor(el: HTMLElement | null, stopAt?: HTMLElement | null): HTMLElement | null {
  let cur = el;
  while (cur && cur !== stopAt && cur !== document.body) {
    if (cur.scrollHeight > cur.clientHeight + 20) {
      const style = window.getComputedStyle(cur);
      if (style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay") {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function findChatListScroller(): HTMLElement | null {
  const firstRow = document.querySelector<HTMLElement>(
    "#LeftColumn .ListItem.Chat, .chat-list .ListItem.Chat, #column-left .chatlist-chat, a.chatlist-chat",
  );
  if (firstRow) {
    const scroller = findScrollableAncestor(firstRow.parentElement);
    if (scroller) return scroller;
  }
  return (
    document.querySelector<HTMLElement>("#LeftColumn .chat-list.custom-scroll") ||
    document.querySelector<HTMLElement>("#LeftColumn .chat-list") ||
    document.querySelector<HTMLElement>("#column-left .scrollable-y") ||
    null
  );
}

function findMessageScroller(): HTMLElement | null {
  const activeScope = document.querySelector<HTMLElement>(".chat.active, #MiddleColumn");
  if (!activeScope) return null;

  const firstMsg = activeScope.querySelector<HTMLElement>(".Message[data-message-id], .bubble[data-mid]");
  if (firstMsg) {
    const scroller = findScrollableAncestor(firstMsg.parentElement, activeScope);
    if (scroller) return scroller;
  }

  return (
    activeScope.querySelector<HTMLElement>(".MessageList.custom-scroll, .MessageList, .bubbles .scrollable-y, .bubbles") ||
    null
  );
}

async function ensureMessageScrollerAtBottom(epoch: number): Promise<boolean> {
  const scroller = findMessageScroller();
  if (!scroller) return true;
  const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (distFromBottom > 120) {
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return sleepCancelable(300, epoch);
  }
  return true;
}

function inspectActiveThreadMessages(
  fallbackChatKey: string,
  hint?: ExtractDOMHint,
): {
  effectiveChatKey: string;
  visibleMsgUids: string[];
  totalVisible: number;
} {
  const raw = extractTelegramFromDOM(document, location.href, Date.now(), hint);
  const hashKey = extractChatKeyFromHash(location.href).chatKey;
  const effectiveChatKey = hint?.activeChatKey || raw.messages[0]?.chat_key || hashKey || fallbackChatKey;
  const threadMsgs = raw.messages.filter((m) => !effectiveChatKey || m.chat_key === effectiveChatKey);
  const visibleMsgUids = threadMsgs.map((m) => (m.message_uid || "").trim()).filter(Boolean);
  return {
    effectiveChatKey,
    visibleMsgUids,
    totalVisible: threadMsgs.length,
  };
}

function findForumCloseButton(forumPanel: HTMLElement | null): HTMLElement | null {
  if (!forumPanel) return null;
  const explicit =
    forumPanel.querySelector<HTMLElement>('button[aria-label*="Close" i]') ||
    forumPanel.querySelector<HTMLElement>('button[aria-label*="Back" i]') ||
    forumPanel.querySelector<HTMLElement>('button[aria-label*="Chiudi" i]') ||
    forumPanel.querySelector<HTMLElement>('button[title*="Close" i]') ||
    forumPanel.querySelector<HTMLElement>('button[title*="Back" i]') ||
    forumPanel.querySelector<HTMLElement>(".sidebar-close-button");
  if (explicit) return explicit;

  const closeIcon = forumPanel.querySelector<HTMLElement>(".icon-close, .icon-arrow-left, .tgico-close");
  if (closeIcon) {
    const btn = closeIcon.closest<HTMLElement>("button");
    if (btn) return btn;
  }

  // Fallback: first visible button in the ForumPanel top header (to the left of the group title).
  const buttons = Array.from(forumPanel.querySelectorAll<HTMLElement>("button")).filter(
    (b) => isVisibleEl(b) && !b.closest(".ListItem"),
  );
  return buttons[0] || null;
}

async function captureGroupMembersFromRightDrawer(
  epoch: number,
  chatKey: string,
  chatTitle: string,
  chatType: "group" | "channel",
  triggerEl: HTMLElement | null,
  keepOpen = false,
): Promise<boolean> {
  const findRightDrawer = () =>
    document.querySelector<HTMLElement>("#RightColumn, .sidebar-right");

  let drawer = findRightDrawer();
  let openedByUs = false;
  if (!drawer || !isVisibleEl(drawer)) {
    if (!triggerEl) return true;
    dispatchReadOnlyClick(triggerEl);
    openedByUs = true;
    if (!(await sleepCancelable(900, epoch))) return false;
    drawer = findRightDrawer();
  }
  if (!drawer || !isVisibleEl(drawer)) return true;

  // Click the "Members" tab inside the right drawer if present.
  const tabs = Array.from(drawer.querySelectorAll<HTMLElement>('[role="tab"], .Tab, button'));
  const membersTab = tabs.find((t) => /^\s*(members|membri|subscribers|iscritti)\s*$/i.test(t.textContent || ""));
  if (membersTab) {
    dispatchReadOnlyClick(membersTab);
    if (!(await sleepCancelable(600, epoch))) return false;
  }

  const hint: ExtractDOMHint = {
    activeChatKey: chatKey,
    activeChatTitle: chatTitle,
    activeChatType: chatType,
  };
  runPassiveScan({ forceChats: true, skipMessages: true, hint });

  const firstMember = drawer.querySelector<HTMLElement>(".ListItem, li.chatlist-chat");
  const scroller =
    findScrollableAncestor(firstMember?.parentElement || null, drawer) ||
    drawer.querySelector<HTMLElement>(".custom-scroll, .scrollable-y");

  if (scroller) {
    for (let step = 0; step < 12; step++) {
      if (autopilotCancelEpoch !== epoch) return false;
      const beforeTop = scroller.scrollTop;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (beforeTop >= maxTop - 8) break;
      scroller.scrollTop = Math.min(maxTop, beforeTop + Math.max(320, Math.floor(scroller.clientHeight * 0.8)));
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      if (!(await sleepCancelable(450, epoch))) return false;
      runPassiveScan({ skipMessages: true, hint });
      if (scroller.scrollTop <= beforeTop + 2) break;
    }
  }

  if (openedByUs && !keepOpen) {
    const closeBtn =
      drawer.querySelector<HTMLElement>(
        'button[aria-label*="Close" i], button[aria-label*="Chiudi" i], button[title*="Close" i], .sidebar-close-button',
      ) ||
      drawer.querySelector<HTMLElement>(".icon-close, .tgico-close")?.closest<HTMLElement>("button") ||
      null;
    if (closeBtn) {
      dispatchReadOnlyClick(closeBtn);
      if (!(await sleepCancelable(400, epoch))) return false;
    }
  }
  return true;
}

async function closeForumPanelCleanly(forumPanel: HTMLElement | null, epoch: number): Promise<boolean> {
  if (!forumPanel) return true;
  const closeBtn = findForumCloseButton(forumPanel);
  if (closeBtn) {
    dispatchReadOnlyClick(closeBtn);
    if (!(await sleepCancelable(500, epoch))) return false;
  }
  const stillOpen = findOpenForumPanel(document) as HTMLElement | null;
  if (stillOpen) {
    const retryBtn = findForumCloseButton(stillOpen);
    if (retryBtn) {
      dispatchReadOnlyClick(retryBtn);
      if (!(await sleepCancelable(450, epoch))) return false;
    } else {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (!(await sleepCancelable(400, epoch))) return false;
    }
  }
  return true;
}

function rowMatchesSelectedKinds(row: SidebarChatRow, kinds: AutopilotStepRequest["kinds"]): boolean {
  if (row.chatType === "group") return Boolean(kinds.groups);
  if (row.chatType === "channel") return Boolean(kinds.channels);
  return Boolean(kinds.dms || kinds.contacts);
}

async function scrollUpForHistory(
  scrollSteps: number,
  epoch: number,
  activeChatKey: string,
  watermark: ChatWatermark | undefined,
  isForumTopic: boolean,
  hint?: ExtractDOMHint,
): Promise<{
  scrollRounds: number;
  maxMessages: number;
  newMessagesSent: number;
  capturedMsgUids: string[];
  stoppedAtWatermark: boolean;
  blockedReason?: string;
  canceled?: boolean;
}> {
  let maxMessages = 0;
  let scrollRounds = 0;
  let newMessagesSent = 0;
  let stoppedAtWatermark = false;
  const capturedSet = new Set<string>();
  const scroller = findMessageScroller();
  if (!scroller || scrollSteps <= 0) {
    return {
      scrollRounds: 0,
      maxMessages: 0,
      newMessagesSent: 0,
      capturedMsgUids: [],
      stoppedAtWatermark: false,
    };
  }

  const wmMap = watermark && activeChatKey ? { [activeChatKey]: watermark } : undefined;
  let stalledAtTop = 0;
  for (let i = 0; i < scrollSteps; i++) {
    if (autopilotCancelEpoch !== epoch) {
      return {
        scrollRounds,
        maxMessages,
        newMessagesSent,
        capturedMsgUids: Array.from(capturedSet),
        stoppedAtWatermark,
        canceled: true,
      };
    }
    const blocked = detectTelegramBlockedDOM();
    if (blocked) {
      return {
        scrollRounds,
        maxMessages,
        newMessagesSent,
        capturedMsgUids: Array.from(capturedSet),
        stoppedAtWatermark,
        blockedReason: blocked,
      };
    }

    const activeScope = document.querySelector(".chat.active, #MiddleColumn") || document;
    const prevFirst = activeScope.querySelector(".Message[data-message-id], .bubble[data-mid]");
    const prevFirstId = prevFirst?.getAttribute("data-message-id") || prevFirst?.getAttribute("data-mid") || "";
    const prevHeight = scroller.scrollHeight;

    const delta = Math.max(520, Math.floor(scroller.clientHeight * 0.85));
    scroller.scrollTop = Math.max(0, scroller.scrollTop - delta);
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    scrollRounds += 1;

    if (!(await sleepCancelable(700, epoch))) {
      return {
        scrollRounds,
        maxMessages,
        newMessagesSent,
        capturedMsgUids: Array.from(capturedSet),
        stoppedAtWatermark,
        canceled: true,
      };
    }

    const threadState = inspectActiveThreadMessages(activeChatKey, hint);
    const evalRes = evaluateVisibleMessagesAgainstWatermark(
      threadState.visibleMsgUids,
      watermark,
      isForumTopic,
    );

    const scan = runPassiveScan({
      watermarks: wmMap,
      isForumTopic,
      hint,
    });
    if (scan.blockedReason) {
      return {
        scrollRounds,
        maxMessages,
        newMessagesSent,
        capturedMsgUids: Array.from(capturedSet),
        stoppedAtWatermark,
        blockedReason: scan.blockedReason,
      };
    }
    if (scan.messagesVisible > maxMessages) maxMessages = scan.messagesVisible;
    newMessagesSent += scan.newMessagesSent;
    for (const u of scan.capturedMsgUids) capturedSet.add(u);

    // Stop scrolling immediately as soon as we overlap with already-stored history!
    if (watermark && watermark.message_count > 0 && evalRes.knownOverlap) {
      stoppedAtWatermark = true;
      break;
    }

    const nextFirst = activeScope.querySelector(".Message[data-message-id], .bubble[data-mid]");
    const nextFirstId = nextFirst?.getAttribute("data-message-id") || nextFirst?.getAttribute("data-mid") || "";
    const nextHeight = scroller.scrollHeight;
    if (scroller.scrollTop <= 4 && nextFirstId === prevFirstId && nextHeight === prevHeight) {
      stalledAtTop += 1;
      if (stalledAtTop >= 2) break;
    } else {
      stalledAtTop = 0;
    }
  }

  return {
    scrollRounds,
    maxMessages,
    newMessagesSent,
    capturedMsgUids: Array.from(capturedSet),
    stoppedAtWatermark,
  };
}

async function runTelegramAutopilotStep(
  req: AutopilotStepRequest,
  epoch: number,
): Promise<AutopilotStepResult> {
  const blocked = detectTelegramBlockedDOM();
  if (blocked) {
    return { ok: false, blockedReason: blocked };
  }

  const watermarks: Record<string, ChatWatermark> = req.chatWatermarks || {};
  knownServerWatermarks = { ...watermarks };
  const localSynced = req.localSynced || {};
  const hasAnyServerWatermarks = Object.keys(watermarks).length > 0;
  const skipUnchanged = req.skipUnchanged !== false;

  // If a ForumPanel is left open from a previous chat, close it first to return to the chat list.
  const openForum = findOpenForumPanel(document) as HTMLElement | null;
  if (openForum && isVisibleEl(openForum)) {
    if (!(await closeForumPanelCleanly(openForum, epoch))) return { ok: false, canceled: true };
  }

  const scroller = findChatListScroller();
  if (req.resetSidebarTop && scroller && scroller.scrollTop > 0) {
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
  }

  const attempted = new Set<string>(req.attemptedKeys || []);
  const skippedSidebarKeys: string[] = [];
  let chosen: SidebarChatRow | null = null;
  let skippedUnread = 0;

  // Walk visible sidebar rows and scroll down to discover every chat in reverse chronological order.
  for (let scrollTry = 0; scrollTry < 80; scrollTry++) {
    if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    const midBlocked = detectTelegramBlockedDOM();
    if (midBlocked) return { ok: false, blockedReason: midBlocked };

    // Always sync visible sidebar rows (list_order, is_pinned, avatars, previews) without duplicating messages.
    runPassiveScan({
      forceChats: scrollTry === 0 && Boolean(req.resetSidebarTop),
      skipMessages: true,
      watermarks,
    });

    const rows = inspectSidebarRows(document);
    skippedUnread = rows.filter((r) => req.skipUnread && r.isUnread).length;
    for (const r of rows) {
      if (!r.chatKey || attempted.has(r.chatKey)) continue;
      if (!rowMatchesSelectedKinds(r, req.kinds)) continue;
      if (req.skipUnread && r.isUnread) continue;

      // Level 1 fast-skip: unchanged already-synced chat -> skip right from sidebar without clicking!
      if (
        canFastSkipSidebarChat(
          r,
          watermarks[r.chatKey],
          localSynced[r.chatKey],
          hasAnyServerWatermarks,
          skipUnchanged,
        )
      ) {
        attempted.add(r.chatKey);
        skippedSidebarKeys.push(r.chatKey);
        continue;
      }

      chosen = r;
      break;
    }
    if (chosen) break;

    if (!scroller) break;
    const beforeTop = scroller.scrollTop;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (beforeTop >= maxTop - 8) {
      break;
    }
    const stepPx = Math.max(320, Math.floor(scroller.clientHeight * 0.75));
    scroller.scrollTop = Math.min(maxTop, beforeTop + stepPx);
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(500, epoch))) return { ok: false, canceled: true };
    if (scroller.scrollTop <= beforeTop + 2) {
      break;
    }
  }

  if (!chosen) {
    // Scroll back to top neatly when finished.
    if (scroller && scroller.scrollTop > 0) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
    return { ok: true, exhausted: true, skippedSidebarKeys, skippedUnread };
  }

  const sidebarSignature = buildSidebarSignature(chosen.preview, chosen.lastMessageAt);
  const sidebarSnapshot = extractSidebarSnapshot(
    chosen.preview,
    chosen.lastMessageAt,
    chosen.lastMessagePrecision,
  );

  // Click the chosen chat row in read-only mode.
  const rowEl = chosen.element as HTMLElement;
  const clickTarget =
    rowEl.querySelector<HTMLElement>("a.ListItem-button, .ListItem-button, a.chatlist-chat") || rowEl;
  dispatchReadOnlyClick(clickTarget);

  if (!(await sleepCancelable(req.settleMs, epoch))) {
    return { ok: false, canceled: true };
  }

  const postClickBlocked = detectTelegramBlockedDOM();
  if (postClickBlocked) {
    return { ok: false, blockedReason: postClickBlocked };
  }

  let totalMessages = 0;
  let totalNewMessagesSent = 0;
  let topicsVisited = 0;
  let topicsSkipped = 0;
  let totalScrollRounds = 0;
  let effectiveChatKey = chosen.chatKey;
  let latestMsgUid = "";
  const allCapturedUids = new Set<string>();

  const forumPanel = findOpenForumPanel(document) as HTMLElement | null;
  if (forumPanel && isVisibleEl(forumPanel)) {
    // Capture the Forum supergroup metadata first (members, group type, peer ID).
    const forumTitleEl = forumPanel.querySelector(".ChatInfo .fullName, .ChatInfo h3, .header .title, h3");
    const forumTitle = (forumTitleEl?.textContent || "").replace(/\s+/g, " ").trim() || chosen.title;
    const initialHashKey = extractChatKeyFromHash(location.href).chatKey;
    if (chosen.chatKey.startsWith("tg:-")) {
      effectiveChatKey = chosen.chatKey;
    } else if (initialHashKey.startsWith("tg:-")) {
      effectiveChatKey = initialHashKey;
    }

    runPassiveScan({
      forceChats: true,
      skipMessages: true,
      watermarks,
      hint: {
        activeChatKey: effectiveChatKey,
        activeChatTitle: forumTitle,
        activeChatType: chosen.chatType === "channel" ? "channel" : "group",
      },
    });

    const prevWm = watermarks[effectiveChatKey] || watermarks[chosen.chatKey];
    let workingWm: ChatWatermark | undefined = prevWm
      ? { ...prevWm, known_msg_uids: [...(prevWm.known_msg_uids || [])] }
      : undefined;

    const visitedTopicKeys = new Set<string>();
    const MAX_TOPICS = 20;
    const topicScroller = findScrollableAncestor(
      (findForumTopicRows(forumPanel)[0] as HTMLElement | undefined)?.parentElement || null,
      forumPanel,
    );

    for (let pass = 0; pass < 8 && visitedTopicKeys.size < MAX_TOPICS; pass++) {
      if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
      const activeForumPanel = (findOpenForumPanel(document) as HTMLElement | null) || forumPanel;
      const topicRows = findForumTopicRows(activeForumPanel) as HTMLElement[];
      let clickedInPass = false;

      for (const topicRow of topicRows) {
        if (visitedTopicKeys.size >= MAX_TOPICS) break;
        if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };

        const topicTitle = extractTopicRowTitle(topicRow);
        const topicHref =
          topicRow.getAttribute("href") || topicRow.querySelector("a[href]")?.getAttribute("href") || "";
        const topicKey = topicHref || topicTitle || `topic-${visitedTopicKeys.size}`;
        if (visitedTopicKeys.has(topicKey)) continue;
        visitedTopicKeys.add(topicKey);

        if (req.skipUnread && isTopicRowUnread(topicRow)) {
          continue;
        }

        clickedInPass = true;
        const topicClick =
          topicRow.querySelector<HTMLElement>('a.ListItem-button, .ListItem-button, [role="button"]') || topicRow;
        dispatchReadOnlyClick(topicClick);
        if (!(await sleepCancelable(Math.min(1500, req.settleMs), epoch))) {
          return { ok: false, canceled: true };
        }
        if (!(await ensureMessageScrollerAtBottom(epoch))) return { ok: false, canceled: true };

        const topicHash = extractChatKeyFromHash(location.href);
        if (topicHash.chatKey.startsWith("tg:-")) {
          effectiveChatKey = topicHash.chatKey;
        }

        const forumHint: ExtractDOMHint = {
          activeChatKey: effectiveChatKey,
          activeChatTitle: forumTitle,
          activeChatType: chosen.chatType === "channel" ? "channel" : "group",
          activeTopicName: topicTitle || undefined,
        };

        let thread = inspectActiveThreadMessages(effectiveChatKey, forumHint);
        if (thread.totalVisible === 0) {
          // Give MTProto one extra moment if the topic is still loading from Telegram servers.
          if (!(await sleepCancelable(1200, epoch))) return { ok: false, canceled: true };
          if (!(await ensureMessageScrollerAtBottom(epoch))) return { ok: false, canceled: true };
          thread = inspectActiveThreadMessages(effectiveChatKey, forumHint);
        }

        const effectiveTopicWm = skipUnchanged ? workingWm : undefined;
        const decision = evaluateVisibleMessagesAgainstWatermark(thread.visibleMsgUids, effectiveTopicWm, true);
        if (decision.latestVisibleUid && !latestMsgUid) {
          latestMsgUid = decision.latestVisibleUid;
        }

        if (skipUnchanged && decision.action === "skip") {
          // Latest message of this Forum topic is already stored -> skip!
          topicsSkipped += 1;
          totalMessages += thread.totalVisible;
          continue;
        }

        const wmOverride = effectiveTopicWm ? { [effectiveChatKey]: effectiveTopicWm } : {};
        const scan = runPassiveScan({ watermarks: wmOverride, isForumTopic: true, hint: forumHint });
        if (scan.blockedReason) return { ok: false, blockedReason: scan.blockedReason };
        totalMessages += scan.messagesVisible;
        totalNewMessagesSent += scan.newMessagesSent;
        for (const u of scan.capturedMsgUids) allCapturedUids.add(u);
        topicsVisited += 1;

        if (!(skipUnchanged && decision.action === "delta" && decision.knownOverlap)) {
          const hist = await scrollUpForHistory(
            Math.min(4, req.scrollSteps),
            epoch,
            effectiveChatKey,
            effectiveTopicWm,
            true,
            forumHint,
          );
          if (hist.canceled) return { ok: false, canceled: true };
          if (hist.blockedReason) return { ok: false, blockedReason: hist.blockedReason };
          totalScrollRounds += hist.scrollRounds;
          totalMessages = Math.max(totalMessages, hist.maxMessages);
          totalNewMessagesSent += hist.newMessagesSent;
          for (const u of hist.capturedMsgUids) allCapturedUids.add(u);
        }

        workingWm = mergeChatWatermark(
          workingWm,
          Array.from(allCapturedUids),
          decision.latestVisibleUid,
        );
        if (workingWm.latest_msg_uid) latestMsgUid = workingWm.latest_msg_uid;
      }

      if (!topicScroller || !clickedInPass) break;
      const beforeTop = topicScroller.scrollTop;
      const maxTop = Math.max(0, topicScroller.scrollHeight - topicScroller.clientHeight);
      if (beforeTop >= maxTop - 8) break;
      topicScroller.scrollTop = Math.min(maxTop, beforeTop + Math.max(260, Math.floor(topicScroller.clientHeight * 0.75)));
      topicScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
      if (topicScroller.scrollTop <= beforeTop + 2) break;
    }

    // Also capture the full Forum member roster + avatars from the Group Info right drawer.
    if (req.kinds.groups || req.kinds.contacts) {
      const forumHeaderTrigger =
        forumPanel.querySelector<HTMLElement>(".ChatInfo") ||
        document.querySelector<HTMLElement>("#MiddleColumn .MiddleHeader .ChatInfo");
      const okDrawer = await captureGroupMembersFromRightDrawer(
        epoch,
        effectiveChatKey,
        forumTitle,
        chosen.chatType === "channel" ? "channel" : "group",
        forumHeaderTrigger,
      );
      if (!okDrawer) return { ok: false, canceled: true };
    }

    // Close ForumPanel to return cleanly to the main chat list.
    await closeForumPanelCleanly((findOpenForumPanel(document) as HTMLElement | null) || forumPanel, epoch);

    const action: AutopilotStepResult["action"] =
      totalNewMessagesSent === 0 && topicsSkipped > 0 && topicsVisited === 0
        ? "skipped"
        : prevWm && prevWm.message_count > 0
          ? "delta"
          : "synced";

    return {
      ok: true,
      action,
      skipReason: action === "skipped" ? "latest_known" : undefined,
      visitedKey: chosen.chatKey,
      effectiveChatKey,
      visitedLabel: chosen.title.slice(0, 48),
      chatType: chosen.chatType,
      skippedSidebarKeys,
      sidebarSignature,
      sidebarSnapshot,
      latestMsgUid,
      capturedMsgUids: Array.from(allCapturedUids),
      messagesExtracted: totalMessages,
      newMessagesSent: totalNewMessagesSent,
      topicsVisited,
      topicsSkipped,
      scrollRounds: totalScrollRounds,
      skippedUnread,
    };
  }

  // Regular DM / Group / Channel / Saved chat.
  if (!(await ensureMessageScrollerAtBottom(epoch))) return { ok: false, canceled: true };

  let thread = inspectActiveThreadMessages(chosen.chatKey);
  if (thread.totalVisible === 0) {
    // Give MTProto one extra moment if the thread is still fetching from Telegram servers.
    if (!(await sleepCancelable(1400, epoch))) return { ok: false, canceled: true };
    if (!(await ensureMessageScrollerAtBottom(epoch))) return { ok: false, canceled: true };
    thread = inspectActiveThreadMessages(chosen.chatKey);
  }

  effectiveChatKey = thread.effectiveChatKey || chosen.chatKey;
  const wm = watermarks[effectiveChatKey] || watermarks[chosen.chatKey];
  const activeWm = skipUnchanged ? wm : undefined;
  const decision = evaluateVisibleMessagesAgainstWatermark(thread.visibleMsgUids, activeWm, false);
  latestMsgUid = decision.latestVisibleUid || wm?.latest_msg_uid || "";

  // Level 2 skip: newest message in this chat is ALREADY in Wire!
  if (skipUnchanged && decision.action === "skip") {
    // Keep chat metadata fresh if changed, without re-sending any messages.
    runPassiveScan({ skipMessages: true, watermarks });
    return {
      ok: true,
      action: "skipped",
      skipReason: "latest_known",
      visitedKey: chosen.chatKey,
      effectiveChatKey,
      visitedLabel: chosen.title.slice(0, 48),
      chatType: chosen.chatType,
      skippedSidebarKeys,
      sidebarSignature,
      sidebarSnapshot,
      latestMsgUid,
      capturedMsgUids: [],
      messagesExtracted: thread.totalVisible,
      newMessagesSent: 0,
      topicsVisited: 0,
      topicsSkipped: 0,
      scrollRounds: 0,
      skippedUnread,
    };
  }

  // "delta" or "full": send ONLY messages not already stored in Wire.
  const wmOverride = activeWm ? { [effectiveChatKey]: activeWm } : {};
  const scan = runPassiveScan({ forceChats: true, watermarks: wmOverride, isForumTopic: false });
  if (scan.blockedReason) return { ok: false, blockedReason: scan.blockedReason };
  totalMessages = Math.max(thread.totalVisible, scan.messagesVisible);
  totalNewMessagesSent += scan.newMessagesSent;
  for (const u of scan.capturedMsgUids) allCapturedUids.add(u);

  // If this is a delta and we ALREADY see the overlap with stored history on screen 1,
  // skip scrolling upward completely!
  if (!(skipUnchanged && decision.action === "delta" && decision.knownOverlap)) {
    const hist = await scrollUpForHistory(req.scrollSteps, epoch, effectiveChatKey, activeWm, false);
    if (hist.canceled) return { ok: false, canceled: true };
    if (hist.blockedReason) return { ok: false, blockedReason: hist.blockedReason };
    totalScrollRounds = hist.scrollRounds;
    totalMessages = Math.max(totalMessages, hist.maxMessages);
    totalNewMessagesSent += hist.newMessagesSent;
    for (const u of hist.capturedMsgUids) allCapturedUids.add(u);
  }

  // For regular groups, also capture the member roster + avatars from Group Info right drawer.
  if (chosen.chatType === "group" && (req.kinds.groups || req.kinds.contacts)) {
    const headerTrigger = document.querySelector<HTMLElement>(
      "#MiddleColumn .MiddleHeader .ChatInfo, .chat.active .chat-info-container",
    );
    const okDrawer = await captureGroupMembersFromRightDrawer(
      epoch,
      effectiveChatKey,
      chosen.title,
      "group",
      headerTrigger,
    );
    if (!okDrawer) return { ok: false, canceled: true };
  }

  return {
    ok: true,
    action: decision.action === "delta" ? "delta" : "synced",
    visitedKey: chosen.chatKey,
    effectiveChatKey,
    visitedLabel: chosen.title.slice(0, 48),
    chatType: chosen.chatType,
    skippedSidebarKeys,
    sidebarSignature,
    sidebarSnapshot,
    latestMsgUid,
    capturedMsgUids: Array.from(allCapturedUids),
    messagesExtracted: totalMessages,
    newMessagesSent: totalNewMessagesSent,
    topicsVisited: 0,
    topicsSkipped: 0,
    scrollRounds: totalScrollRounds,
    skippedUnread,
  };
}

interface TargetedSyncRequest {
  id: string;
  kind: "chat" | "topic" | "members" | "contact" | "overview";
  chatKey?: string;
  topicId?: string;
  telegramUrl: string;
}

interface TargetedSyncResult {
  ok: boolean;
  summary: string;
  messagesCaptured: number;
  chatsCaptured: number;
  error?: string;
  blockedReason?: string;
}

async function runTargetedSync(req: TargetedSyncRequest, epoch: number): Promise<TargetedSyncResult> {
  // 1. Wait for Telegram Web app shell to mount (handles brand-new tabs too).
  let mounted = false;
  for (let i = 0; i < 28; i++) {
    if (autopilotCancelEpoch !== epoch) {
      return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
    }
    const blocked = detectTelegramBlockedDOM();
    if (blocked) {
      return { ok: false, summary: blocked, messagesCaptured: 0, chatsCaptured: 0, blockedReason: blocked };
    }
    const hasShell = Boolean(
      document.querySelector(
        "a.chatlist-chat, li.chatlist-chat, .ListItem.Chat, #MiddleColumn .Message, .chat.active .bubble",
      ),
    );
    if (hasShell) {
      mounted = true;
      break;
    }
    if (!(await sleepCancelable(350, epoch))) {
      return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
    }
  }
  if (!mounted) {
    return {
      ok: false,
      summary: "Telegram Web did not finish loading.",
      messagesCaptured: 0,
      chatsCaptured: 0,
      error: "Telegram Web did not finish loading.",
    };
  }

  // 2. Navigate SPA hash inside Telegram Web if this tab isn't already on the target hash.
  let targetHash = "";
  try {
    targetHash = new URL(req.telegramUrl).hash || "";
  } catch {
    targetHash = "";
  }
  if (targetHash && req.kind !== "overview" && location.hash !== targetHash) {
    location.hash = targetHash;
    if (!(await sleepCancelable(1200, epoch))) {
      return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
    }
  }

  // 3. If a Forum topic ID was requested and ForumPanel is open, ensure that topic is opened.
  if (req.topicId) {
    const forumPanel = findOpenForumPanel(document) as HTMLElement | null;
    if (forumPanel && isVisibleEl(forumPanel)) {
      const topicLink = forumPanel.querySelector<HTMLElement>(`a[href*="_${req.topicId}"]`);
      if (topicLink) {
        dispatchReadOnlyClick(topicLink);
        if (!(await sleepCancelable(1000, epoch))) {
          return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
        }
      }
    }
  }

  // 4. Wait briefly for thread messages or forum topics to populate.
  if (req.kind !== "overview") {
    for (let waitTry = 0; waitTry < 10; waitTry++) {
      const hasContent = Boolean(
        document.querySelector(
          "#MiddleColumn .Message[data-message-id], .chat.active .bubble[data-mid]",
        ),
      );
      if (hasContent) break;
      if (!(await sleepCancelable(350, epoch))) {
        return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
      }
    }
  } else {
    if (!(await sleepCancelable(500, epoch))) {
      return { ok: false, summary: "Canceled", messagesCaptured: 0, chatsCaptured: 0, error: "Canceled" };
    }
  }

  const hashInfo = extractChatKeyFromHash(location.href);
  const effectiveChatKey = hashInfo.chatKey || req.chatKey || "";
  const hint: ExtractDOMHint | undefined = effectiveChatKey
    ? { activeChatKey: effectiveChatKey }
    : undefined;

  // 5. Anchor at bottom so the newest messages and media thumbs are decoded in view.
  if (req.kind !== "overview") {
    await ensureMessageScrollerAtBottom(epoch);
    await sleepCancelable(450, epoch);
  }

  // Force a complete rich scan (images, link previews, quotes, reactions, checkmarks, pins, avatars).
  let totalMessages = 0;
  let totalChats = 0;
  const firstScan = runPassiveScan({ forceAll: true, hint });
  if (firstScan.blockedReason) {
    return {
      ok: false,
      summary: firstScan.blockedReason,
      messagesCaptured: 0,
      chatsCaptured: 0,
      blockedReason: firstScan.blockedReason,
    };
  }
  totalMessages = Math.max(totalMessages, firstScan.newMessagesSent, firstScan.messagesVisible);
  totalChats = Math.max(totalChats, firstScan.chatsVisible);

  // 6. For chat/topic/contact, scroll up 2 quick passes to capture recent history, then return to bottom.
  if (req.kind === "chat" || req.kind === "topic" || req.kind === "contact") {
    const scroller = findMessageScroller();
    if (scroller && scroller.scrollTop > 20) {
      for (let step = 0; step < 2; step++) {
        if (autopilotCancelEpoch !== epoch) break;
        const beforeTop = scroller.scrollTop;
        const delta = Math.max(520, Math.floor(scroller.clientHeight * 0.85));
        scroller.scrollTop = Math.max(0, beforeTop - delta);
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        if (!(await sleepCancelable(650, epoch))) break;
        const passScan = runPassiveScan({ forceAll: true, hint });
        totalMessages = Math.max(totalMessages, passScan.messagesVisible);
        if (scroller.scrollTop <= 4 || scroller.scrollTop === beforeTop) break;
      }
      // Return neatly to the latest message at the bottom for the user.
      await ensureMessageScrollerAtBottom(epoch);
    }
  }

  // 7. For group members pages, open the Group Info / Members drawer and capture the roster with avatars.
  if (req.kind === "members") {
    const forumPanel = findOpenForumPanel(document) as HTMLElement | null;
    const headerTrigger =
      (forumPanel && isVisibleEl(forumPanel) ? forumPanel.querySelector<HTMLElement>(".ChatInfo") : null) ||
      document.querySelector<HTMLElement>("#MiddleColumn .MiddleHeader .ChatInfo, .chat.active .chat-info-container");
    const titleEl = document.querySelector("#MiddleColumn .MiddleHeader .fullName, .chat.active .peer-title");
    const chatTitle = (titleEl?.textContent || "").replace(/\s+/g, " ").trim();
    await captureGroupMembersFromRightDrawer(
      epoch,
      effectiveChatKey,
      chatTitle,
      "group",
      headerTrigger,
      true,
    );
    return {
      ok: true,
      summary: "Synced group members & avatars",
      messagesCaptured: totalMessages,
      chatsCaptured: totalChats,
    };
  }

  const summary =
    req.kind === "overview"
      ? `Synced ${totalChats} chats`
      : totalMessages > 0
        ? `Synced ${totalMessages} message${totalMessages === 1 ? "" : "s"}`
        : "Synced chat view";

  return {
    ok: true,
    summary,
    messagesCaptured: totalMessages,
    chatsCaptured: totalChats,
  };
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

let lastActivityPingAt = 0;
function reportUserInteraction(): void {
  const now = Date.now();
  if (now - lastActivityPingAt < 15_000) return;
  lastActivityPingAt = now;
  try {
    chrome.runtime.sendMessage({ type: "WIRE_USER_ACTIVITY" }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // Ignore extension context invalidation after reload.
  }
}

if (window === window.top) {
  window.addEventListener("pointerdown", reportUserInteraction, { passive: true, capture: true });
  window.addEventListener("keydown", reportUserInteraction, { passive: true, capture: true });
  window.addEventListener("wheel", reportUserInteraction, { passive: true, capture: true });
}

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
    const outcome = runPassiveScan({ forceAll: true });
    sendResponse({ ok: true, ...outcome });
    return true;
  }
  if (msg?.type === "WIRE_AUTOPILOT_ABORT") {
    autopilotCancelEpoch += 1;
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "WIRE_SYNC_TARGET" && msg.request) {
    const myEpoch = ++autopilotCancelEpoch;
    autopilotStepActive = true;
    void runTargetedSync(msg.request as TargetedSyncRequest, myEpoch)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          summary: err instanceof Error ? err.message : "Targeted sync failed.",
          messagesCaptured: 0,
          chatsCaptured: 0,
          error: err instanceof Error ? err.message : "Targeted sync failed.",
        } satisfies TargetedSyncResult),
      )
      .finally(() => {
        autopilotStepActive = false;
      });
    return true;
  }
  if (msg?.type === "WIRE_AUTOPILOT_STEP" && msg.request) {
    if (autopilotStepActive) {
      sendResponse({ ok: false, error: "Autopilot step already running in tab." } satisfies AutopilotStepResult);
      return true;
    }
    const myEpoch = ++autopilotCancelEpoch;
    autopilotStepActive = true;
    void runTelegramAutopilotStep(msg.request as AutopilotStepRequest, myEpoch)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Autopilot DOM step failed.",
        } satisfies AutopilotStepResult),
      )
      .finally(() => {
        autopilotStepActive = false;
      });
    return true;
  }
  return false;
});

const observer = new MutationObserver(() => {
  if (!enabled || autopilotStepActive) return;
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
window.addEventListener("hashchange", () => {
  if (!autopilotStepActive) scheduleScan(800);
  try {
    chrome.runtime.sendMessage({ type: "WIRE_TELEGRAM_READY", url: location.href }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore
  }
});
setTimeout(() => {
  try {
    chrome.runtime.sendMessage({ type: "WIRE_TELEGRAM_READY", url: location.href }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore
  }
}, 900);
setInterval(() => {
  if (enabled && !autopilotStepActive && document.visibilityState === "visible") {
    runPassiveScan(false);
  }
}, 15_000);
