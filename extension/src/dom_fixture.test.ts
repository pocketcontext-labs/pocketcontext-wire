// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  extractTelegramFromDOM,
  extractTopicRowTitle,
  findForumTopicRows,
  findOpenForumPanel,
  inspectSidebarRows,
  parseTelegramDateAnchor,
} from "./dom";
import { derivePopupControls, safeRuntimeMessage, shouldSkipUnchangedThread } from "./kit";

const FIXTURE_HTML = fs.readFileSync(
  path.resolve(__dirname, "__fixtures__/tg_web_a.html"),
  "utf8",
);

describe("Telegram Web A happy-dom fixture extraction", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = FIXTURE_HTML;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hidden || this.style.display === "none") {
        return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) };
      }
      const topPx = Number.parseFloat(this.style.top || "0");
      const top = Number.isFinite(topPx) ? topPx : 0;
      return { x: 0, y: top, width: 320, height: 64, top, right: 320, bottom: top + 64, left: 0, toJSON: () => ({}) };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts hashed CSS Module pinned badges, emojis, and unread flags from sidebar rows", () => {
    const rows = inspectSidebarRows(document, Date.parse("2026-12-27T16:00:00Z"));
    expect(rows.map((r) => r.chatKey)).toEqual(["tg:100001", "tg:-100999888777", "tg:-100555444333"]);

    expect(rows[0].title).toBe("Ada Example");
    expect(rows[0].isPinned).toBe(true);
    expect(rows[0].isUnread).toBe(false);
    expect(rows[0].preview).toContain("🚀");
    expect(rows[0].lastMessageStatus).toBe("read");

    expect(rows[1].title).toBe("Builders Guild");
    expect(rows[1].chatType).toBe("group");
    expect(rows[1].isPinned).toBe(false);
    expect(rows[1].isUnread).toBe(true);

    expect(rows[2].chatType).toBe("channel");
    expect(rows[2].lastMessageAt).toContain("2025-12-15");
  });

  it("detects hashed ForumPanel, extracts topics, preserves emojis, strips SVG titles, and isolates reply quotes", () => {
    const forumPanel = findOpenForumPanel(document);
    expect(forumPanel).not.toBeNull();

    const topicRows = findForumTopicRows(forumPanel!);
    expect(topicRows.map((row) => extractTopicRowTitle(row))).toEqual(["General", "Releases"]);

    const batch = extractTelegramFromDOM(
      document,
      "https://web.telegram.org/a/#-100999888777_42",
      Date.parse("2026-12-27T16:00:00Z"),
    );

    expect(batch.topics?.length).toBe(2);
    expect(batch.topics?.[0]).toMatchObject({
      chat_key: "tg:-100999888777",
      topic_id: "1",
      title: "General",
      is_pinned: true,
    });
    expect(batch.topics?.[1]).toMatchObject({
      chat_key: "tg:-100999888777",
      topic_id: "42",
      title: "Releases",
    });

    expect(batch.messages.length).toBe(2);

    const incoming = batch.messages[0];
    expect(incoming.chat_key).toBe("tg:-100999888777");
    expect(incoming.chat_title).toBe("Builders Guild");
    expect(incoming.topic_name).toBe("Releases");
    expect(incoming.sender_name).toBe("Grace Example");
    expect(incoming.reply_sender).toBe("Ada Example");
    expect(incoming.reply_preview).toBe("Did the new CSP test pass?");
    expect(incoming.body).toBe("Yes, zero violations 🔥 ready to ship 🚀");
    expect(incoming.body).not.toContain("ic-check");
    expect(incoming.reactions).toContain("👍");
    expect(incoming.sent_at).toContain("2026-12-27");
    expect(incoming.source).toBe("extension");

    const outgoing = batch.messages[1];
    expect(outgoing.is_from_me).toBe(true);
    expect(outgoing.delivery_status).toBe("read");
    expect(outgoing.link_preview_site).toBe("Example Docs");
    expect(outgoing.link_preview_title).toBe("Wire 0.2.2 Release Notes");
    expect(outgoing.link_preview_url).toBe("https://example.com/wire-v022");
  });

  it("integrates shared kit helpers cleanly (locale numeric dates, popup controls, runtime messaging, midnight skip)", async () => {
    const nowMs = Date.parse("2026-12-27T16:00:00Z");
    const parsedSlash = parseTelegramDateAnchor("27/12/2026", nowMs);
    expect(parsedSlash?.getFullYear()).toBe(2026);
    expect(parsedSlash?.getMonth()).toBe(11);
    expect(parsedSlash?.getDate()).toBe(27);

    const idleControls = derivePopupControls({
      active: true,
      autopilotRunning: false,
      skipUnchanged: true,
      queuedCount: 0,
      syncingNow: false,
      lastError: "",
    });
    expect(idleControls.syncButtonDisabled).toBe(true);
    expect(idleControls.syncButtonLabel).toBe("Synced");
    expect(idleControls.primaryAutopilotLabel).toBe("Start");

    const fallback = await safeRuntimeMessage(
      {
        sendMessage: async () => {
          throw new Error("The message port closed before a response was received.");
        },
      },
      { type: "WIRE_GET_STATE" },
      null,
    );
    expect(fallback).toBeNull();

    const rollover = shouldSkipUnchangedThread(
      { key: "tg:100001", previewHash: "same-preview", timeLabel: "Yesterday" },
      {
        fingerprint: "23:55|same-preview",
        previewHash: "same-preview",
        timeLabel: "23:55",
        messageCount: 12,
        syncedAtMs: nowMs - 2 * 3_600_000,
      },
      { skipUnchanged: true, nowMs },
    );
    expect(rollover).toEqual({ skip: true, reason: "unchanged-midnight-rollover" });
  });
});
