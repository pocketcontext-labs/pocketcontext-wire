import { describe, expect, it } from "vitest";
import {
  buildSidebarSignature,
  canFastSkipSidebarChat,
  defaultAutopilotConfig,
  detectTelegramVariantFromURL,
  evaluateVisibleMessagesAgainstWatermark,
  extractSidebarSnapshot,
  isBlockedTelegramURL,
  isMessageAlreadyStored,
  isRateLimitHTTPStatus,
  mergeChatWatermark,
  parseNumericMessageUID,
  pruneAttempted,
  sanitizeAutopilotConfig,
  selectedKindsList,
  type ChatWatermark,
} from "./autopilot";

describe("Wire autopilot helpers", () => {
  it("detects Telegram variant cleanly", () => {
    expect(detectTelegramVariantFromURL("https://web.telegram.org/k/#-100123")).toBe("k");
    expect(detectTelegramVariantFromURL("https://web.telegram.org/a/#@wire")).toBe("a");
    expect(detectTelegramVariantFromURL("https://example.com/")).toBe("k");
  });

  it("detects blocked/off-origin Telegram redirects", () => {
    expect(isBlockedTelegramURL("https://web.telegram.org/k/#-100123456")).toBeNull();
    expect(isBlockedTelegramURL("https://web.telegram.org/a/#@pocketcontext")).toBeNull();
    expect(isBlockedTelegramURL("about:blank")).toBeNull();
    expect(isBlockedTelegramURL("https://telegram.org/auth")).toContain("redirected away");
    expect(isBlockedTelegramURL("https://web.telegram.org/login")).toContain("/login");
  });

  it("flags HTTP 420 and 429 as rate-limit circuit breakers", () => {
    expect(isRateLimitHTTPStatus(429)).toBe(true);
    expect(isRateLimitHTTPStatus(420)).toBe(true);
    expect(isRateLimitHTTPStatus(200)).toBe(false);
  });

  it("prunes expired attempted entries", () => {
    const now = 1_700_000_000_000;
    const pruned = pruneAttempted(
      {
        "tg:111": now - 1000,
        "tg:old": now - 10 * 24 * 60 * 60 * 1000,
      },
      now,
    );
    expect(Object.keys(pruned)).toEqual(["tg:111"]);
  });

  it("sanitizes autopilot config bounds and reports selected kinds", () => {
    const base = defaultAutopilotConfig();
    const next = sanitizeAutopilotConfig(
      { settleMs: 100, scrollSteps: 99, skipUnread: true, skipUnchanged: false, kinds: { ...base.kinds, channels: false } },
      base,
    );
    expect(next.settleMs).toBe(800);
    expect(next.scrollSteps).toBe(30);
    expect(next.skipUnread).toBe(true);
    expect(next.skipUnchanged).toBe(false);
    expect(selectedKindsList(next)).toEqual(["dms", "groups", "contacts"]);
  });

  it("parses numeric and decimal Telegram message UIDs", () => {
    expect(parseNumericMessageUID("18492")).toBe(18492);
    expect(parseNumericMessageUID("18492.1")).toBe(18492.1);
    expect(parseNumericMessageUID("abc")).toBeNull();
    expect(parseNumericMessageUID("")).toBeNull();
  });

  it("fast-skips unchanged synced chats in the sidebar, but opens unread/changed/wiped chats", () => {
    const sig = buildSidebarSignature("Sto posizionando Drop Enterprise", "2026-12-25T16:22:00Z");
    const wm: ChatWatermark = {
      message_count: 14,
      latest_msg_uid: "18492",
      known_msg_uids: ["18492", "18491"],
    };
    const localSynced = {
      chatKey: "tg:397420856",
      sidebarSignature: sig,
      latestMsgUid: "18492",
      syncedAt: Date.now(),
    };

    // Unchanged + server has messages -> fast-skip!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-25T16:22:00Z",
          isUnread: false,
        },
        wm,
        localSynced,
        true,
      ),
    ).toBe(true);

    // Unread badge -> must open!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-25T16:22:00Z",
          isUnread: true,
        },
        wm,
        localSynced,
        true,
      ),
    ).toBe(false);

    // New message preview in sidebar -> must open!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Nuovo messaggio appena arrivato",
          lastMessageAt: "2026-12-27T20:55:00Z",
          isUnread: false,
        },
        wm,
        localSynced,
        true,
      ),
    ).toBe(false);

    // Server DB wiped (no watermarks at all) -> never skip!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-25T16:22:00Z",
          isUnread: false,
        },
        undefined,
        localSynced,
        false,
      ),
    ).toBe(false);

    // User unchecked Skip unchanged -> never skip!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-25T16:22:00Z",
          isUnread: false,
        },
        wm,
        localSynced,
        true,
        false,
      ),
    ).toBe(false);
  });

  it("stays midnight-safe when sidebar clock rolls over to day label on the same date", () => {
    const snapToday = extractSidebarSnapshot("Sto posizionando Drop Enterprise", "2026-12-27T16:22:00.000Z", "minute");
    const wm: ChatWatermark = { message_count: 14, latest_msg_uid: "18492" };
    const tracked = {
      chatKey: "tg:397420856",
      dayKey: snapToday.dayKey,
      clock: snapToday.clock,
      preview: snapToday.preview,
      sidebarSignature: buildSidebarSignature("Sto posizionando Drop Enterprise", "2026-12-27T16:22:00.000Z"),
      latestMsgUid: "18492",
      syncedAt: Date.now(),
    };

    // Next day, Telegram displays "Yesterday" (same dayKey, day precision -> no clock) with same preview -> still unchanged!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-27T12:00:00.000Z",
          lastMessagePrecision: "day",
          isUnread: false,
        },
        wm,
        tracked,
        true,
        true,
      ),
    ).toBe(true);

    // Same day, new clock time -> changed!
    expect(
      canFastSkipSidebarChat(
        {
          chatKey: "tg:397420856",
          preview: "Sto posizionando Drop Enterprise",
          lastMessageAt: "2026-12-27T16:25:00.000Z",
          lastMessagePrecision: "minute",
          isUnread: false,
        },
        wm,
        tracked,
        true,
        true,
      ),
    ).toBe(false);
  });

  it("evaluates visible messages for skip, delta-with-overlap, delta-scroll, and full download", () => {
    const wm: ChatWatermark = {
      message_count: 10,
      latest_msg_uid: "100",
      oldest_msg_uid: "91",
      known_msg_uids: ["100", "99", "98", "97"],
    };

    // Fresh chat -> full
    const full = evaluateVisibleMessagesAgainstWatermark(["10", "11", "12"], undefined, false);
    expect(full.action).toBe("full");
    expect(full.latestVisibleUid).toBe("12");
    expect(full.newUids).toEqual(["10", "11", "12"]);

    // Latest visible message (100) is already stored -> SKIP!
    const skip = evaluateVisibleMessagesAgainstWatermark(["97", "98", "99", "100"], wm, false);
    expect(skip.action).toBe("skip");
    expect(skip.newUids).toEqual([]);
    expect(skip.knownOverlap).toBe(true);

    // 2 new messages (101, 102) + overlap (99, 100) visible -> delta with knownOverlap=true (0 scrolls!)
    const deltaOverlap = evaluateVisibleMessagesAgainstWatermark(["99", "100", "101", "102"], wm, false);
    expect(deltaOverlap.action).toBe("delta");
    expect(deltaOverlap.latestVisibleUid).toBe("102");
    expect(deltaOverlap.newUids).toEqual(["101", "102"]);
    expect(deltaOverlap.knownOverlap).toBe(true);

    // Many new messages (120..122), no overlap yet -> delta with knownOverlap=false (scroll until overlap!)
    const deltaNoOverlap = evaluateVisibleMessagesAgainstWatermark(["120", "121", "122"], wm, false);
    expect(deltaNoOverlap.action).toBe("delta");
    expect(deltaNoOverlap.newUids).toEqual(["120", "121", "122"]);
    expect(deltaNoOverlap.knownOverlap).toBe(false);
  });

  it("handles Forum topics with interleaved UIDs accurately without false skips", () => {
    // Supergroup has Topic A synced (UIDs 500, 499), while Topic B (UIDs 420, 419) was not synced yet.
    const forumWm: ChatWatermark = {
      message_count: 2,
      latest_msg_uid: "500",
      oldest_msg_uid: "499",
      known_msg_uids: ["500", "499"],
    };

    // Topic A -> latest 500 is in known_msg_uids -> skip!
    const topicA = evaluateVisibleMessagesAgainstWatermark(["499", "500"], forumWm, true);
    expect(topicA.action).toBe("skip");

    // Topic B -> latest 420 is NOT in known_msg_uids -> delta (NOT falsely skipped despite 420 < 500!)
    const topicB = evaluateVisibleMessagesAgainstWatermark(["419", "420"], forumWm, true);
    expect(topicB.action).toBe("delta");
    expect(topicB.newUids).toEqual(["419", "420"]);
    expect(isMessageAlreadyStored("420", forumWm, true)).toBe(false);
    expect(isMessageAlreadyStored("500", forumWm, true)).toBe(true);
  });

  it("merges newly captured UIDs into existing watermark cleanly", () => {
    const prev: ChatWatermark = {
      message_count: 2,
      latest_msg_uid: "100",
      oldest_msg_uid: "99",
      known_msg_uids: ["100", "99"],
    };
    const merged = mergeChatWatermark(prev, ["101", "102"]);
    expect(merged.latest_msg_uid).toBe("102");
    expect(merged.oldest_msg_uid).toBe("99");
    expect(merged.known_msg_uids).toEqual(["102", "101", "100", "99"]);
    expect(merged.message_count).toBe(4);
  });
});
