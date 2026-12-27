import { describe, expect, it } from "vitest";
import {
  extractChatKeyFromHash,
  extractTelegramFromDOM,
  parseTelegramSubtitle,
  parseTelegramTimeHint,
} from "./dom";

interface FakeEl {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: FakeEl[];
  getAttribute(name: string): string | null;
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
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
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
        if (s.includes("[data-mid]")) {
          const clsPart = s.split("[")[0].replace(/^\./, "");
          return Boolean(n.attrs["data-mid"]) && (!clsPart || classes.includes(clsPart));
        }
        if (s.includes("[data-message-id]")) {
          const clsPart = s.split("[")[0].replace(/^\./, "");
          return Boolean(n.attrs["data-message-id"]) && (!clsPart || classes.includes(clsPart));
        }
        if (s === "a[href]") return n.tag === "a" && Boolean(n.attrs.href);
        if (s === "[data-peer-id]") return Boolean(n.attrs["data-peer-id"]);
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
      node.children.push(span);
    } else {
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
    expect(extractChatKeyFromHash("https://web.telegram.org/a/#@pocketcontext")).toEqual({
      chatKey: "tg:@pocketcontext",
      username: "pocketcontext",
    });
    expect(parseTelegramSubtitle("1,240 subscribers")).toEqual({ chatType: "channel", memberCount: 1240 });
    expect(parseTelegramSubtitle("42 members, 5 online")).toEqual({ chatType: "group", memberCount: 42 });
    expect(parseTelegramTimeHint("1798371000").precision).toBe("exact");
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
});
