// URL hash router for PocketContext Wire.
// Makes every resource and UI state linkable (#/search?q=..., #/chats/:id?msg=:msgId,
// #/chats/:id/topic/:name, #/contacts/:id, filters, search queries, and modals) so
// browser Back/Forward, page reloads, and shared deep links always restore the exact view.

export type Tab = "overview" | "search" | "chats" | "contacts" | "messages" | "import" | "connect" | "guide";
export type ChatFilter = "all" | "dm" | "group" | "channel";
export type SearchIndex = "messages" | "chats" | "contacts";
export type GlobalSearchEntityType = "" | "message" | "chat" | "contact";
export type GlobalSearchSort = "relevance" | "newest";
export type GlobalSearchDateWindow = "all" | "7d" | "30d" | "90d" | "365d";

export interface WireRoute {
  tab: Tab;
  chatId?: string;
  msgId?: string;
  topic?: string;
  members?: boolean;
  chatFilter: ChatFilter;
  contactId?: string;
  note?: boolean;
  q?: string;
  tq?: string;
  mq?: string;
  index?: SearchIndex;
  // Global Search params (#/search?q=...&type=...&sort=...&date=...&notes=1&media=1&mine=1)
  searchType?: GlobalSearchEntityType;
  searchSort?: GlobalSearchSort;
  searchDate?: GlobalSearchDateWindow;
  withNotes?: boolean;
  withMedia?: boolean;
  fromMe?: boolean;
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseChatFilter(raw: string | null): ChatFilter {
  const v = (raw || "").trim().toLowerCase();
  if (v === "dm" || v === "group" || v === "channel") return v;
  return "all";
}

function parseSearchIndex(raw: string | null): SearchIndex {
  const v = (raw || "").trim().toLowerCase();
  if (v === "chats" || v === "contacts") return v;
  return "messages";
}

function parseGlobalSearchType(raw: string | null): GlobalSearchEntityType {
  const v = (raw || "").trim().toLowerCase();
  if (v === "message" || v === "chat" || v === "contact") return v;
  return "";
}

function parseGlobalSearchSort(raw: string | null): GlobalSearchSort {
  return (raw || "").trim().toLowerCase() === "newest" ? "newest" : "relevance";
}

function parseGlobalSearchDate(raw: string | null): GlobalSearchDateWindow {
  const v = (raw || "").trim().toLowerCase();
  if (v === "7d" || v === "30d" || v === "90d" || v === "365d") return v;
  return "all";
}

export function parseRoute(rawHash: string): WireRoute {
  const stripped = (rawHash || "").replace(/^#/, "");
  const qIdx = stripped.indexOf("?");
  const rawPath = qIdx === -1 ? stripped : stripped.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? "" : stripped.slice(qIdx + 1);
  const params = new URLSearchParams(rawQuery);
  const segs = rawPath.split("/").filter(Boolean);
  const head = (segs[0] || "").toLowerCase();

  switch (head) {
    case "search":
      return {
        tab: "search",
        chatFilter: "all",
        q: params.get("q") || "",
        searchType: parseGlobalSearchType(params.get("type")),
        searchSort: parseGlobalSearchSort(params.get("sort")),
        searchDate: parseGlobalSearchDate(params.get("date")),
        withNotes: params.get("notes") === "1",
        withMedia: params.get("media") === "1",
        fromMe: params.get("mine") === "1",
      };
    case "chats": {
      const chatId = segs[1] ? safeDecode(segs[1]) : undefined;
      const isMembers = Boolean(chatId && segs[2]?.toLowerCase() === "members");
      const topic =
        !isMembers && chatId && segs[2]?.toLowerCase() === "topic" && segs.length >= 4
          ? safeDecode(segs.slice(3).join("/"))
          : undefined;
      const rawMsg = params.get("msg");
      return {
        tab: "chats",
        chatId,
        msgId: chatId && !isMembers && rawMsg ? rawMsg.trim() : undefined,
        topic,
        members: isMembers,
        chatFilter: parseChatFilter(params.get("type")),
        note: Boolean(chatId && !isMembers && params.get("note") === "1"),
        q: params.get("q") || "",
        tq: params.get("tq") || "",
        mq: params.get("mq") || "",
      };
    }
    case "contacts": {
      const contactId = segs[1] ? safeDecode(segs[1]) : undefined;
      return {
        tab: "contacts",
        chatFilter: "all",
        contactId,
        q: params.get("q") || "",
      };
    }
    case "messages":
      return {
        tab: "messages",
        chatFilter: "all",
        q: params.get("q") || "",
      };
    case "import":
      return { tab: "import", chatFilter: "all" };
    case "connect":
      return { tab: "connect", chatFilter: "all" };
    case "guide":
      return { tab: "guide", chatFilter: "all", topic: params.get("topic") || undefined };
    default:
      return {
        tab: "overview",
        chatFilter: "all",
        index: parseSearchIndex(params.get("index")),
        q: params.get("q") || "",
      };
  }
}

export function buildHash(route: Partial<WireRoute> & { tab: Tab }): string {
  const params = new URLSearchParams();
  switch (route.tab) {
    case "search": {
      if (route.q && route.q.trim()) params.set("q", route.q.trim());
      if (route.searchType) params.set("type", route.searchType);
      if (route.searchSort && route.searchSort !== "relevance") params.set("sort", route.searchSort);
      if (route.searchDate && route.searchDate !== "all") params.set("date", route.searchDate);
      if (route.withNotes) params.set("notes", "1");
      if (route.withMedia) params.set("media", "1");
      if (route.fromMe) params.set("mine", "1");
      const qs = params.toString();
      return qs ? `#/search?${qs}` : "#/search";
    }
    case "chats": {
      let path = "#/chats";
      if (route.chatId) {
        path += `/${encodeURIComponent(route.chatId)}`;
        if (route.members) {
          path += "/members";
        } else if (route.topic) {
          path += `/topic/${encodeURIComponent(route.topic)}`;
        }
      }
      if (route.msgId && route.msgId.trim() && route.chatId && !route.members) {
        params.set("msg", route.msgId.trim());
      }
      if (route.chatFilter && route.chatFilter !== "all") {
        params.set("type", route.chatFilter);
      }
      if (route.q && route.q.trim()) {
        params.set("q", route.q.trim());
      }
      if (route.tq && route.tq.trim()) {
        params.set("tq", route.tq.trim());
      }
      if (route.mq && route.mq.trim()) {
        params.set("mq", route.mq.trim());
      }
      if (route.note && route.chatId && !route.members) {
        params.set("note", "1");
      }
      const qs = params.toString();
      return qs ? `${path}?${qs}` : path;
    }
    case "contacts": {
      let path = "#/contacts";
      if (route.contactId) {
        path += `/${encodeURIComponent(route.contactId)}`;
      }
      if (route.q && route.q.trim()) {
        params.set("q", route.q.trim());
      }
      const qs = params.toString();
      return qs ? `${path}?${qs}` : path;
    }
    case "messages": {
      if (route.q && route.q.trim()) {
        params.set("q", route.q.trim());
      }
      const qs = params.toString();
      return qs ? `#/messages?${qs}` : "#/messages";
    }
    case "import":
      return "#/import";
    case "connect":
      return "#/connect";
    case "guide": {
      if (route.topic && route.topic.trim()) {
        params.set("topic", route.topic.trim());
      }
      const qs = params.toString();
      return qs ? `#/guide?${qs}` : "#/guide";
    }
    default: {
      if (route.index && route.index !== "messages") {
        params.set("index", route.index);
      }
      if (route.q && route.q.trim()) {
        params.set("q", route.q.trim());
      }
      const qs = params.toString();
      return qs ? `#/?${qs}` : "#/";
    }
  }
}
