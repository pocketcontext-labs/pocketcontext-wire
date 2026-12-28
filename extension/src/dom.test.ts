import { describe, expect, it } from "vitest";
import {
  extractChatKeyFromHash,
  extractTelegramFromDOM,
  extractTopicRowTitle,
  findForumTopicRows,
  findOpenForumPanel,
  parseTelegramDateAnchor,
  parseTelegramSubtitle,
  parseTelegramTimeHint,
} from "./dom";

interface FakeEl {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: FakeEl[];
  parentElement: FakeEl | null;
  readonly className: string;
  getAttribute(name: string): string | null;
  closest(sel: string): FakeEl | null;
  contains(other: FakeEl | null): boolean;
  querySelector(sel: string): FakeEl | null;
  querySelectorAll(sel: string): FakeEl[];
  readonly textContent: string;
}

function el(tag: string, attrs: Record<string, string> = {}, children: Array<FakeEl | string> = []): FakeEl {
  const node: FakeEl = {
    tag: tag.toLowerCase(),
    attrs,
    text: "",
    children: [],
    parentElement: null,
    get className(): string {
      return this.attrs.class || "";
    },
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    closest(sel: string) {
      const selectors = sel.split(",").map((s) => s.trim());
      let cur: FakeEl | null = this;
      while (cur) {
        const classes = (cur.attrs.class || "").split(/\s+/).filter(Boolean);
        if (
          selectors.some((s) => {
            if (s.startsWith(".")) return s.slice(1).split(".").every((w) => classes.includes(w));
            if (s.startsWith("#")) return cur!.attrs.id === s.slice(1);
            return cur!.tag === s.toLowerCase();
          })
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
    contains(other: FakeEl | null): boolean {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    get textContent(): string {
      if (this.children.length === 0) return this.text;
      return this.children.map((c) => c.textContent).join(" ");
    },
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel: string) {
      const selectors = sel.split(",").map((s) => s.trim());
      const out: FakeEl[] = [];
      const matchSingle = (n: FakeEl, s: string): boolean => {
        const classes = (n.attrs.class || "").split(/\s+/).filter(Boolean);
        // Handle simple descendant selector "A B"
        if (s.includes(" ")) {
          const parts = s.split(/\s+/);
          return matchSingle(n, parts[parts.length - 1]);
        }
        if (s === "[class]") return Boolean(n.attrs.class);
        if (s.startsWith('[class*="')) {
          const needle = s.slice(9, -2);
          return Boolean(n.attrs.class && n.attrs.class.includes(needle));
        }
        if (s.includes("[data-mid]")) {
          const clsPart = s.split("[")[0].replace(/^\./, "");
          return Boolean(n.attrs["data-mid"]) && (!clsPart || classes.includes(clsPart));
        }
        if (s.includes("[data-message-id]")) {
          const clsPart = s.split("[")[0].replace(/^\./, "");
          return Boolean(n.attrs["data-message-id"]) && (!clsPart || classes.includes(clsPart));
        }
        if (s === 'a[href*="#-"]') return n.tag === "a" && Boolean(n.attrs.href?.includes("#-"));
        if (s === "a[href]") return n.tag === "a" && Boolean(n.attrs.href);
        if (s === "img[src]") return n.tag === "img" && Boolean(n.attrs.src);
        if (s.includes("[alt]")) {
          const clsPart = s.split("[")[0].replace(/^img\.?/, "");
          return n.tag === "img" && Boolean(n.attrs.alt) && (!clsPart || classes.includes(clsPart));
        }
        if (s.includes("[src]")) {
          const clsPart = s.split("[")[0].replace(/^img\.?/, "");
          return n.tag === "img" && Boolean(n.attrs.src) && (!clsPart || classes.includes(clsPart));
        }
        if (s === "[data-peer-id]") return Boolean(n.attrs["data-peer-id"]);
        if (s.startsWith("#")) return n.attrs.id === s.slice(1);
        if (s.startsWith("a.")) return n.tag === "a" && classes.includes(s.slice(2));
        if (s.startsWith(".")) {
          const want = s.slice(1).split(".");
          return want.every((w) => classes.includes(w));
        }
        return n.tag === s.toLowerCase();
      };
      const walk = (n: FakeEl) => {
        for (const c of n.children) {
          if (selectors.some((s) => matchSingle(c, s))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  for (const ch of children) {
    if (typeof ch === "string") {
      const span = el("span");
      span.text = ch;
      span.parentElement = node;
      node.children.push(span);
    } else {
      ch.parentElement = node;
      node.children.push(ch);
    }
  }
  return node;
}

describe("Passive Telegram Web DOM extractor", () => {
  it("parses Telegram hashes, subtitles, and timestamps", () => {
    expect(extractChatKeyFromHash("https://web.telegram.org/k/#-1001234567890")).toEqual({
      chatKey: "tg:-1001234567890",
      username: "",
    });
    expect(extractChatKeyFromHash("https://web.telegram.org/a/#-1001234567890_42")).toEqual({
      chatKey: "tg:-1001234567890",
      username: "",
      topicId: "42",
    });
    expect(extractChatKeyFromHash("https://web.telegram.org/a/#@pocketcontext")).toEqual({
      chatKey: "tg:@pocketcontext",
      username: "pocketcontext",
    });
    expect(parseTelegramSubtitle("1,240 subscribers")).toEqual({ chatType: "channel", memberCount: 1240 });
    expect(parseTelegramSubtitle("1.2K subscribers")).toEqual({ chatType: "channel", memberCount: 1200 });
    expect(parseTelegramSubtitle("2.5M subscribers")).toEqual({ chatType: "channel", memberCount: 2500000 });
    expect(parseTelegramSubtitle("145 members")).toEqual({ chatType: "group", memberCount: 145 });
    expect(parseTelegramSubtitle("42 members, 5 online")).toEqual({ chatType: "group", memberCount: 42 });
    expect(parseTelegramTimeHint("1798371000").precision).toBe("exact");
    expect(parseTelegramTimeHint("Dec 26", Date.parse("2026-12-27T18:00:00Z")).precision).toBe("day");
    expect(parseTelegramTimeHint("Mon", Date.parse("2026-12-27T18:00:00Z")).precision).toBe("day");
    expect(parseTelegramTimeHint("15.12.2025").precision).toBe("day");
  });

  it("extracts chats, contacts, and messages from Telegram Web K DOM", () => {
    const root = el("div", {}, [
      el("a", { class: "chatlist-chat", "data-peer-id": "-1001234567890", href: "#-1001234567890" }, [
        el("span", { class: "peer-title" }, ["PocketContext Builders"]),
        el("span", { class: "user-last-message" }, ["Wire is live!"]),
      ]),
      el("div", { class: "chat-info-container", "data-peer-id": "-1001234567890" }, [
        el("span", { class: "peer-title" }, ["PocketContext Builders"]),
        el("span", { class: "subtitle" }, ["42 members"]),
      ]),
      el("div", { class: "bubble is-in", "data-mid": "501", "data-timestamp": "1798371000", "data-peer-id": "998877" }, [
        el("div", { class: "name" }, [el("span", { class: "peer-title" }, ["Ada Lovelace"])]),
        el("div", { class: "translatable-message" }, ["Hello from Telegram Web K!"]),
        el("span", { class: "time-inner" }, ["11:30"]),
      ]),
      el("div", { class: "bubble is-out", "data-mid": "502", "data-timestamp": "1798371060" }, [
        el("div", { class: "translatable-message" }, ["Glad Wire captured it passively."]),
        el("span", { class: "time-inner" }, ["11:31"]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/k/#-1001234567890",
    );

    expect(batch.chats).toHaveLength(1);
    expect(batch.chats[0].chat_key).toBe("tg:-1001234567890");
    expect(batch.chats[0].chat_type).toBe("group");
    expect(batch.chats[0].member_count).toBe(42);
    expect(batch.messages).toHaveLength(2);
    expect(batch.messages[0].message_uid).toBe("501");
    expect(batch.messages[0].sender_name).toBe("Ada Lovelace");
    expect(batch.messages[0].body).toBe("Hello from Telegram Web K!");
    expect(batch.messages[0].is_from_me).toBe(false);
    expect(batch.messages[1].is_from_me).toBe(true);
    expect(batch.contacts).toHaveLength(1);
    expect(batch.contacts[0].full_name).toBe("Ada Lovelace");
  });

  it("extracts messages from Telegram Web A DOM", () => {
    const root = el("div", {}, [
      el("div", { class: "ChatInfo" }, [
        el("h3", { class: "fullName" }, ["Grace Hopper"]),
        el("span", { class: "status" }, ["last seen recently"]),
      ]),
      el("div", { class: "Message", "data-message-id": "77" }, [
        el("div", { class: "text-content" }, ["Ships are safe in harbor."]),
        el("span", { class: "message-time", title: "2026-12-27T12:00:00Z" }, ["12:00"]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/a/#@grace_hopper",
    );

    expect(batch.chats).toHaveLength(1);
    expect(batch.chats[0].chat_key).toBe("tg:@grace_hopper");
    expect(batch.messages).toHaveLength(1);
    expect(batch.messages[0].sender_name).toBe("Grace Hopper");
    expect(batch.messages[0].body).toBe("Ships are safe in harbor.");
  });

  it("extracts Web A ForumPanel groups and Forum Topic messages without leaking topics as DMs", () => {
    const root = el("div", {}, [
      el("div", { class: "ListItem Chat chat-item-clickable private" }, [
        el("a", { class: "ListItem-button", href: "#111222" }, [
          el("h3", { class: "fullName" }, ["Valery Lavrentiev"]),
          el("span", { class: "last-message" }, ["Hello!"]),
        ]),
      ]),
      el("div", { class: "ListItem Chat chat-item-clickable group forum" }, [
        el("a", { class: "ListItem-button", href: "#-100999888" }, [
          el("h3", { class: "fullName" }, ["Circuit (prev. w3.hub) Members"]),
          el("span", { class: "last-message" }, ["General Chat Aditya: Hey folks"]),
        ]),
      ]),
      el("div", { class: "ForumPanel" }, [
        el("div", { class: "ChatInfo" }, [
          el("h3", { class: "fullName" }, ["Circuit (prev. w3.hub) Members"]),
          el("span", { class: "status" }, ["145 members"]),
        ]),
        el("div", { class: "ListItem Topic" }, [
          el("a", { class: "ListItem-button", href: "#-100999888_1" }, [
            el("h3", { class: "fullName" }, ["General Chat"]),
          ]),
        ]),
      ]),
      el("div", { id: "MiddleColumn" }, [
        el("div", { class: "MiddleHeader" }, [
          el("div", { class: "ChatInfo" }, [
            el("h3", { class: "fullName" }, ["General Chat"]),
            el("span", { class: "status" }, ["145 members"]),
          ]),
        ]),
        el("div", { class: "Message", "data-message-id": "901" }, [
          el("span", { class: "message-title" }, ["Aditya"]),
          el("div", { class: "text-content" }, ["Hey folks, hope y'all had a merry Christmas!"]),
          el("span", { class: "message-time" }, ["17:06"]),
        ]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/a/#-100999888_1",
    );

    expect(batch.chats).toHaveLength(2);
    const valery = batch.chats.find((c) => c.chat_key === "tg:111222");
    const circuit = batch.chats.find((c) => c.chat_key === "tg:-100999888");
    expect(valery?.chat_type).toBe("dm");
    expect(circuit?.chat_type).toBe("group");
    expect(circuit?.title).toBe("Circuit (prev. w3.hub) Members");
    expect(circuit?.member_count).toBe(145);
    expect(batch.messages).toHaveLength(1);
    expect(batch.messages[0].chat_key).toBe("tg:-100999888");
    expect(batch.messages[0].chat_title).toBe("Circuit (prev. w3.hub) Members");
    expect(batch.messages[0].topic_name).toBe("General Chat");
    expect(batch.messages[0].sender_name).toBe("Aditya");
  });

  it("detects hashed CSS-module Web A ForumPanel with inner .chat-list and extracts topic metadata", () => {
    const root = el("div", {}, [
      el("div", { id: "LeftColumn" }, [
        el("div", { id: "LeftMain" }, [
          el("div", { id: "LeftMainHeader" }, [el("input", { id: "telegram-search-input" })]),
          el("div", { class: "chat-list" }, [
            el("div", { class: "ListItem Chat chat-item-clickable group" }, [
              el("a", { class: "ListItem-button", href: "#-100999888" }, [
                el("h3", { class: "fullName" }, ["Circuit (prev. w3.hub) Members"]),
              ]),
            ]),
          ]),
        ]),
        // Production Web A hashed CSS module ForumPanel containing its own `.chat-list` for topics!
        el("div", { class: "x9a2b3" }, [
          el("div", { class: "header" }, [
            el("button", { "aria-label": "Close" }, [el("i", { class: "icon icon-close" })]),
            el("div", { class: "ChatInfo" }, [
              el("h3", { class: "fullName" }, ["Circuit (prev. w3.hub) Members"]),
              el("span", { class: "status" }, ["145 members"]),
            ]),
          ]),
          el("div", { class: "chat-list custom-scroll" }, [
            el("div", { class: "ListItem c7d8e9", style: "top: 72px;" }, [
              el("a", { class: "ListItem-button", href: "#-100999888_2" }, [
                el("h3", { class: "fullName" }, ["Announcements"]),
                el("span", { class: "last-message" }, ["Kushal: Holiday Mode Activated"]),
              ]),
            ]),
            el("div", { class: "ListItem c7d8e9", style: "top: 0px;" }, [
              el("a", { class: "ListItem-button", href: "#-100999888_1" }, [
                el("h3", { class: "fullName" }, ["# General Chat"]),
                el("span", { class: "last-message" }, ["Aditya: Hey folks"]),
                el("i", { class: "icon icon-pinned" }),
              ]),
            ]),
          ]),
        ]),
      ]),
      el("div", { id: "MiddleColumn" }, [
        el("div", { class: "MiddleHeader" }, [
          el("div", { class: "ChatInfo" }, [
            el("h3", { class: "fullName" }, ["Announcements"]),
            el("span", { class: "status" }, ["145 members"]),
          ]),
        ]),
        el("div", { class: "Message", "data-message-id": "902" }, [
          el("div", { class: "Avatar size-small" }, [
            el("img", { class: "Avatar__media", src: "blob:https://web.telegram.org/kushal-avatar" }),
          ]),
          el("span", { class: "message-title" }, ["Kushal"]),
          el("div", { class: "Media" }, [
            el("img", { class: "full-media", src: "blob:https://web.telegram.org/photo-attachment" }),
          ]),
          el("div", { class: "text-content" }, ["Holiday Mode Activated: Dec 23 - Jan 3"]),
          el("span", { class: "message-time" }, ["14:00"]),
        ]),
      ]),
    ]);

    const panel = findOpenForumPanel(root as unknown as Document);
    expect(panel).not.toBeNull();
    const topics = findForumTopicRows(panel!);
    expect(topics.map((t) => extractTopicRowTitle(t))).toEqual(["General Chat", "Announcements"]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/a/#-100999888_2",
    );
    expect(batch.chats).toHaveLength(1);
    expect(batch.chats[0].chat_key).toBe("tg:-100999888");
    expect(batch.chats[0].title).toBe("Circuit (prev. w3.hub) Members");
    expect(batch.chats[0].member_count).toBe(145);
    expect(batch.topics?.map((t) => t.title)).toEqual(["General Chat", "Announcements"]);
    expect(batch.topics?.[0].is_pinned).toBe(true);
    expect(batch.topics?.[0].topic_id).toBe("1");
    expect(batch.topics?.[1].topic_id).toBe("2");
    expect(batch.messages).toHaveLength(1);
    expect(batch.messages[0].chat_key).toBe("tg:-100999888");
    expect(batch.messages[0].topic_name).toBe("Announcements");
    expect(batch.messages[0].sender_name).toBe("Kushal");
    expect(batch.contacts.find((c) => c.full_name === "Kushal")?.avatar_url).toBe(
      "blob:https://web.telegram.org/kushal-avatar",
    );
  });

  it("extracts group members with avatars, roles, and statuses from #RightColumn", () => {
    const root = el("div", {}, [
      el("div", { id: "MiddleColumn" }, [
        el("div", { class: "MiddleHeader" }, [
          el("div", { class: "ChatInfo", "data-peer-id": "-100999888" }, [
            el("h3", { class: "fullName" }, ["Circuit (prev. w3.hub) Members"]),
            el("span", { class: "status" }, ["145 members"]),
          ]),
        ]),
      ]),
      el("div", { id: "RightColumn" }, [
        el("div", { class: "ListItem chat-item-clickable", "data-peer-id": "445566" }, [
          el("div", { class: "Avatar" }, [
            el("img", { src: "blob:https://web.telegram.org/quinn-avatar" }),
          ]),
          el("h3", { class: "fullName" }, ["Quinn | Circuit"]),
          el("span", { class: "admin-title" }, ["Circuit admin"]),
          el("span", { class: "status" }, ["last seen recently"]),
        ]),
        el("div", { class: "ListItem chat-item-clickable", "data-peer-id": "778899" }, [
          el("div", { class: "Avatar" }, [
            el("img", { src: "blob:https://web.telegram.org/nazarii-avatar" }),
          ]),
          el("h3", { class: "fullName" }, ["Nazarii"]),
          el("span", { class: "status" }, ["online"]),
        ]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/a/#-100999888",
    );
    expect(batch.members).toHaveLength(2);
    expect(batch.members?.[0]).toMatchObject({
      chat_key: "tg:-100999888",
      telegram_id: "445566",
      full_name: "Quinn | Circuit",
      role: "Circuit admin",
      status_text: "last seen recently",
      avatar_url: "blob:https://web.telegram.org/quinn-avatar",
    });
    expect(batch.members?.[1]).toMatchObject({
      chat_key: "tg:-100999888",
      telegram_id: "778899",
      full_name: "Nazarii",
      status_text: "online",
      avatar_url: "blob:https://web.telegram.org/nazarii-avatar",
    });
  });

  it("extracts clean quotes without misattributing sender, inline media thumbs, link previews, reactions, and read ticks", () => {
    const root = el("div", {}, [
      el("div", { id: "MiddleColumn" }, [
        el("div", { class: "MiddleHeader" }, [
          el("div", { class: "ChatInfo", "data-peer-id": "397420856" }, [
            el("h3", { class: "fullName" }, ["Luca Bertelli"]),
            el("span", { class: "status" }, ["last seen 4 hours ago"]),
          ]),
        ]),
        // Incoming reply from Luca Bertelli quoting Alberto
        el("div", { class: "Message", "data-message-id": "1001" }, [
          el("div", { class: "EmbeddedMessage" }, [
            el("span", { class: "message-title" }, ["Alberto"]),
            el("span", { class: "message-text" }, ["L'altro business e' la consulenza"]),
          ]),
          el("div", { class: "text-content" }, ["Sì, come quando volevano tutti un sito web"]),
          el("div", { class: "MessageMeta" }, [el("span", { class: "message-time" }, ["09:04"])]),
        ]),
        // Outgoing message with screenshot image, link preview, reaction emoji, and double-check read tick
        el("div", { class: "Message own", "data-message-id": "1002" }, [
          el("div", { class: "Media" }, [
            el("img", { class: "full-media", src: "blob:https://web.telegram.org/drop-screenshot" }),
          ]),
          el("div", { class: "WebPage" }, [
            el("div", { class: "site-name" }, ["YouTube"]),
            el("div", { class: "site-title" }, ["Airbnb Founder Story"]),
            el("a", { href: "https://www.youtube.com/watch?v=-LVH0btraJ8" }, ["YouTube"]),
          ]),
          el("div", { class: "text-content" }, ["Sto posizionando Drop Enterprise come alternativa a n8n."]),
          el("div", { class: "Reactions" }, [
            el("button", { class: "ReactionButton" }, [
              el("img", { class: "emoji", alt: "🔥" }),
              el("span", { class: "counter" }, ["1"]),
            ]),
          ]),
          el("div", { class: "MessageMeta" }, [
            el("span", { class: "message-time" }, ["16:22"]),
            el("i", { class: "icon icon-message-read" }),
          ]),
        ]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(
      root as unknown as Document,
      "https://web.telegram.org/a/#397420856",
    );
    expect(batch.messages).toHaveLength(2);
    // Reply message must keep sender_name = "Luca Bertelli" (NOT "Alberto" from EmbeddedMessage!)
    expect(batch.messages[0].sender_name).toBe("Luca Bertelli");
    expect(batch.messages[0].reply_sender).toBe("Alberto");
    expect(batch.messages[0].reply_preview).toBe("L'altro business e' la consulenza");

    // Outgoing message has image thumb, link preview, reaction JSON, and read checkmark
    expect(batch.messages[1].is_from_me).toBe(true);
    expect(batch.messages[1].media_thumb_url).toBe("blob:https://web.telegram.org/drop-screenshot");
    expect(batch.messages[1].link_preview_site).toBe("YouTube");
    expect(batch.messages[1].link_preview_title).toBe("Airbnb Founder Story");
    expect(batch.messages[1].reactions).toBe(JSON.stringify([{ emoji: "🔥", count: 1 }]));
    expect(batch.messages[1].delivery_status).toBe("read");
  });

  it("preserves virtualized Web A visual order, pinned chats, and date-anchored message timestamps", () => {
    const nowMs = Date.parse("2026-12-27T18:00:00Z");
    const anchor = parseTelegramDateAnchor("December 8", nowMs);
    expect(anchor).not.toBeNull();
    const anchoredTime = parseTelegramTimeHint("06:52 PM", nowMs, anchor);
    expect(anchoredTime.precision).toBe("date_minute");
    expect(anchoredTime.iso.startsWith("2026-12-08T")).toBe(true);

    // DOM order is intentionally reversed from visual `top` order (simulating virtualized Telegram list).
    const root = el("div", {}, [
      el("div", { class: "ListItem Chat chat-item-clickable group", style: "top: 288px;" }, [
        el("a", { class: "ListItem-button", href: "#-1004" }, [
          el("h3", { class: "fullName" }, ["Circuit Members"]),
          el("span", { class: "last-message" }, ["Hello"]),
          el("div", { class: "ChatBadge unread" }, ["2"]),
        ]),
      ]),
      el("div", { class: "ListItem Chat chat-item-clickable private", style: "top: 144px;" }, [
        el("a", { class: "ListItem-button", href: "#555" }, [
          el("h3", { class: "fullName" }, ["Quinn | Circuit"]),
          el("span", { class: "last-message" }, ["https://t.me/+test"]),
          el("div", { class: "ChatBadge" }, [el("i", { class: "icon" })]),
        ]),
      ]),
      el("div", { class: "ListItem Chat chat-item-clickable private", style: "top: 72px;" }, [
        el("a", { class: "ListItem-button", href: "#397420856" }, [
          el("h3", { class: "fullName" }, ["Luca Bertelli"]),
          el("span", { class: "last-message" }, ["Drop Enterprise"]),
          el("div", { class: "ChatBadge_pinned__abc" }, [el("i", { class: "icon icon-pinned" })]),
        ]),
      ]),
      el("div", { class: "ListItem Chat chat-item-clickable private", style: "top: 0px;" }, [
        el("a", { class: "ListItem-button", href: "#111" }, [
          el("h3", { class: "fullName" }, ["Valery Lavrentiev"]),
          el("span", { class: "last-message" }, ["🎉"]),
          el("i", { class: "icon icon-pinned-chat" }),
        ]),
      ]),
    ]);

    const batch = extractTelegramFromDOM(root as unknown as Document, "https://web.telegram.org/a/", nowMs);
    expect(batch.chats.map((c) => c.title)).toEqual([
      "Valery Lavrentiev",
      "Luca Bertelli",
      "Quinn | Circuit",
      "Circuit Members",
    ]);
    expect(batch.chats.map((c) => c.is_pinned)).toEqual([true, true, true, false]);
    expect(batch.chats[0].list_order).toBe(1);
    expect(batch.chats[1].list_order).toBe(73);
    expect(batch.chats[2].list_order).toBe(145);
    expect(batch.chats[3].list_order).toBe(289);
  });
});
