// Strictly passive, read-only DOM extractor for Telegram Web (both Web K /k/ and Web A /a/).
// NEVER mutates the DOM, NEVER triggers clicks/scrolling, and NEVER initiates network requests.

export interface StructuredContact {
  telegram_id?: string;
  username?: string;
  full_name?: string;
  phone?: string;
  bio?: string;
  is_bot?: boolean;
}

export interface StructuredChat {
  chat_key: string;
  chat_type?: "dm" | "group" | "channel" | "saved";
  title?: string;
  username?: string;
  member_count?: number;
  description?: string;
  last_message_at?: string;
  last_message_preview?: string;
}

export interface StructuredMessage {
  chat_key: string;
  chat_title?: string;
  chat_type?: "dm" | "group" | "channel" | "saved";
  chat_username?: string;
  message_uid?: string;
  sender_telegram_id?: string;
  sender_username?: string;
  sender_name?: string;
  body: string;
  reply_preview?: string;
  forwarded_from?: string;
  media_type?: string;
  sent_at?: string;
  sent_precision?: string;
  is_from_me?: boolean;
  source?: string;
}

export interface StructuredBatch {
  contacts: StructuredContact[];
  chats: StructuredChat[];
  messages: StructuredMessage[];
}

export function countStructuredEntities(b: StructuredBatch): number {
  return b.contacts.length + b.chats.length + b.messages.length;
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

export function extractChatKeyFromHash(pageUrl: string): { chatKey: string; username: string } {
  try {
    const u = new URL(pageUrl);
    const raw = decodeURIComponent(u.hash.replace(/^#/, "")).trim();
    if (!raw) return { chatKey: "", username: "" };
    // Hash can be "-1001234567890", "123456789", "@channelname", or "tg://..."
    const token = raw.split(/[?/&]/)[0].trim();
    if (!token) return { chatKey: "", username: "" };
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

export function parseTelegramSubtitle(subtitle: string): {
  chatType?: "dm" | "group" | "channel" | "saved";
  memberCount?: number;
  isBot?: boolean;
} {
  const s = clean(subtitle).toLowerCase();
  if (!s) return {};
  const subMatch = /([\d\s,.]+)\s*(?:subscribers?|iscritti)/i.exec(s);
  if (subMatch) {
    const n = Number.parseInt(subMatch[1].replace(/[^\d]/g, ""), 10);
    return { chatType: "channel", memberCount: Number.isFinite(n) ? n : undefined };
  }
  const memMatch = /([\d\s,.]+)\s*(?:members?|membri|partecipanti)/i.exec(s);
  if (memMatch) {
    const n = Number.parseInt(memMatch[1].replace(/[^\d]/g, ""), 10);
    return { chatType: "group", memberCount: Number.isFinite(n) ? n : undefined };
  }
  if (s === "bot" || s.includes("monthly users")) {
    return { chatType: "dm", isBot: true };
  }
  if (s.includes("last seen") || s.includes("ultimo accesso") || s === "online" || s === "in linea") {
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

export function parseTelegramTimeHint(raw: string, nowMs = Date.now()): { iso: string; precision: string } {
  const s = clean(raw);
  if (!s) return { iso: "", precision: "" };
  const unix = parseUnixTimestampAttr(s);
  if (unix) return { iso: unix, precision: "exact" };

  // Full date-time string in title attribute (e.g. "27 Dec 2026, 14:22:10" or "2026-12-27 14:22:10")
  if (/\d{4}/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      return { iso: new Date(parsed).toISOString(), precision: "exact" };
    }
  }

  // Time-only token ("14:22" or "2:22 PM") -> anchor to today's date in local time.
  const hm = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(s);
  if (hm) {
    let h = Number.parseInt(hm[1], 10);
    const m = Number.parseInt(hm[2], 10);
    const ampm = (hm[3] || "").toUpperCase();
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      const d = new Date(nowMs);
      d.setHours(h, m, 0, 0);
      return { iso: d.toISOString(), precision: "minute" };
    }
  }
  return { iso: "", precision: "" };
}

function slugKeyFromTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `title:${slug}` : "";
}

/**
 * Passively reads visible Telegram Web K or Web A chat list, active open chat,
 * rendered messages, and optional right-side profile/group info drawer.
 */
export function extractTelegramFromDOM(
  doc: Document,
  pageUrl: string,
  nowMs = Date.now(),
): StructuredBatch {
  const out: StructuredBatch = {
    contacts: [],
    chats: [],
    messages: [],
  };
  const chatMap = new Map<string, StructuredChat>();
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
    if (c.chat_type && (!prev.chat_type || prev.chat_type === "dm")) prev.chat_type = c.chat_type;
    if ((c.member_count || 0) > (prev.member_count || 0)) prev.member_count = c.member_count;
    if ((c.description || "").length > (prev.description || "").length) prev.description = c.description;
    if (c.last_message_at && (!prev.last_message_at || c.last_message_at > prev.last_message_at)) {
      prev.last_message_at = c.last_message_at;
    }
    if (!prev.last_message_preview && c.last_message_preview) {
      prev.last_message_preview = c.last_message_preview;
    }
  };

  const upsertContact = (c: StructuredContact) => {
    const key = c.telegram_id || c.username || (c.full_name || "").toLowerCase();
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
    if (c.is_bot) prev.is_bot = true;
  };

  // 1. Visible left-sidebar chat list items (Web K: .chatlist-chat, Web A: .ListItem.Chat)
  const chatEls = Array.from(
    doc.querySelectorAll('a.chatlist-chat, li.chatlist-chat, [data-peer-id].chatlist-chat, .ListItem.Chat, .chat-list .ListItem'),
  );
  for (const el of chatEls.slice(0, 80)) {
    const peerId = clean(el.getAttribute("data-peer-id"));
    const href = el.getAttribute("href") || el.querySelector("a[href]")?.getAttribute("href") || "";
    const hrefHash = href.includes("#") ? extractChatKeyFromHash(`https://web.telegram.org/k/${href.slice(href.indexOf("#"))}`) : { chatKey: "", username: "" };

    const titleEl = el.querySelector(".user-title, .peer-title, .fullName, h3");
    const title = clean(getText(titleEl));
    const previewEl = el.querySelector(".user-last-message, .last-message, .subtitle");
    const preview = clean(getText(previewEl)).slice(0, 240);
    const timeEl = el.querySelector(".message-time, .LastMessageMeta .time, time");
    const timeHint = parseTelegramTimeHint(
      timeEl?.getAttribute("title") || timeEl?.getAttribute("datetime") || clean(getText(timeEl)),
      nowMs,
    );

    let chatKey = peerId ? `tg:${peerId}` : hrefHash.chatKey;
    if (!chatKey && title) chatKey = slugKeyFromTitle(title);
    if (!chatKey || (!title && !preview)) continue;

    let chatType: StructuredChat["chat_type"] = "dm";
    if (title.toLowerCase() === "saved messages" || title.toLowerCase() === "messaggi salvati") {
      chatType = "saved";
    } else if (peerId.startsWith("-100") || peerId.startsWith("-")) {
      chatType = "group";
    }

    upsertChat({
      chat_key: chatKey,
      chat_type: chatType,
      title: title || undefined,
      username: hrefHash.username || undefined,
      last_message_at: timeHint.iso || undefined,
      last_message_preview: preview || undefined,
    });
  }

  // 2. Active open chat header (Web K: .chat-info, Web A: .MiddleHeader .ChatInfo)
  const hashInfo = extractChatKeyFromHash(pageUrl);
  const headerRoot =
    doc.querySelector(".chat-info-container, .MiddleHeader .ChatInfo, .top .chat-info, .ChatInfo") || null;
  const activeTitleEl = headerRoot?.querySelector(".peer-title, .fullName, h3, .title") || null;
  const activeTitle = clean(getText(activeTitleEl));
  const activeSubtitleEl = headerRoot?.querySelector(".info .subtitle, .status, .user-status, .info") || null;
  const activeSubtitle = clean(getText(activeSubtitleEl));
  const subParsed = parseTelegramSubtitle(activeSubtitle);

  const headerPeerId =
    clean(headerRoot?.getAttribute("data-peer-id")) ||
    clean(headerRoot?.querySelector("[data-peer-id]")?.getAttribute("data-peer-id"));

  let activeChatKey = headerPeerId ? `tg:${headerPeerId}` : hashInfo.chatKey;
  if (!activeChatKey && activeTitle) {
    activeChatKey = slugKeyFromTitle(activeTitle);
  }
  const activeChatType: StructuredChat["chat_type"] =
    activeTitle.toLowerCase() === "saved messages" || activeTitle.toLowerCase() === "messaggi salvati"
      ? "saved"
      : subParsed.chatType || (activeChatKey.startsWith("tg:-100") ? "group" : "dm");

  if (activeChatKey && activeTitle) {
    upsertChat({
      chat_key: activeChatKey,
      chat_type: activeChatType,
      title: activeTitle,
      username: hashInfo.username || undefined,
      member_count: subParsed.memberCount,
    });
    if (activeChatType === "dm") {
      upsertContact({
        telegram_id: activeChatKey.startsWith("tg:") && /^tg:\d+$/.test(activeChatKey) ? activeChatKey.slice(3) : undefined,
        username: hashInfo.username || undefined,
        full_name: activeTitle,
        is_bot: subParsed.isBot,
      });
    }
  }

  // 3. Optional right-hand Profile / Group Info drawer (when user opened it)
  const infoDrawer = doc.querySelector(".sidebar-right .profile-content, #RightColumn .ProfileInfo, .ProfileInfo");
  if (infoDrawer && activeChatKey) {
    const drawerText = getText(infoDrawer);
    const unameMatch = /@([A-Za-z0-9_]{3,64})/.exec(drawerText);
    const phoneMatch = /(\+\d[\d\s-]{6,20}\d)/.exec(drawerText);
    const bioEl = infoDrawer.querySelector(".profile-bio, .multiline-item .title, .bio");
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
  }

  // 4. Rendered messages in the active chat (Web K: .bubble[data-mid], Web A: .Message[data-message-id])
  if (activeChatKey) {
    const msgEls = Array.from(
      doc.querySelectorAll(".bubble[data-mid], .Message[data-message-id], [data-message-id].message-list-item"),
    );
    let lastSender = activeChatType === "dm" ? activeTitle : "";

    for (const el of msgEls) {
      const cls = (el.getAttribute("class") || "").toLowerCase();
      if (cls.includes("is-date") || cls.includes("service")) continue;

      const msgUid = clean(el.getAttribute("data-mid") || el.getAttribute("data-message-id"));
      const isFromMe = cls.includes("is-out") || cls.includes(" own") || cls.startsWith("own ");

      const senderEl = el.querySelector(".name .peer-title, .message-title .fullName, .sender-title, .message-title");
      const rawSender = clean(getText(senderEl));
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

      const senderPeerId = clean(
        el.getAttribute("data-peer-id") || senderEl?.getAttribute("data-peer-id") || "",
      );

      // Extract message body text while excluding metadata time/reactions when possible.
      const textEl = el.querySelector(".translatable-message, .text-content, .message");
      let body = "";
      if (textEl) {
        body = clean(getText(textEl));
      }
      // Strip trailing inline timestamp badge like "14:22" copied from .time inside .message
      const timeEl = el.querySelector(".time-inner, .MessageMeta .message-time, .time, time");
      const rawTimeText = clean(getText(timeEl));
      if (rawTimeText && body.endsWith(rawTimeText)) {
        body = body.slice(0, body.length - rawTimeText.length).trim();
      }

      const replyEl = el.querySelector(".reply-subtitle, .EmbeddedMessage .message-text, .reply");
      const replyPreview = clean(getText(replyEl)).slice(0, 240);

      const fwdEl = el.querySelector(".forwarded-from, .message-subheader .peer-title");
      const forwardedFrom = clean(getText(fwdEl));

      let mediaType = "";
      if (el.querySelector("img.media-photo, .media-photo, .Album")) mediaType = "photo";
      else if (el.querySelector("video, .media-video")) mediaType = "video";
      else if (el.querySelector("audio, .audio, .voice-message")) mediaType = "audio";
      else if (el.querySelector(".document, .File")) mediaType = "file";

      if (!body && !mediaType) continue;

      const tsAttr =
        el.getAttribute("data-timestamp") ||
        timeEl?.getAttribute("data-timestamp") ||
        timeEl?.getAttribute("title") ||
        timeEl?.getAttribute("datetime") ||
        rawTimeText;
      const timeParsed = parseTelegramTimeHint(tsAttr || "", nowMs);

      const dedupKey = msgUid ? `${activeChatKey}|${msgUid}` : `${activeChatKey}|${senderName}|${body.slice(0, 80)}`;
      if (seenMsgKeys.has(dedupKey)) continue;
      seenMsgKeys.add(dedupKey);

      out.messages.push({
        chat_key: activeChatKey,
        chat_title: activeTitle || undefined,
        chat_type: activeChatType,
        chat_username: hashInfo.username || undefined,
        message_uid: msgUid || undefined,
        sender_telegram_id: !isFromMe && /^\d+$/.test(senderPeerId) ? senderPeerId : undefined,
        sender_name: senderName || undefined,
        body: (body || `[${mediaType}]`).slice(0, 8000),
        reply_preview: replyPreview || undefined,
        forwarded_from: forwardedFrom || undefined,
        media_type: mediaType || undefined,
        sent_at: timeParsed.iso || undefined,
        sent_precision: timeParsed.precision || undefined,
        is_from_me: isFromMe,
        source: "extension",
      });

      if (!isFromMe && senderName && senderName !== "Me" && activeChatType !== "channel") {
        upsertContact({
          telegram_id: /^\d+$/.test(senderPeerId) ? senderPeerId : undefined,
          full_name: senderName,
        });
      }
    }
  }

  out.chats = Array.from(chatMap.values());
  out.contacts = Array.from(contactMap.values());
  return out;
}
