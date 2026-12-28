import type { ChatRecord, ChatTopicSummary, ContactRecord } from "./api";
import type { WireRoute } from "./route";

export type TelegramVariant = "a" | "k";
export type SyncKind = "chat" | "topic" | "members" | "contact" | "overview";

export interface TelegramSyncTarget {
  url: string;
  label: string;
  tooltip: string;
  kind: SyncKind;
  chatId?: string;
  chatKey?: string;
  topicName?: string;
  topicId?: string;
  contactId?: string;
}

const RESERVED_USERNAMES = new Set([
  "me",
  "login",
  "auth",
  "settings",
  "unavailable",
  "unknown",
  "null",
  "undefined",
  "404",
]);

function normalizeTelegramId(raw?: string): string {
  const s = (raw || "").trim().replace(/^tg:/i, "");
  if (/^-?\d{4,20}$/.test(s)) return s;
  return "";
}

function normalizeUsername(raw?: string): string {
  const s = (raw || "").trim().replace(/^tg:/i, "").replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,64}$/.test(s)) return "";
  if (RESERVED_USERNAMES.has(s)) return "";
  return s;
}

export function extractTelegramPeerToken(chatKey?: string, naturalKey?: string, username?: string): string {
  for (const raw of [chatKey, naturalKey]) {
    const id = normalizeTelegramId(raw);
    if (id) return id;
  }
  for (const raw of [username, chatKey, naturalKey]) {
    const u = normalizeUsername(raw);
    if (u) return `@${u}`;
  }
  return "";
}

export function buildTelegramWebUrl(variant: TelegramVariant, peerToken?: string, topicId?: string): string {
  const v: TelegramVariant = variant === "k" ? "k" : "a";
  const base = `https://web.telegram.org/${v}/`;
  if (!peerToken) return base;
  const cleanTopicId = normalizeTelegramId(topicId);
  if (cleanTopicId && !cleanTopicId.startsWith("-") && !peerToken.startsWith("@")) {
    return `${base}#${peerToken}_${cleanTopicId}`;
  }
  return `${base}#${peerToken}`;
}

export function buildTelegramChatTarget(
  chat: ChatRecord,
  variant: TelegramVariant,
  opts?: { topicName?: string; topicId?: string; members?: boolean },
): TelegramSyncTarget {
  const peerToken = extractTelegramPeerToken(chat.chat_key, chat.natural_key, chat.username);
  const title = chat.title || (chat.username ? `@${chat.username}` : chat.chat_key || "Chat");

  if (opts?.members) {
    return {
      url: buildTelegramWebUrl(variant, peerToken),
      label: "Open in Telegram",
      tooltip: `Open "${title}" members in Telegram & sync now`,
      kind: "members",
      chatId: chat.id,
      chatKey: chat.chat_key,
    };
  }

  if (opts?.topicName) {
    return {
      url: buildTelegramWebUrl(variant, peerToken, opts.topicId),
      label: "Open in Telegram",
      tooltip: `Open "# ${opts.topicName}" in Telegram & sync now`,
      kind: "topic",
      chatId: chat.id,
      chatKey: chat.chat_key,
      topicName: opts.topicName,
      topicId: opts.topicId,
    };
  }

  return {
    url: buildTelegramWebUrl(variant, peerToken),
    label: "Open in Telegram",
    tooltip: `Open "${title}" in Telegram & sync now`,
    kind: "chat",
    chatId: chat.id,
    chatKey: chat.chat_key,
  };
}

export function buildTelegramContactTarget(contact: ContactRecord, variant: TelegramVariant): TelegramSyncTarget {
  const tgId = normalizeTelegramId(contact.telegram_id);
  const uname = normalizeUsername(contact.username);
  const peerToken = tgId && !tgId.startsWith("-") ? tgId : uname ? `@${uname}` : "";
  const title = contact.full_name || (uname ? `@${uname}` : contact.telegram_id || "Contact");
  return {
    url: buildTelegramWebUrl(variant, peerToken),
    label: "Open in Telegram",
    tooltip: `Open "${title}" in Telegram & sync now`,
    kind: "contact",
    contactId: contact.id,
    chatKey: tgId ? `tg:${tgId}` : uname ? `tg:@${uname}` : undefined,
  };
}

export function resolveMirrorTelegramTarget(args: {
  route: WireRoute;
  variant: TelegramVariant;
  selectedChat?: { chat: ChatRecord; topics: ChatTopicSummary[]; activeTopic: string } | null;
  openForumChat?: ChatRecord | null;
  forumTopics?: ChatTopicSummary[];
  chatMembersChat?: ChatRecord | null;
  selectedContact?: ContactRecord | null;
}): TelegramSyncTarget {
  const { route, variant, selectedChat, openForumChat, forumTopics, chatMembersChat, selectedContact } = args;

  if (route.tab === "contacts" && selectedContact) {
    return buildTelegramContactTarget(selectedContact, variant);
  }

  if (route.tab === "chats") {
    if (route.members && chatMembersChat) {
      return buildTelegramChatTarget(chatMembersChat, variant, { members: true });
    }
    if (selectedChat) {
      const topicName = route.topic || selectedChat.activeTopic || "";
      if (topicName) {
        const topicsList = selectedChat.topics.length > 0 ? selectedChat.topics : forumTopics || [];
        const matched = topicsList.find((t) => t.name.toLowerCase() === topicName.toLowerCase());
        return buildTelegramChatTarget(selectedChat.chat, variant, {
          topicName,
          topicId: matched?.topic_id,
        });
      }
      return buildTelegramChatTarget(selectedChat.chat, variant);
    }
    if (openForumChat) {
      return buildTelegramChatTarget(openForumChat, variant);
    }
  }

  return {
    url: buildTelegramWebUrl(variant),
    label: "Open in Telegram",
    tooltip: "Open Telegram Web & sync now",
    kind: "overview",
  };
}
