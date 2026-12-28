// Strictly passive, read-only DOM extractor for Telegram Web (both Web K /k/ and Web A /a/).
// NEVER mutates the DOM, NEVER triggers clicks/scrolling, and NEVER initiates network requests.

import { extractCleanTextWithEmoji, parseLocaleNumericDate, stripLeakedIconTokens } from "./kit";

export interface StructuredContact {
  telegram_id?: string;
  username?: string;
  full_name?: string;
  phone?: string;
  bio?: string;
  avatar_url?: string;
  avatar_data?: string;
  is_bot?: boolean;
}

export interface StructuredChat {
  chat_key: string;
  chat_type?: "dm" | "group" | "channel" | "saved";
  title?: string;
  username?: string;
  member_count?: number;
  description?: string;
  avatar_url?: string;
  avatar_data?: string;
  list_order?: number;
  is_pinned?: boolean;
  last_message_at?: string;
  last_message_preview?: string;
  last_message_status?: "sent" | "read";
}

export interface StructuredMessage {
  chat_key: string;
  chat_title?: string;
  chat_type?: "dm" | "group" | "channel" | "saved";
  chat_username?: string;
  message_uid?: string;
  topic_name?: string;
  sender_telegram_id?: string;
  sender_username?: string;
  sender_name?: string;
  body: string;
  reply_sender?: string;
  reply_preview?: string;
  forwarded_from?: string;
  media_type?: string;
  media_thumb_url?: string;
  media_thumb_data?: string;
  link_preview_site?: string;
  link_preview_title?: string;
  link_preview_desc?: string;
  link_preview_url?: string;
  reactions?: string;
  delivery_status?: "sent" | "read";
  sent_at?: string;
  sent_precision?: string;
  is_from_me?: boolean;
  source?: string;
}

export interface StructuredTopic {
  chat_key: string;
  chat_title?: string;
  topic_id?: string;
  title: string;
  list_order?: number;
  is_pinned?: boolean;
  last_message_at?: string;
  last_message_preview?: string;
}

export interface StructuredMember {
  chat_key: string;
  chat_title?: string;
  telegram_id?: string;
  username?: string;
  full_name?: string;
  phone?: string;
  bio?: string;
  avatar_url?: string;
  avatar_data?: string;
  role?: string;
  status_text?: string;
  is_bot?: boolean;
}

export interface StructuredBatch {
  contacts: StructuredContact[];
  chats: StructuredChat[];
  topics?: StructuredTopic[];
  members?: StructuredMember[];
  messages: StructuredMessage[];
}

export function countStructuredEntities(b: StructuredBatch): number {
  return (
    b.contacts.length +
    b.chats.length +
    (b.topics?.length || 0) +
    (b.members?.length || 0) +
    b.messages.length
  );
}

function clean(s: string | null | undefined): string {
  return (s || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function getText(el: Element | null | undefined): string {
  if (!el) return "";
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.innerText === "string" && htmlEl.innerText.trim().length > 0) {
    return htmlEl.innerText;
  }
  return el.textContent || "";
}

function matchesSelectorSafe(el: Element, selector: string): boolean {
  if (!selector) return false;
  const maybeMatches = (el as Element & { matches?: (s: string) => boolean }).matches;
  if (typeof maybeMatches === "function") {
    try {
      return maybeMatches.call(el, selector);
    } catch {
      return false;
    }
  }
  const cls = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  for (const part of selector.split(",").map((s) => s.trim())) {
    if (part.startsWith(".") && cls.includes(part.slice(1))) return true;
  }
  return false;
}

/**
 * Extracts text while preserving Telegram Web A's <img class="emoji" alt="🔥">
 * glyphs and skipping excluded subtrees (e.g. .MessageMeta, .Reactions, .EmbeddedMessage).
 */
function extractTextWithEmojis(root: Element | null | undefined, skipSelector = ""): string {
  if (!root) return "";
  const maybeNodes = (root as unknown as { childNodes?: ArrayLike<Node> }).childNodes;
  if (!maybeNodes || maybeNodes.length === 0) {
    return stripLeakedIconTokens(getText(root));
  }
  if (!skipSelector) {
    return extractCleanTextWithEmoji(root)
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue || "");
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (skipSelector && matchesSelectorSafe(el, skipSelector)) return;
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "SVG" || tag === "STYLE" || tag === "SCRIPT" || tag === "NOSCRIPT") {
      return;
    }
    if (tag === "BR") {
      parts.push("\n");
      return;
    }
    if (tag === "IMG") {
      const alt = (el.getAttribute("alt") || "").trim();
      if (alt) parts.push(alt);
      return;
    }
    const children = el.childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i]);
    }
    if (tag === "P" || tag === "DIV") {
      parts.push("\n");
    }
  };
  for (let i = 0; i < maybeNodes.length; i++) {
    walk(maybeNodes[i]);
  }
  return stripLeakedIconTokens(parts.join(""))
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function extractDeliveryStatus(container: Element | null | undefined): "sent" | "read" | undefined {
  if (!container) return undefined;
  const nodes = [container, ...Array.from(container.querySelectorAll("[class]"))];
  let sawSent = false;
  for (const node of nodes) {
    const cls = typeof (node as HTMLElement).className === "string"
      ? (node as HTMLElement).className
      : node.getAttribute("class") || "";
    if (!cls) continue;
    if (/(?:^|[\s_-])(?:icon-message-read|message-read|icon-read|tgico-checks|is-read)(?:$|[\s_-])/i.test(cls)) {
      return "read";
    }
    if (/(?:^|[\s_-])(?:icon-message-succeeded|message-succeeded|icon-check|tgico-check|is-sent)(?:$|[\s_-])/i.test(cls)) {
      sawSent = true;
    }
  }
  return sawSent ? "sent" : undefined;
}

function extractMediaThumbUrl(msgEl: Element): string {
  const candidates = Array.from(
    msgEl.querySelectorAll(
      ".Media img[src], .media-inner img[src], .Album img[src], img.full-media[src], img.media-photo[src], .Photo img[src], .VideoPlayer img[src], .media-video img[src], .WebPage img[src], .webpage img[src], .Sticker img[src]",
    ),
  );
  for (const img of candidates) {
    if (isInsideSelector(img, ".Avatar, .avatar, avatar-element, .Reactions, .reactions, .EmbeddedMessage")) {
      continue;
    }
    const cls = (img.getAttribute("class") || "").toLowerCase();
    if (cls.includes("emoji") || cls.includes("avatar")) continue;
    const src = (img.getAttribute("src") || "").trim();
    if (!src) continue;
    if (src.startsWith("blob:") || /^data:image\/(webp|jpeg|png);base64,/i.test(src)) {
      return src;
    }
  }
  const vid = msgEl.querySelector("video[poster]");
  const poster = (vid?.getAttribute("poster") || "").trim();
  if (poster.startsWith("blob:") || /^data:image\/(webp|jpeg|png);base64,/i.test(poster)) {
    return poster;
  }
  return "";
}

function extractReactionsJSON(msgEl: Element): string {
  const btns = Array.from(
    msgEl.querySelectorAll(
      ".Reactions .ReactionButton, .Reactions .message-reaction, .Reactions button, .reactions .reaction",
    ),
  );
  if (btns.length === 0) return "";
  const out: Array<{ emoji: string; count: number; chosen?: boolean }> = [];
  const seen = new Set<string>();
  for (const btn of btns) {
    const cls = ` ${(btn.getAttribute("class") || "").toLowerCase()} `;
    const chosen = cls.includes(" chosen ") || cls.includes(" is-chosen ") || cls.includes(" active ");

    // Grab emoji from <img alt="..."> first (Web A Apple emoji images), else stripped text.
    const emojiImg = btn.querySelector("img.emoji[alt], img.custom-emoji[alt], img[alt]");
    let emoji = clean(emojiImg?.getAttribute("alt"));
    if (!emoji) {
      const raw = extractTextWithEmojis(
        btn,
        ".Avatar, .avatar, avatar-element, .counter, .ReactionCounter, .reaction-counter, .peers",
      );
      emoji = raw.replace(/[\d\s,.]+/g, "").trim();
    }
    if (!emoji || emoji.length > 16) continue;

    const countEl = btn.querySelector(".counter, .ReactionCounter, .reaction-counter, .count");
    let count = 0;
    const countTxt = clean(getText(countEl) || getText(btn));
    const numMatch = /\b(\d+)\b/.exec(countTxt);
    if (numMatch) {
      count = Number.parseInt(numMatch[1], 10);
    }
    if (!count) {
      const avatarCount = btn.querySelectorAll(".Avatar, .avatar, avatar-element").length;
      count = Math.max(1, avatarCount);
    }
    if (seen.has(emoji)) continue;
    seen.add(emoji);
    out.push(chosen ? { emoji, count, chosen: true } : { emoji, count });
  }
  return out.length > 0 ? JSON.stringify(out) : "";
}

export function detectTelegramVariant(pageUrl: string): "telegram_web_k" | "telegram_web_a" | "telegram_web" {
  try {
    const u = new URL(pageUrl);
    if (u.pathname.startsWith("/k")) return "telegram_web_k";
    if (u.pathname.startsWith("/a")) return "telegram_web_a";
  } catch {
    // ignore
  }
  return "telegram_web";
}

export function extractChatKeyFromHash(pageUrl: string): { chatKey: string; username: string; topicId?: string } {
  try {
    const u = new URL(pageUrl);
    const raw = decodeURIComponent(u.hash.replace(/^#/, "")).trim();
    if (!raw) return { chatKey: "", username: "" };
    // Hash can be "-1001234567890", "-1001234567890_42" (Forum topic), "123456789", "@channelname", or "tg://..."
    const token = raw.split(/[?/&]/)[0].trim();
    if (!token) return { chatKey: "", username: "" };
    const topicMatch = /^(-?\d+)_(\d+)$/.exec(token);
    if (topicMatch) {
      return { chatKey: `tg:${topicMatch[1]}`, username: "", topicId: topicMatch[2] };
    }
    if (/^-?\d+$/.test(token)) {
      return { chatKey: `tg:${token}`, username: "" };
    }
    if (token.startsWith("@") && /^@[A-Za-z0-9_]{3,64}$/.test(token)) {
      const uname = token.slice(1).toLowerCase();
      return { chatKey: `tg:@${uname}`, username: uname };
    }
  } catch {
    // ignore
  }
  return { chatKey: "", username: "" };
}

function parseCompactCount(raw: string): number | undefined {
  const s = clean(raw).replace(/\s+/g, "").toUpperCase();
  if (!s) return undefined;
  const suffixMatch = /^(\d+(?:[.,]\d+)?)([KM])$/.exec(s);
  if (suffixMatch) {
    const num = Number.parseFloat(suffixMatch[1].replace(",", "."));
    if (!Number.isFinite(num)) return undefined;
    const mult = suffixMatch[2] === "M" ? 1_000_000 : 1_000;
    return Math.round(num * mult);
  }
  const digits = s.replace(/[^\d]/g, "");
  if (!digits) return undefined;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) ? n : undefined;
}

export function parseTelegramSubtitle(subtitle: string): {
  chatType?: "dm" | "group" | "channel" | "saved";
  memberCount?: number;
  isBot?: boolean;
} {
  const s = clean(subtitle).toLowerCase();
  if (!s) return {};
  const subMatch = /([\d\s,.]+[km]?)\s*(?:subscribers?|iscritt[oi])/i.exec(s);
  if (subMatch) {
    return { chatType: "channel", memberCount: parseCompactCount(subMatch[1]) };
  }
  if (s === "channel" || s === "public channel" || s === "private channel" || s === "canale") {
    return { chatType: "channel" };
  }
  const memMatch = /([\d\s,.]+[km]?)\s*(?:members?|membri|partecipanti)/i.exec(s);
  if (memMatch) {
    return { chatType: "group", memberCount: parseCompactCount(memMatch[1]) };
  }
  if (s === "group" || s === "supergroup" || s === "gruppo" || /\b\d+\s*topics?\b/i.test(s)) {
    return { chatType: "group" };
  }
  if (s === "bot" || s.includes("monthly users")) {
    return { chatType: "dm", isBot: true };
  }
  if (
    s.includes("last seen") ||
    s.includes("ultimo accesso") ||
    s === "online" ||
    s === "in linea" ||
    s.includes("service notifications") ||
    s.includes("notifiche di servizio")
  ) {
    return { chatType: "dm" };
  }
  return {};
}

export function parseUnixTimestampAttr(raw: string | null | undefined): string {
  if (!raw) return "";
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return "";
  const ms = n < 100_000_000_000 ? n * 1000 : n;
  if (ms < 1356998400000 || ms > 2208988800000) return "";
  return new Date(ms).toISOString();
}

export function parseTelegramDateAnchor(raw: string, nowMs = Date.now()): Date | null {
  const s = clean(raw);
  if (!s || s.length > 36) return null;
  const low = s.toLowerCase();
  const now = new Date(nowMs);

  if (low === "today" || low === "oggi") {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  }
  if (low === "yesterday" || low === "ieri") {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
  }

  // Numeric date (e.g. "15.12.2025", "27/12/2026", "12/07/2026") with anti-future-date guard.
  const numericDate = parseLocaleNumericDate(s, "DMY", now);
  if (numericDate) {
    return new Date(numericDate.getFullYear(), numericDate.getMonth(), numericDate.getDate(), 12, 0, 0, 0);
  }

  // Full date with 4-digit year (e.g. "Dec 12, 2025", "December 8, 2025")
  if (/\d{4}/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      const d = new Date(parsed);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
    }
  }

  // Weekday token ("Mon", "Friday", "Wed", "Lun", "Ven", ...)
  const weekdays: Record<string, number> = {
    sun: 0, sunday: 0, dom: 0, domenica: 0,
    mon: 1, monday: 1, lun: 1, "lunedì": 1, lunedi: 1,
    tue: 2, tuesday: 2, mar: 2, "martedì": 2, martedi: 2,
    wed: 3, wednesday: 3, mer: 3, "mercoledì": 3, mercoledi: 3,
    thu: 4, thursday: 4, gio: 4, "giovedì": 4, giovedi: 4,
    fri: 5, friday: 5, ven: 5, "venerdì": 5, venerdi: 5,
    sat: 6, saturday: 6, sab: 6, sabato: 6,
  };
  const wd = weekdays[low] ?? (s.length <= 4 ? weekdays[low.slice(0, 3)] : undefined);
  if (wd !== undefined) {
    const diff = (now.getDay() - wd + 7) % 7 || 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff, 12, 0, 0, 0);
  }

  // Month + Day without year ("Dec 8", "December 8", "8 Dec", "8 December")
  if (/^(?:[A-Za-z]{3,9}\s+\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9})$/.test(s)) {
    const candidate = Date.parse(`${s} ${now.getFullYear()}`);
    if (Number.isFinite(candidate)) {
      const d = new Date(candidate);
      if (d.getTime() > nowMs + 24 * 3600 * 1000) {
        d.setFullYear(d.getFullYear() - 1);
      }
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
    }
  }
  return null;
}

export function parseTelegramTimeHint(
  raw: string,
  nowMs = Date.now(),
  anchorDate?: Date | null,
): { iso: string; precision: string } {
  const s = clean(raw);
  if (!s) return { iso: "", precision: "" };
  const unix = parseUnixTimestampAttr(s);
  if (unix) return { iso: unix, precision: "exact" };

  // Full date-time string in title attribute (e.g. "27 Dec 2026, 14:22:10" or "2026-12-27 14:22:10")
  if (/\d{4}/.test(s) && /\d{1,2}:\d{2}/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      return { iso: new Date(parsed).toISOString(), precision: "exact" };
    }
  }

  // Time-only token ("14:22" or "2:22 PM") -> anchor to enclosing date group (or today if none).
  const hm = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(s);
  if (hm) {
    let h = Number.parseInt(hm[1], 10);
    const m = Number.parseInt(hm[2], 10);
    const ampm = (hm[3] || "").toUpperCase();
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      const d = anchorDate ? new Date(anchorDate.getTime()) : new Date(nowMs);
      d.setHours(h, m, 0, 0);
      return { iso: d.toISOString(), precision: anchorDate ? "date_minute" : "minute" };
    }
  }

  const dayOnly = parseTelegramDateAnchor(s, nowMs);
  if (dayOnly) {
    return { iso: dayOnly.toISOString(), precision: "day" };
  }

  return { iso: "", precision: "" };
}

function isPlaceholderContactName(name: string): boolean {
  const low = clean(name).toLowerCase();
  return (
    !low ||
    low === "me" ||
    low === "unknown" ||
    low === "deleted account" ||
    low === "account eliminato" ||
    low === "saved messages" ||
    low === "messaggi salvati" ||
    low === "telegram"
  );
}

function extractAvatarUrl(container: Element | null | undefined): string {
  if (!container) return "";
  const avatarScope = container.querySelector(".Avatar, .avatar, avatar-element") || container;
  const imgs = Array.from(avatarScope.querySelectorAll("img[src]"));
  for (const img of imgs) {
    const cls = (img.getAttribute("class") || "").toLowerCase();
    if (cls.includes("emoji") || cls.includes("sticker")) continue;
    const src = (img.getAttribute("src") || "").trim();
    if (!src) continue;
    if (src.startsWith("blob:") || /^data:image\/(webp|jpeg|png);base64,/i.test(src)) {
      return src;
    }
  }
  return "";
}

/**
 * Strictly extracts a sender avatar from a message bubble's own Avatar element
 * (never falling back to the bubble root so photo attachments or link previews
 * are never mistaken for a sender avatar).
 */
function extractMessageSenderAvatarUrl(msgEl: Element | null | undefined): string {
  if (!msgEl) return "";
  const avatarScope = msgEl.querySelector(".Avatar, .avatar, avatar-element");
  if (!avatarScope) return "";
  return extractAvatarUrl(avatarScope);
}

function extractRowVisualY(el: Element): number | null {
  let cur: Element | null = el;
  for (let depth = 0; depth < 3 && cur; depth++) {
    const style = cur.getAttribute("style") || "";
    const topMatch = /(?:^|;)\s*top\s*:\s*(-?\d+(?:\.\d+)?)px/i.exec(style);
    if (topMatch) {
      const y = Number(topMatch[1]);
      if (Number.isFinite(y) && y >= 0) return y;
    }
    const trMatch = /translate(?:Y|3d)\(\s*(?:[^,]+,\s*)?(-?\d+(?:\.\d+)?)px/i.exec(style);
    if (trMatch) {
      const y = Number(trMatch[1]);
      if (Number.isFinite(y) && y >= 0) return y;
    }
    cur = (cur as unknown as { parentElement?: Element | null }).parentElement || null;
  }
  const maybeRect = (el as unknown as { getBoundingClientRect?: () => { top: number } }).getBoundingClientRect;
  if (typeof maybeRect === "function") {
    const top = maybeRect.call(el).top;
    if (Number.isFinite(top) && top >= 0) return top;
  }
  return null;
}

function isSidebarRowPinned(el: Element, itemCls: string): boolean {
  if (/(?:^|[\s_-])(?:pinned|chatlist-chat-pinned)(?:$|[\s_-])/i.test(itemCls)) {
    return true;
  }
  if (
    el.querySelector(
      ".ChatBadge.pinned, .Badge.pinned, .pinned, .is-pinned, .pinned-badge, .icon-pinned, .icon-pinned-chat, .icon-pin, .icon-pinned-message, .tgico-pin, .dialog-subtitle-badge-pinned",
    )
  ) {
    return true;
  }
  // Catch CSS-module hashed classes containing "pinned" or "icon-pin" (Telegram Web A).
  const nodes = Array.from(el.querySelectorAll("[class]"));
  for (const node of nodes) {
    const cls = typeof node.className === "string" ? node.className : "";
    if (!cls) continue;
    if (/(?:^|[\s_-])(?:pinned|icon-pin|tgico-pin)(?:$|[\s_-])/i.test(cls)) {
      return true;
    }
  }
  // Fallback for Telegram Web A builds where the badge modifier is hashed:
  // a non-unread/mention/reaction badge containing a pin icon (<i> or <svg>) and no count/text.
  const badges = Array.from(
    el.querySelectorAll('.ChatBadge, .Badge, .dialog-subtitle-badge, [class*="ChatBadge"], [class*="Badge"]'),
  );
  for (const badge of badges) {
    const bCls = ` ${(badge.getAttribute("class") || "").toLowerCase()} `;
    if (
      bCls.includes("unread") ||
      bCls.includes("mention") ||
      bCls.includes("reaction") ||
      bCls.includes("muted") ||
      bCls.includes("topic") ||
      bCls.includes("verified")
    ) {
      continue;
    }
    const bTxt = clean(getText(badge));
    if (bTxt && /\d|@/.test(bTxt)) continue;
    if (badge.querySelector("i, svg")) {
      return true;
    }
  }
  return false;
}

function slugKeyFromTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `title:${slug}` : "";
}

export interface SidebarChatRow {
  element: Element;
  chatKey: string;
  title: string;
  chatType: "dm" | "group" | "channel" | "saved";
  username: string;
  preview: string;
  lastMessageAt: string;
  lastMessagePrecision: string;
  lastMessageStatus?: "sent" | "read";
  avatarUrl: string;
  listOrder: number;
  isPinned: boolean;
  isUnread: boolean;
  visualY: number | null;
}

function isSidebarRowUnread(el: Element): boolean {
  const badge = el.querySelector(
    ".Badge.unread, .ChatBadge.unread, .dialog-subtitle-badge.unread, .unread:not(.is-pinned)",
  );
  if (badge) {
    const txt = clean(getText(badge));
    if (txt && /\d/.test(txt)) return true;
    const cls = (badge.getAttribute("class") || "").toLowerCase();
    if (cls.includes("unread") && !cls.includes("pinned")) return true;
  }
  return false;
}

function isDomElementVisible(el: Element | null | undefined): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden) return false;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      const style = window.getComputedStyle(htmlEl);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    } catch {
      // ignore in non-browser test DOM
    }
  }
  const maybeRect = (el as unknown as { getBoundingClientRect?: () => { width: number; height: number } })
    .getBoundingClientRect;
  if (typeof maybeRect === "function") {
    const r = maybeRect.call(el);
    return r.width > 0 && r.height > 0;
  }
  return true;
}

function isInsideSelector(el: Element, selector: string): boolean {
  const maybeClosest = (el as Element & { closest?: (s: string) => Element | null }).closest;
  if (typeof maybeClosest === "function") {
    return Boolean(maybeClosest.call(el, selector));
  }
  return false;
}

/**
 * Finds an open Telegram Forum supergroup topic panel (Web A ForumPanel —
 * supporting both plain class names and production hashed CSS Modules — and Web K).
 */
export function findOpenForumPanel(doc: Document): Element | null {
  // 1. Explicit class match (Web A unhashed / CSS module containing ForumPanel / Web K).
  const explicit = doc.querySelector('.ForumPanel, .forum-panel, [class*="ForumPanel"]');
  if (explicit && isDomElementVisible(explicit)) {
    return explicit;
  }

  // 2. Structural detection inside #LeftColumn / #column-left (immune to CSS module hashing).
  const leftCol = doc.querySelector("#LeftColumn, #column-left");
  if (!leftCol) return null;

  const isValidForumContainer = (cand: Element): boolean => {
    if (!isDomElementVisible(cand) || cand === leftCol) return false;
    const id = (cand.getAttribute("id") || "").toLowerCase();
    if (id === "leftmain" || id === "leftcolumn") return false;
    // Exclude the main chat list wrapper (which contains search input or folder tabs),
    // while ALLOWING ForumPanel's own inner `.chat-list` (Telegram Web A reuses `.chat-list` for topics!).
    if (cand.querySelector("#LeftMain, #LeftMainHeader, #telegram-search-input, .TabList")) {
      return false;
    }
    const rows = Array.from(cand.querySelectorAll(".ListItem, a.chatlist-chat")).filter(
      (item) =>
        isDomElementVisible(item) &&
        !isInsideSelector(item, "#LeftMain, .Menu, .DropdownMenu, .MiddleHeader"),
    );
    return rows.length > 0;
  };

  // 2a. Topic links with forum topic hash (`#-100..._<topicId>`).
  const topicLinks = Array.from(leftCol.querySelectorAll('a[href*="#-"]'));
  for (const link of topicLinks) {
    const href = link.getAttribute("href") || "";
    if (!/#-\d+_\d+/.test(href) || !isDomElementVisible(link)) continue;
    let cur = (link as unknown as { parentElement?: Element | null }).parentElement || null;
    for (let depth = 0; depth < 8 && cur && cur !== leftCol; depth++) {
      const hasHeader = Boolean(
        cur.querySelector(
          'button[aria-label*="Close" i], button[aria-label*="Back" i], button[aria-label*="Chiudi" i], .icon-close, .ChatInfo',
        ),
      );
      if (hasHeader && isValidForumContainer(cur)) {
        return cur;
      }
      cur = (cur as unknown as { parentElement?: Element | null }).parentElement || null;
    }
  }

  // 2b. Overlay panel inside #LeftColumn that has a Close/Back button + topic ListItems outside #LeftMain.
  const closeTriggers = Array.from(
    leftCol.querySelectorAll(
      'button[aria-label*="Close" i], button[aria-label*="Back" i], button[aria-label*="Chiudi" i], button[title*="Close" i], .icon-close, .tgico-close',
    ),
  );
  for (const trigger of closeTriggers) {
    if (!isDomElementVisible(trigger)) continue;
    if (isInsideSelector(trigger, "#LeftMainHeader, #LeftMain")) continue;
    let cur = (trigger as unknown as { parentElement?: Element | null }).parentElement || null;
    for (let depth = 0; depth < 6 && cur && cur !== leftCol; depth++) {
      if (isValidForumContainer(cur)) {
        const headerTxt = clean(
          getText(cur.querySelector(".ChatInfo, .header, h3, .fullName, .subtitle, .status")),
        ).toLowerCase();
        const hasTopicItems = Array.from(cur.querySelectorAll(".ListItem, a.chatlist-chat")).some(
          (item) =>
            !isInsideSelector(item, "#LeftMain, .Menu, .DropdownMenu") &&
            Boolean(item.querySelector(".fullName, h3, .title, .last-message, .subtitle")),
        );
        if (
          hasTopicItems &&
          (headerTxt.includes("member") ||
            headerTxt.includes("membr") ||
            headerTxt.includes("topic") ||
            Boolean(cur.querySelector(".ChatInfo")))
        ) {
          return cur;
        }
      }
      cur = (cur as unknown as { parentElement?: Element | null }).parentElement || null;
    }
  }

  return null;
}

/**
 * Returns visible clickable Topic rows inside an open ForumPanel, sorted
 * top-to-bottom in visual order. Note: Telegram Web A renders topics inside
 * ForumPanel's own `.chat-list`, so we intentionally do NOT exclude `.chat-list` here.
 */
export function findForumTopicRows(forumPanel: Element): Element[] {
  const raw = Array.from(
    forumPanel.querySelectorAll('.ListItem.Topic, [class*="Topic"].ListItem, .ListItem, a.chatlist-chat'),
  ).filter((el) => {
    if (!isDomElementVisible(el)) return false;
    if (isInsideSelector(el, "#LeftMain, .Menu, .DropdownMenu, .MiddleHeader")) return false;
    const cls = ` ${(el.getAttribute("class") || "").toLowerCase()} `;
    if (cls.includes(" menuitem ")) return false;
    return Boolean(el.querySelector(".ListItem-button, a, h3, .fullName, .title, .peer-title"));
  });

  const seen = new Set<Element>();
  const unique = raw.filter((el) => {
    if (seen.has(el)) return false;
    seen.add(el);
    return true;
  });

  return unique
    .map((el, idx) => ({ el, idx, y: extractRowVisualY(el) }))
    .sort((a, b) => {
      if (a.y !== null && b.y !== null && a.y !== b.y) return a.y - b.y;
      return a.idx - b.idx;
    })
    .map((x) => x.el);
}

export function extractTopicRowTitle(topicEl: Element): string {
  const titleEl = topicEl.querySelector(".fullName, .peer-title, h3, .title, .user-title");
  return clean(getText(titleEl)).replace(/^#\s*/, "").trim();
}

export function isTopicRowUnread(topicEl: Element): boolean {
  return isSidebarRowUnread(topicEl);
}

/**
 * Inspects visible left-sidebar chat rows on Telegram Web K or Web A, sorted
 * strictly in visual top-to-bottom pixel order (matching Telegram's virtualized list).
 */
export function inspectSidebarRows(doc: Document, nowMs = Date.now()): SidebarChatRow[] {
  const openForum = findOpenForumPanel(doc);
  const containsEl = (parent: Element | null, child: Element): boolean => {
    if (!parent) return false;
    const maybeContains = (parent as Element & { contains?: (n: Node) => boolean }).contains;
    if (typeof maybeContains === "function") {
      try {
        return maybeContains.call(parent, child as unknown as Node);
      } catch {
        return false;
      }
    }
    return false;
  };

  const rawChatEls = Array.from(
    doc.querySelectorAll('a.chatlist-chat, li.chatlist-chat, [data-peer-id].chatlist-chat, .ListItem.Chat'),
  ).slice(0, 100);

  const orderedChatEls = rawChatEls
    .map((el, domIdx) => ({ el, domIdx, visualY: extractRowVisualY(el) }))
    .sort((a, b) => {
      if (a.visualY !== null && b.visualY !== null && a.visualY !== b.visualY) {
        return a.visualY - b.visualY;
      }
      return a.domIdx - b.domIdx;
    });

  const rows: SidebarChatRow[] = [];
  const seenKeys = new Set<string>();

  for (let idx = 0; idx < orderedChatEls.length; idx++) {
    const { el, visualY } = orderedChatEls[idx];
    const itemCls = ` ${(el.getAttribute("class") || "").toLowerCase()} `;
    if (
      itemCls.includes(" topic ") ||
      containsEl(openForum, el) ||
      isInsideSelector(el, '.ForumPanel, .forum-panel, [class*="ForumPanel"], #RightColumn, .sidebar-right')
    ) {
      continue;
    }

    const idAttr = clean(el.getAttribute("id"));
    const idPeerMatch = /^chat-(-?\d+)$/i.exec(idAttr);
    const peerId =
      clean(el.getAttribute("data-peer-id")) ||
      clean(el.querySelector("[data-peer-id]")?.getAttribute("data-peer-id")) ||
      (idPeerMatch ? idPeerMatch[1] : "");
    const href = el.getAttribute("href") || el.querySelector("a[href]")?.getAttribute("href") || "";
    // Never treat a Forum topic link (#-100..._<topicId>) as a standalone sidebar chat row.
    if (/#-\d+_\d+/.test(href)) {
      continue;
    }
    const hrefHash = href.includes("#")
      ? extractChatKeyFromHash(`https://web.telegram.org/k/${href.slice(href.indexOf("#"))}`)
      : { chatKey: "", username: "" };

    const titleEl = el.querySelector(".user-title, .peer-title, .fullName, h3");
    const title = clean(extractTextWithEmojis(titleEl));
    const previewEl = el.querySelector(".user-last-message, .last-message, .subtitle");
    const preview = clean(extractTextWithEmojis(previewEl, ".ChatBadge, .Badge, .dialog-subtitle-badge")).slice(0, 240);
    const timeEl = el.querySelector(".message-time, .LastMessageMeta .time, time");
    const metaScope = el.querySelector(".LastMessageMeta, .dialog-title-details") || timeEl;
    const lastMessageStatus = extractDeliveryStatus(metaScope);
    const timeHint = parseTelegramTimeHint(
      timeEl?.getAttribute("title") || timeEl?.getAttribute("datetime") || clean(getText(timeEl)),
      nowMs,
    );

    let chatKey = peerId ? `tg:${peerId}` : hrefHash.chatKey;
    if (!chatKey && title) chatKey = slugKeyFromTitle(title);
    if (!chatKey || (!title && !preview)) continue;
    if (seenKeys.has(chatKey)) continue;
    seenKeys.add(chatKey);

    const isNegativePeer = chatKey.startsWith("tg:-");
    let chatType: SidebarChatRow["chatType"] = "dm";
    if (title.toLowerCase() === "saved messages" || title.toLowerCase() === "messaggi salvati") {
      chatType = "saved";
    } else if (
      itemCls.includes(" channel ") ||
      itemCls.includes(" broadcast ") ||
      Boolean(el.querySelector(".icon-channel, .tgico-channel, .channel-icon"))
    ) {
      chatType = "channel";
    } else if (
      itemCls.includes(" group ") ||
      itemCls.includes(" forum ") ||
      itemCls.includes(" is-forum ") ||
      Boolean(el.querySelector(".icon-group, .icon-forum, .tgico-group, .tgico-forum, .forum-topics")) ||
      isNegativePeer
    ) {
      chatType = "group";
    }

    rows.push({
      element: el,
      chatKey,
      title,
      chatType,
      username: hrefHash.username || "",
      preview,
      lastMessageAt: timeHint.iso || "",
      lastMessagePrecision: timeHint.precision || "",
      lastMessageStatus,
      avatarUrl: extractAvatarUrl(el),
      listOrder: visualY !== null ? Math.max(1, Math.round(visualY) + 1) : idx + 1,
      isPinned: isSidebarRowPinned(el, itemCls),
      isUnread: isSidebarRowUnread(el),
      visualY,
    });
  }
  return rows;
}

export interface ExtractDOMHint {
  activeChatKey?: string;
  activeChatTitle?: string;
  activeChatType?: StructuredChat["chat_type"];
  activeTopicName?: string;
}

/**
 * Passively reads visible Telegram Web K or Web A chat list, active open chat,
 * rendered messages, and optional right-side profile/group info drawer.
 */
export function extractTelegramFromDOM(
  doc: Document,
  pageUrl: string,
  nowMs = Date.now(),
  hint?: ExtractDOMHint,
): StructuredBatch {
  const out: StructuredBatch = {
    contacts: [],
    chats: [],
    topics: [],
    members: [],
    messages: [],
  };
  const chatMap = new Map<string, StructuredChat>();
  const topicMap = new Map<string, StructuredTopic>();
  const memberMap = new Map<string, StructuredMember>();
  const contactMap = new Map<string, StructuredContact>();
  const seenMsgKeys = new Set<string>();

  const upsertChat = (c: StructuredChat) => {
    if (!c.chat_key) return;
    const prev = chatMap.get(c.chat_key);
    if (!prev) {
      chatMap.set(c.chat_key, { ...c });
      return;
    }
    if (!prev.title && c.title) prev.title = c.title;
    if (!prev.username && c.username) prev.username = c.username;
    if (c.chat_type) {
      if (!prev.chat_type || prev.chat_type === "dm") {
        prev.chat_type = c.chat_type;
      } else if (prev.chat_type === "group" && c.chat_type === "channel") {
        prev.chat_type = "channel";
      }
    }
    if ((c.member_count || 0) > (prev.member_count || 0)) prev.member_count = c.member_count;
    if ((c.description || "").length > (prev.description || "").length) prev.description = c.description;
    if (!prev.avatar_url && c.avatar_url) prev.avatar_url = c.avatar_url;
    if (!prev.avatar_data && c.avatar_data) prev.avatar_data = c.avatar_data;
    if ((c.list_order || 0) > 0 && !(prev.list_order || 0)) prev.list_order = c.list_order;
    if (c.is_pinned !== undefined && prev.is_pinned === undefined) prev.is_pinned = c.is_pinned;
    if (c.last_message_at && (!prev.last_message_at || c.last_message_at > prev.last_message_at)) {
      prev.last_message_at = c.last_message_at;
    }
    if (!prev.last_message_preview && c.last_message_preview) {
      prev.last_message_preview = c.last_message_preview;
    }
  };

  const upsertContact = (c: StructuredContact) => {
    if (!c.telegram_id && !c.username && !c.phone && isPlaceholderContactName(c.full_name || "")) {
      return;
    }
    if (c.telegram_id === "777000") return;
    // Deduplicate by telegram_id, username, or case-insensitive full_name within the same scan.
    let existingKey = "";
    for (const [k, v] of contactMap.entries()) {
      if (c.telegram_id && v.telegram_id && c.telegram_id === v.telegram_id) {
        existingKey = k;
        break;
      }
      if (c.username && v.username && c.username === v.username) {
        existingKey = k;
        break;
      }
      if (
        c.full_name &&
        v.full_name &&
        c.full_name.toLowerCase() === v.full_name.toLowerCase() &&
        (!c.telegram_id || !v.telegram_id || c.telegram_id === v.telegram_id)
      ) {
        existingKey = k;
        break;
      }
    }
    const key = existingKey || c.telegram_id || c.username || (c.full_name || "").toLowerCase();
    if (!key) return;
    const prev = contactMap.get(key);
    if (!prev) {
      contactMap.set(key, { ...c });
      return;
    }
    if (!prev.telegram_id && c.telegram_id) prev.telegram_id = c.telegram_id;
    if (!prev.username && c.username) prev.username = c.username;
    if (!prev.full_name && c.full_name) prev.full_name = c.full_name;
    if (!prev.phone && c.phone) prev.phone = c.phone;
    if ((c.bio || "").length > (prev.bio || "").length) prev.bio = c.bio;
    if (!prev.avatar_url && c.avatar_url) prev.avatar_url = c.avatar_url;
    if (!prev.avatar_data && c.avatar_data) prev.avatar_data = c.avatar_data;
    if (c.is_bot) prev.is_bot = true;
  };

  // 1. Visible left-sidebar chat list items (Web K: .chatlist-chat, Web A: .ListItem.Chat)
  const sidebarRows = inspectSidebarRows(doc, nowMs);
  for (const row of sidebarRows) {
    upsertChat({
      chat_key: row.chatKey,
      chat_type: row.chatType,
      title: row.title || undefined,
      username: row.username || undefined,
      avatar_url: row.avatarUrl || undefined,
      list_order: row.listOrder,
      is_pinned: row.isPinned,
      last_message_at: row.lastMessageAt || undefined,
      last_message_preview: row.preview || undefined,
      last_message_status: row.lastMessageStatus,
    });
    if (row.chatType === "dm" && row.title && !isPlaceholderContactName(row.title)) {
      const dmTgId = row.chatKey.startsWith("tg:") && /^\d+$/.test(row.chatKey.slice(3)) ? row.chatKey.slice(3) : undefined;
      if (dmTgId || row.username) {
        upsertContact({
          telegram_id: dmTgId,
          username: row.username || undefined,
          full_name: row.title,
          avatar_url: row.avatarUrl || undefined,
        });
      }
    }
  }

  // 1b. Optional open Forum Panel (Web A ForumPanel — plain or hashed CSS module — & Web K .forum-panel)
  // Captures the parent Forum supergroup's title, member count, and peer ID (from topic links, hash, or sidebar match).
  let openForumChatKey = "";
  let openForumTitle = "";
  const forumPanel = findOpenForumPanel(doc);
  if (forumPanel) {
    const forumTitleEl = forumPanel.querySelector(".ChatInfo .fullName, .ChatInfo h3, .header .title, .peer-title, h3");
    openForumTitle = clean(getText(forumTitleEl));
    const forumSubEl = forumPanel.querySelector(".ChatInfo .status, .info .subtitle, .subtitle, .status");
    const forumSub = parseTelegramSubtitle(clean(getText(forumSubEl)));

    let forumPeerId =
      clean(forumPanel.getAttribute("data-peer-id")) ||
      clean(forumPanel.querySelector("[data-peer-id]")?.getAttribute("data-peer-id"));
    if (!forumPeerId) {
      const topicLink = forumPanel.querySelector('a[href*="#-"]');
      const topicHref = topicLink?.getAttribute("href") || "";
      if (topicHref.includes("#")) {
        const parsed = extractChatKeyFromHash(`https://web.telegram.org/a/${topicHref.slice(topicHref.indexOf("#"))}`);
        if (parsed.chatKey.startsWith("tg:")) {
          forumPeerId = parsed.chatKey.slice(3);
        }
      }
    }
    const hashFallback = extractChatKeyFromHash(pageUrl);
    if (!forumPeerId && openForumTitle) {
      // Match open ForumPanel title against left sidebar rail to recover canonical tg:-100... peer ID.
      const matchedSidebar = sidebarRows.find(
        (r) => r.title && r.title.toLowerCase() === openForumTitle.toLowerCase() && r.chatKey.startsWith("tg:"),
      );
      if (matchedSidebar) {
        forumPeerId = matchedSidebar.chatKey.slice(3);
      }
    }
    openForumChatKey = forumPeerId
      ? `tg:${forumPeerId}`
      : hint?.activeChatKey && hint.activeChatKey.startsWith("tg:-")
        ? hint.activeChatKey
        : hashFallback.chatKey.startsWith("tg:-")
          ? hashFallback.chatKey
          : openForumTitle
            ? slugKeyFromTitle(openForumTitle)
            : "";

    if (openForumChatKey && openForumTitle) {
      upsertChat({
        chat_key: openForumChatKey,
        chat_type: forumSub.chatType === "channel" ? "channel" : "group",
        title: openForumTitle,
        member_count: forumSub.memberCount,
      });

      // Extract every visible Forum Topic row (title, preview, timestamp, pin, visual order)
      // so Wire UI can mirror Telegram's Forum sub-list even before opening every topic.
      const visibleTopicEls = findForumTopicRows(forumPanel);
      for (let tIdx = 0; tIdx < visibleTopicEls.length; tIdx++) {
        const tEl = visibleTopicEls[tIdx];
        const tTitle = extractTopicRowTitle(tEl);
        if (!tTitle) continue;
        const tHref = tEl.getAttribute("href") || tEl.querySelector("a[href]")?.getAttribute("href") || "";
        const tidMatch = /#-\d+_(\d+)/.exec(tHref);
        const tId = tidMatch ? tidMatch[1] : "";
        const tPreviewEl = tEl.querySelector(".last-message, .user-last-message, .subtitle");
        const tPreview = clean(getText(tPreviewEl)).slice(0, 240);
        const tTimeEl = tEl.querySelector(".message-time, .LastMessageMeta .time, time");
        const tTime = parseTelegramTimeHint(
          tTimeEl?.getAttribute("title") || tTimeEl?.getAttribute("datetime") || clean(getText(tTimeEl)),
          nowMs,
        );
        const tVisualY = extractRowVisualY(tEl);
        const tCls = ` ${(tEl.getAttribute("class") || "").toLowerCase()} `;
        const tKey = `${openForumChatKey}|${tTitle.toLowerCase()}`;
        if (!topicMap.has(tKey)) {
          topicMap.set(tKey, {
            chat_key: openForumChatKey,
            chat_title: openForumTitle,
            topic_id: tId || undefined,
            title: tTitle,
            list_order: tVisualY !== null ? Math.max(1, Math.round(tVisualY) + 1) : tIdx + 1,
            is_pinned: isSidebarRowPinned(tEl, tCls),
            last_message_at: tTime.iso || undefined,
            last_message_preview: tPreview || undefined,
          });
        }
      }
    }
  }

  // 2. Active open chat header (Web K: .chat.active .chat-info-container, Web A: #MiddleColumn .MiddleHeader .ChatInfo)
  // Always prefer #MiddleColumn / .chat.active so an open #LeftColumn ForumPanel's .ChatInfo never shadows the topic header!
  const hashInfo = extractChatKeyFromHash(pageUrl);
  const middleCol = doc.querySelector("#MiddleColumn, .chat.active");
  const containsForumChild = (parent: Element | null, child: Element): boolean => {
    if (!parent) return false;
    const fn = (parent as Element & { contains?: (n: Node) => boolean }).contains;
    if (typeof fn === "function") {
      try {
        return fn.call(parent, child as unknown as Node);
      } catch {
        return false;
      }
    }
    return false;
  };
  const headerRoot =
    middleCol?.querySelector(".MiddleHeader .ChatInfo, .chat-info-container, .ChatInfo") ||
    doc.querySelector(".MiddleHeader .ChatInfo, .chat-info-container, .top .chat-info") ||
    Array.from(doc.querySelectorAll(".ChatInfo")).find((n) => !containsForumChild(forumPanel, n)) ||
    null;
  const activeTitleEl = headerRoot?.querySelector(".peer-title, .fullName, h3, .title") || null;
  const rawActiveTitle = clean(getText(activeTitleEl));
  const activeSubtitleEl = headerRoot?.querySelector(".info .subtitle, .status, .user-status, .group-status, .info") || null;
  const activeSubtitle = clean(getText(activeSubtitleEl));
  const subParsed = parseTelegramSubtitle(activeSubtitle);

  const headerPeerId =
    clean(headerRoot?.getAttribute("data-peer-id")) ||
    clean(headerRoot?.querySelector("[data-peer-id]")?.getAttribute("data-peer-id"));

  let activeChatKey = headerPeerId ? `tg:${headerPeerId}` : hashInfo.chatKey;
  if (hint?.activeChatKey && (forumPanel || hashInfo.topicId || !activeChatKey || activeChatKey.startsWith("title:"))) {
    activeChatKey = hint.activeChatKey;
  } else if (openForumChatKey && (forumPanel || hashInfo.topicId) && (!activeChatKey || activeChatKey.startsWith("title:"))) {
    activeChatKey = openForumChatKey;
  }
  if (!activeChatKey && rawActiveTitle) {
    activeChatKey = slugKeyFromTitle(rawActiveTitle);
  }

  // When viewing a Forum Topic (open ForumPanel, #..._<topicId>, or hint.activeTopicName),
  // keep the parent Forum supergroup's title and record the topic name separately on messages.
  let activeTitle = rawActiveTitle;
  let activeTopicName = clean(hint?.activeTopicName || "").replace(/^#\s*/, "").trim();
  const inForumContext = Boolean(hashInfo.topicId || forumPanel || activeTopicName);
  if (inForumContext && activeChatKey) {
    const parentTitle =
      hint?.activeChatTitle ||
      (openForumTitle && (!openForumChatKey || openForumChatKey === activeChatKey) ? openForumTitle : "") ||
      chatMap.get(activeChatKey)?.title ||
      "";
    if (parentTitle) {
      if (!activeTopicName && rawActiveTitle && rawActiveTitle.toLowerCase() !== parentTitle.toLowerCase()) {
        activeTopicName = rawActiveTitle.replace(/^#\s*/, "").trim();
      }
      activeTitle = parentTitle;
    }
  }

  const activeIsNegativePeer = activeChatKey.startsWith("tg:-");
  const activeChatType: StructuredChat["chat_type"] =
    hint?.activeChatType ||
    (activeTitle.toLowerCase() === "saved messages" || activeTitle.toLowerCase() === "messaggi salvati"
      ? "saved"
      : subParsed.chatType || (inForumContext || activeIsNegativePeer ? "group" : "dm"));

  if (activeChatKey && activeTitle) {
    const activeAvatar = extractAvatarUrl(headerRoot);
    upsertChat({
      chat_key: activeChatKey,
      chat_type: activeChatType,
      title: activeTitle,
      username: hashInfo.username || undefined,
      member_count: subParsed.memberCount,
      avatar_url: activeAvatar || undefined,
    });
    if (activeChatType === "dm" && !isPlaceholderContactName(activeTitle)) {
      upsertContact({
        telegram_id: activeChatKey.startsWith("tg:") && /^\d+$/.test(activeChatKey.slice(3)) ? activeChatKey.slice(3) : undefined,
        username: hashInfo.username || undefined,
        full_name: activeTitle,
        avatar_url: activeAvatar || undefined,
        is_bot: subParsed.isBot,
      });
    }
  }

  // 3. Optional right-hand Profile / Group Info drawer (when user or Autopilot opened it)
  const infoDrawer = doc.querySelector(
    "#RightColumn, .sidebar-right .profile-content, .sidebar-right, .ProfileInfo",
  );
  if (infoDrawer && activeChatKey) {
    const profileScope = infoDrawer.querySelector(".ProfileInfo, .profile-content") || infoDrawer;
    const drawerText = getText(profileScope);
    const unameMatch = /@([A-Za-z0-9_]{3,64})/.exec(drawerText);
    const phoneMatch = /(\+\d[\d\s-]{6,20}\d)/.exec(drawerText);
    const bioEl = profileScope.querySelector(".profile-bio, .multiline-item .title, .bio");
    const bio = clean(getText(bioEl));
    const username = unameMatch ? unameMatch[1].toLowerCase() : "";
    const phone = phoneMatch ? clean(phoneMatch[1]) : "";
    if (username || bio) {
      upsertChat({
        chat_key: activeChatKey,
        title: activeTitle || undefined,
        username: username || undefined,
        description: activeChatType !== "dm" && bio ? bio : undefined,
      });
    }
    if (activeChatType === "dm" && (activeTitle || username || phone || bio)) {
      upsertContact({
        telegram_id: activeChatKey.startsWith("tg:") && /^tg:\d+$/.test(activeChatKey) ? activeChatKey.slice(3) : undefined,
        username: username || undefined,
        full_name: activeTitle || undefined,
        phone: phone || undefined,
        bio: bio || undefined,
      });
    }

    // Group/Channel Members list inside #RightColumn / .sidebar-right
    if (activeChatType === "group" || activeChatType === "channel" || activeChatKey.startsWith("tg:-")) {
      const memberRows = Array.from(
        infoDrawer.querySelectorAll(".ListItem.chat-item-clickable, .ListItem.Chat, .ListItem, li.chatlist-chat, a.chatlist-chat"),
      ).slice(0, 250);
      for (const mEl of memberRows) {
        const mCls = ` ${(mEl.getAttribute("class") || "").toLowerCase()} `;
        if (mCls.includes(" menuitem ") || isInsideSelector(mEl, ".Menu, .DropdownMenu")) continue;
        // Real member rows always have an avatar element or peer ID / user hash link.
        const hasAvatarEl = Boolean(mEl.querySelector(".Avatar, .avatar, avatar-element"));
        const mPeerId =
          clean(mEl.getAttribute("data-peer-id")) ||
          clean(mEl.querySelector("[data-peer-id]")?.getAttribute("data-peer-id"));
        const mHref = mEl.getAttribute("href") || mEl.querySelector("a[href]")?.getAttribute("href") || "";
        const hrefPeer = /^#(\d+)$/.exec(mHref.includes("#") ? mHref.slice(mHref.indexOf("#")) : "")?.[1] || "";
        const tgId = /^\d+$/.test(mPeerId) ? mPeerId : hrefPeer;
        if (!hasAvatarEl && !tgId) continue;

        const nameEl = mEl.querySelector(".fullName, .peer-title, h3, .title, .user-title");
        const fullName = clean(getText(nameEl));
        if (!fullName || isPlaceholderContactName(fullName)) continue;

        const roleEl = mEl.querySelector(
          ".admin-title, .role, .user-title-badge, .subtitle-badge, .custom-title",
        );
        const role = clean(getText(roleEl)).slice(0, 80);
        const statusEl = mEl.querySelector(".status, .user-status, .subtitle, .last-seen");
        let statusText = clean(getText(statusEl)).slice(0, 120);
        if (role && statusText === role) statusText = "";
        const isBot = statusText.toLowerCase() === "bot";
        const avatarUrl = extractAvatarUrl(mEl);

        const mKey = `${activeChatKey}|${tgId || fullName.toLowerCase()}`;
        if (!memberMap.has(mKey)) {
          memberMap.set(mKey, {
            chat_key: activeChatKey,
            chat_title: activeTitle || undefined,
            telegram_id: tgId || undefined,
            full_name: fullName,
            avatar_url: avatarUrl || undefined,
            role: role || undefined,
            status_text: statusText || undefined,
            is_bot: isBot || undefined,
          });
        }
        upsertContact({
          telegram_id: tgId || undefined,
          full_name: fullName,
          avatar_url: avatarUrl || undefined,
          is_bot: isBot || undefined,
        });
      }
    }
  }

  // 4. Rendered messages in the active chat (Web K: .chat.active .bubble[data-mid], Web A: .Message[data-message-id])
  if (activeChatKey) {
    const activeScope = doc.querySelector(".chat.active, #MiddleColumn") || doc;
    const msgEls = Array.from(
      activeScope.querySelectorAll(".bubble[data-mid], .Message[data-message-id], [data-message-id].message-list-item"),
    );
    let lastSender = activeChatType === "dm" ? activeTitle : "";

    for (const el of msgEls) {
      const cls = (el.getAttribute("class") || "").toLowerCase();
      const clsTokens = new Set(cls.split(/\s+/).filter(Boolean));
      if (clsTokens.has("is-date") || clsTokens.has("service")) continue;

      const msgUid = clean(el.getAttribute("data-mid") || el.getAttribute("data-message-id"));
      const isFromMe = clsTokens.has("is-out") || clsTokens.has("own");

      // Exclude .EmbeddedMessage / .reply / .WebPage so a quoted author (e.g. "Alberto")
      // inside a reply box is NEVER mistaken for the message's actual sender!
      const senderEl =
        Array.from(
          el.querySelectorAll(".name .peer-title, .message-title .fullName, .sender-title, .message-title"),
        ).find((n) => !isInsideSelector(n, ".EmbeddedMessage, .reply, .WebPage, .webpage")) || null;
      const rawSender = clean(extractTextWithEmojis(senderEl));
      let senderName = rawSender;
      if (isFromMe) {
        senderName = "Me";
      } else if (senderName) {
        lastSender = senderName;
      } else if (activeChatType === "dm" || activeChatType === "channel") {
        senderName = activeTitle;
      } else {
        senderName = lastSender;
      }

      let senderPeerId = clean(
        el.getAttribute("data-peer-id") || senderEl?.getAttribute("data-peer-id") || "",
      );
      if (!senderPeerId && !isFromMe && activeChatType === "dm" && /^tg:\d+$/.test(activeChatKey)) {
        senderPeerId = activeChatKey.slice(3);
      }

      // Extract message body text preserving inline <img class="emoji" alt="...">
      // while excluding metadata time, reactions, embedded quotes, and link previews!
      const textEl =
        Array.from(el.querySelectorAll(".translatable-message, .text-content, .message")).find(
          (n) => !isInsideSelector(n, ".EmbeddedMessage, .reply, .WebPage, .webpage"),
        ) || null;
      let body = "";
      if (textEl) {
        body = extractTextWithEmojis(
          textEl,
          ".MessageMeta, .Reactions, .reactions, .time-inner, .time, time, .EmbeddedMessage, .reply, .WebPage, .webpage",
        );
      }
      // Strip trailing inline timestamp/meta badge if any slipped through (e.g. test DOM without childNodes).
      const metaEl = el.querySelector(".MessageMeta, .time-inner, .time, time");
      const timeEl = el.querySelector(".time-inner, .MessageMeta .message-time, .message-time, .time, time");
      const rawMetaText = clean(getText(metaEl));
      const rawTimeText = clean(getText(timeEl));
      if (rawMetaText && body.endsWith(rawMetaText)) {
        body = body.slice(0, body.length - rawMetaText.length).trim();
      } else if (rawTimeText && body.endsWith(rawTimeText)) {
        body = body.slice(0, body.length - rawTimeText.length).trim();
      }

      // Clean reply quote extraction (separate author + quoted text, never concatenated!).
      const replyBox = el.querySelector(".EmbeddedMessage, .reply");
      let replySender = "";
      let replyPreview = "";
      if (replyBox) {
        const rsEl = replyBox.querySelector(
          ".message-title, .sender-title, .peer-title, .embedded-sender, .reply-title",
        );
        replySender = clean(extractTextWithEmojis(rsEl)).slice(0, 120);
        const rpEl = replyBox.querySelector(".message-text, .embedded-text-wrapper, .reply-subtitle");
        replyPreview = clean(
          extractTextWithEmojis(
            rpEl || replyBox,
            ".message-title, .sender-title, .peer-title, .embedded-sender, .reply-title",
          ),
        ).slice(0, 400);
        if (replySender && replyPreview.endsWith(replySender) && replyPreview.length > replySender.length) {
          replyPreview = replyPreview.slice(0, replyPreview.length - replySender.length).trim();
        }
      }

      const fwdEl = el.querySelector(".forwarded-from, .message-subheader .peer-title");
      const forwardedFrom = clean(extractTextWithEmojis(fwdEl));

      // Rich Link Preview (.WebPage / .webpage)
      const webPageEl = el.querySelector(".WebPage, .webpage");
      let linkSite = "";
      let linkTitle = "";
      let linkDesc = "";
      let linkUrl = "";
      if (webPageEl) {
        linkSite = clean(extractTextWithEmojis(webPageEl.querySelector(".site-name, .webpage-name"))).slice(0, 120);
        linkTitle = clean(extractTextWithEmojis(webPageEl.querySelector(".site-title, .webpage-title"))).slice(0, 240);
        linkDesc = clean(extractTextWithEmojis(webPageEl.querySelector(".site-description, .webpage-description"))).slice(0, 600);
        linkUrl = clean(webPageEl.querySelector("a[href]")?.getAttribute("href")).slice(0, 1000);
        if (!linkUrl) {
          const urlMatch = /https?:\/\/[^\s<>"')]+/i.exec(body);
          if (urlMatch) linkUrl = urlMatch[0];
        }
      }

      let mediaType = "";
      if (el.querySelector("video, .media-video, .VideoPlayer")) mediaType = "video";
      else if (el.querySelector("img.media-photo, .media-photo, .Album, img.full-media, .media-inner, .Media")) mediaType = "photo";
      else if (el.querySelector("audio, .audio, .Audio, .voice-message, .Voice")) mediaType = "audio";
      else if (el.querySelector(".document, .Document, .File")) mediaType = "file";
      else if (el.querySelector(".Sticker, .sticker")) mediaType = "sticker";

      const mediaThumbUrl = extractMediaThumbUrl(el);
      const reactions = extractReactionsJSON(el);
      const deliveryStatus = isFromMe ? extractDeliveryStatus(metaEl || el) : undefined;

      if (!body && !mediaType && !mediaThumbUrl && !linkTitle) continue;

      // Anchor time-only stamps ("09:04 AM") to the enclosing Telegram date-group header
      // (Web A: .message-date-group .sticky-date, Web K: .bubbles-date-group .bubble.is-date).
      let anchorDate: Date | null = null;
      const maybeClosest = (el as Element & { closest?: (s: string) => Element | null }).closest;
      if (typeof maybeClosest === "function") {
        const dateGroup = maybeClosest.call(el, ".message-date-group, .bubbles-date-group");
        const dateHeader = dateGroup?.querySelector(".sticky-date, .bubble.is-date");
        if (dateHeader) {
          anchorDate = parseTelegramDateAnchor(clean(getText(dateHeader)), nowMs);
        }
      }

      const tsAttr =
        el.getAttribute("data-timestamp") ||
        timeEl?.getAttribute("data-timestamp") ||
        timeEl?.getAttribute("title") ||
        timeEl?.getAttribute("datetime") ||
        rawTimeText;
      const timeParsed = parseTelegramTimeHint(tsAttr || "", nowMs, anchorDate);

      const dedupKey = msgUid ? `${activeChatKey}|${msgUid}` : `${activeChatKey}|${senderName}|${body.slice(0, 80)}`;
      if (seenMsgKeys.has(dedupKey)) continue;
      seenMsgKeys.add(dedupKey);

      out.messages.push({
        chat_key: activeChatKey,
        chat_title: activeTitle || undefined,
        chat_type: activeChatType,
        chat_username: hashInfo.username || undefined,
        message_uid: msgUid || undefined,
        topic_name: activeTopicName || undefined,
        sender_telegram_id: !isFromMe && /^\d+$/.test(senderPeerId) ? senderPeerId : undefined,
        sender_name: senderName || undefined,
        body: (body || `[${mediaType || "media"}]`).slice(0, 8000),
        reply_sender: replySender || undefined,
        reply_preview: replyPreview || undefined,
        forwarded_from: forwardedFrom || undefined,
        media_type: mediaType || undefined,
        media_thumb_url: mediaThumbUrl || undefined,
        link_preview_site: linkSite || undefined,
        link_preview_title: linkTitle || undefined,
        link_preview_desc: linkDesc || undefined,
        link_preview_url: linkUrl || undefined,
        reactions: reactions || undefined,
        delivery_status: deliveryStatus,
        sent_at: timeParsed.iso || undefined,
        sent_precision: timeParsed.precision || undefined,
        is_from_me: isFromMe,
        source: "extension",
      });

      if (!isFromMe && senderName && !isPlaceholderContactName(senderName) && activeChatType !== "channel") {
        const senderAvatar = extractMessageSenderAvatarUrl(el);
        upsertContact({
          telegram_id: /^\d+$/.test(senderPeerId) ? senderPeerId : undefined,
          full_name: senderName,
          avatar_url: senderAvatar || undefined,
        });
      }
    }
  }

  out.chats = Array.from(chatMap.values());
  out.topics = Array.from(topicMap.values());
  out.members = Array.from(memberMap.values());
  out.contacts = Array.from(contactMap.values());
  return out;
}
