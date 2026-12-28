// Pure state definitions, URL safety validators, rate-limit circuit breakers,
// incremental watermark skip/delta engine, and config helpers for the opt-in
// PocketContext Wire Autopilot (full-speed ON/OFF, Echo-parity Skip unchanged).

import { shouldSkipUnchangedThread } from "./kit";

export type EnrichmentKind = "dms" | "groups" | "channels" | "contacts";

export const ALL_ENRICHMENT_KINDS: EnrichmentKind[] = [
  "dms",
  "groups",
  "channels",
  "contacts",
];

export type AutopilotStatus = "idle" | "running" | "blocked";
export type TelegramVariant = "k" | "a";

export interface EnrichmentItem {
  key: string;
  kind: EnrichmentKind;
  url: string;
  priority: number;
}

export interface ChatWatermark {
  message_count: number;
  latest_msg_uid?: string;
  oldest_msg_uid?: string;
  known_msg_uids?: string[];
  last_message_at?: string;
}

export interface SidebarSnapshot {
  dayKey: string;  // local YYYY-MM-DD parsed from sidebar timestamp (midnight-safe)
  clock: string;   // local HH:MM when sidebar shows a clock time, else ""
  preview: string; // normalized last message preview visible in sidebar
}

export interface LocalSyncedChat {
  chatKey: string;
  dayKey?: string;
  clock?: string;
  preview?: string;
  sidebarSignature: string;
  latestMsgUid: string;
  emptyHistory?: boolean;
  syncVersion?: number;
  syncedAt: number;
}

export const CURRENT_GROUP_SYNC_VERSION = 2;

export interface AutopilotConfig {
  settleMs: number;
  scrollSteps: number;
  kinds: Record<EnrichmentKind, boolean>;
  skipUnread: boolean;
  skipUnchanged: boolean;
}

export interface AutopilotStepRequest {
  attemptedKeys: string[];
  kinds: Record<EnrichmentKind, boolean>;
  settleMs: number;
  scrollSteps: number;
  skipUnread: boolean;
  skipUnchanged: boolean;
  resetSidebarTop?: boolean;
  chatWatermarks?: Record<string, ChatWatermark>;
  localSynced?: Record<string, LocalSyncedChat>;
}

export interface AutopilotStepResult {
  ok: boolean;
  exhausted?: boolean;
  canceled?: boolean;
  blockedReason?: string;
  visitedKey?: string;
  effectiveChatKey?: string;
  visitedLabel?: string;
  chatType?: string;
  action?: "synced" | "delta" | "skipped";
  skipReason?: string;
  skippedSidebarKeys?: string[];
  sidebarSignature?: string;
  sidebarSnapshot?: SidebarSnapshot;
  latestMsgUid?: string;
  capturedMsgUids?: string[];
  messagesExtracted?: number;
  newMessagesSent?: number;
  topicsVisited?: number;
  topicsSkipped?: number;
  scrollRounds?: number;
  skippedUnread?: number;
  error?: string;
}

export interface AutopilotState {
  status: AutopilotStatus;
  dayKey: string;
  visitedToday: number;
  skippedToday: number;
  skippedUnchangedInRun: number;
  tabId: number | null;
  serverCounts: Record<EnrichmentKind, number>;
  lastVisitedPath: string;
  lastActionAt: string;
  lastMessage: string;
  blockedReason: string;
}

export type AttemptedMap = Record<string, number>;

export const DEFAULT_ATTEMPTED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function defaultAutopilotConfig(): AutopilotConfig {
  return {
    settleMs: 1_800,
    scrollSteps: 8,
    kinds: {
      dms: true,
      groups: true,
      channels: true,
      contacts: true,
    },
    skipUnread: false,
    skipUnchanged: true,
  };
}

export function defaultAutopilotState(dayKey: string): AutopilotState {
  return {
    status: "idle",
    dayKey,
    visitedToday: 0,
    skippedToday: 0,
    skippedUnchangedInRun: 0,
    tabId: null,
    serverCounts: {
      dms: 0,
      groups: 0,
      channels: 0,
      contacts: 0,
    },
    lastVisitedPath: "",
    lastActionAt: "",
    lastMessage: "Idle. Downloads changed/new chats newest → oldest until you Stop.",
    blockedReason: "",
  };
}

export function selectedKindsList(cfg: AutopilotConfig): EnrichmentKind[] {
  return ALL_ENRICHMENT_KINDS.filter((k) => Boolean(cfg.kinds[k]));
}

export function isRateLimitHTTPStatus(status: number): boolean {
  return status === 429 || status === 420;
}

export function detectTelegramVariantFromURL(rawUrl: string | undefined): TelegramVariant {
  if (!rawUrl) return "k";
  try {
    const u = new URL(rawUrl);
    if (u.hostname.toLowerCase() === "web.telegram.org" && (u.pathname === "/a" || u.pathname.startsWith("/a/"))) {
      return "a";
    }
  } catch {
    // ignore
  }
  return "k";
}

/**
 * Returns a human-readable circuit-breaker reason if Telegram redirected the
 * tab to an unexpected login/auth page or off web.telegram.org; otherwise null.
 */
export function isBlockedTelegramURL(rawUrl: string): string | null {
  if (!rawUrl || rawUrl === "about:blank") return null;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host !== "web.telegram.org") {
      return `Circuit breaker: redirected away from web.telegram.org (${host})`;
    }
    const lowPath = u.pathname.toLowerCase();
    if (lowPath.includes("/login") || lowPath.includes("/auth")) {
      return `Circuit breaker: Telegram redirected to ${lowPath}`;
    }
    return null;
  } catch {
    return null;
  }
}

export function pruneAttempted(
  attempted: AttemptedMap,
  nowMs: number,
  ttlMs: number = DEFAULT_ATTEMPTED_TTL_MS,
): AttemptedMap {
  const out: AttemptedMap = {};
  for (const [k, ts] of Object.entries(attempted || {})) {
    if (typeof ts === "number" && nowMs - ts < ttlMs) {
      out[k] = ts;
    }
  }
  return out;
}

export function sanitizeAutopilotConfig(partial: Partial<AutopilotConfig>, base: AutopilotConfig): AutopilotConfig {
  return {
    settleMs:
      typeof partial.settleMs === "number" && Number.isFinite(partial.settleMs)
        ? Math.min(10_000, Math.max(800, Math.floor(partial.settleMs)))
        : base.settleMs,
    scrollSteps:
      typeof partial.scrollSteps === "number" && Number.isFinite(partial.scrollSteps)
        ? Math.min(30, Math.max(0, Math.floor(partial.scrollSteps)))
        : base.scrollSteps,
    kinds: {
      ...base.kinds,
      ...(partial.kinds || {}),
    },
    skipUnread:
      typeof partial.skipUnread === "boolean"
        ? partial.skipUnread
        : base.skipUnread,
    skipUnchanged:
      typeof partial.skipUnchanged === "boolean"
        ? partial.skipUnchanged
        : base.skipUnchanged,
  };
}

// --- Incremental Skip & Watermark Engine ---

/**
 * Parses a Telegram message UID ("18492" or Web A album UID "18492.1") into a
 * comparable finite number, or null if non-numeric.
 */
export function parseNumericMessageUID(uid: string | undefined | null): number | null {
  const s = (uid || "").trim();
  if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function normalizeSidebarPreview(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .replace(/[\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u202f\u00a0]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140)
    .toLowerCase();
}

/**
 * Extracts a midnight-safe sidebar snapshot ({ dayKey, clock, preview }) from a
 * chat row's ISO timestamp, timestamp precision, and preview text.
 */
export function extractSidebarSnapshot(
  preview: string | undefined,
  lastMessageAt: string | undefined,
  precision?: string,
): SidebarSnapshot {
  const normPreview = normalizeSidebarPreview(preview);
  const ts = (lastMessageAt || "").trim();
  if (!ts) {
    return { dayKey: "", clock: "", preview: normPreview };
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) {
    return { dayKey: ts.slice(0, 10), clock: "", preview: normPreview };
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const dayKey = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hasClock = precision === "minute" || precision === "exact" || precision === "date_minute";
  const clock = hasClock ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
  return { dayKey, clock, preview: normPreview };
}

/**
 * Builds a deterministic sidebar signature from a chat row's visible preview and
 * timestamp so unchanged chats can be fast-skipped without clicking.
 */
export function buildSidebarSignature(preview: string | undefined, lastMessageAt: string | undefined): string {
  const normPrev = normalizeSidebarPreview(preview);
  const normTs = (lastMessageAt || "").trim().slice(0, 16);
  if (!normPrev && !normTs) return "";
  return `${normTs}|${normPrev}`;
}

/**
 * Returns true if a chat row in the Telegram sidebar can be fast-skipped before
 * clicking (midnight-safe, Echo-parity Skip unchanged):
 *  - Respects skipUnchanged toggle (returns false if disabled).
 *  - Never skips unread chats.
 *  - Never skips if the server DB appears empty (no watermarks at all).
 *  - Requires a prior completed sync whose dayKey, clock (midnight-safe), and
 *    preview match, AND either server-confirmed stored messages (message_count > 0)
 *    or a previously verified empty chat history (e.g. "History was cleared").
 */
export function canFastSkipSidebarChat(
  row: {
    chatKey: string;
    chatType?: string;
    preview: string;
    lastMessageAt: string;
    lastMessagePrecision?: string;
    isUnread: boolean;
  },
  serverWatermark: ChatWatermark | undefined,
  localSynced: LocalSyncedChat | undefined,
  hasAnyServerWatermarks: boolean,
  skipUnchanged = true,
): boolean {
  if (!skipUnchanged) return false;
  if (!hasAnyServerWatermarks) return false;
  if (!row.chatKey || row.isUnread) return false;
  if (!localSynced) return false;

  const hasStoredMessages = Boolean(serverWatermark && serverWatermark.message_count > 0);
  // Never fast-skip groups/channels with 0 stored messages (e.g. Forum supergroups whose topics haven't synced yet),
  // and re-visit groups once after upgrading to Forum topic sync (syncVersion < CURRENT_GROUP_SYNC_VERSION).
  if (row.chatType === "group" && (localSynced.syncVersion || 0) < CURRENT_GROUP_SYNC_VERSION) {
    return false;
  }
  const allowEmptySkip =
    Boolean(localSynced.emptyHistory) &&
    row.chatType !== "group" &&
    row.chatType !== "channel" &&
    /history was cleared|cronologia cancellata/i.test(row.preview || "");
  if (!hasStoredMessages && !allowEmptySkip) return false;

  // Prefer midnight-safe structured comparison when dayKey/preview are present.
  if (localSynced.dayKey !== undefined || localSynced.preview !== undefined) {
    const cur = extractSidebarSnapshot(row.preview, row.lastMessageAt, row.lastMessagePrecision);
    const trackedPreview = normalizeSidebarPreview(localSynced.preview);
    if (trackedPreview !== cur.preview) return false;
    if (!cur.dayKey && !cur.clock && !cur.preview) return false;
    if ((localSynced.dayKey || "") !== cur.dayKey) return false;
    const trackedClock = localSynced.clock || "";
    if (cur.clock && trackedClock && cur.clock !== trackedClock) return false;
    // Previously tracked without clock (older day) and now shows a clock (new message today) -> changed.
    if (cur.clock && !trackedClock) return false;
    return true;
  }

  // Backward compatibility with earlier sidebarSignature-only entries & midnight rollover via kit.
  if (!localSynced.sidebarSignature) return false;
  const currentSig = buildSidebarSignature(row.preview, row.lastMessageAt);
  if (!currentSig) return false;
  if (currentSig === localSynced.sidebarSignature) return true;
  const sigSep = localSynced.sidebarSignature.indexOf("|");
  const trackedTime = sigSep >= 0 ? localSynced.sidebarSignature.slice(0, sigSep) : "";
  const trackedPrev = sigSep >= 0 ? localSynced.sidebarSignature.slice(sigSep + 1) : "";
  const decision = shouldSkipUnchangedThread(
    {
      key: row.chatKey,
      previewHash: normalizeSidebarPreview(row.preview),
      timeLabel: (row.lastMessageAt || "").trim().slice(0, 16),
      hasUnread: row.isUnread,
    },
    {
      fingerprint: localSynced.sidebarSignature,
      previewHash: normalizeSidebarPreview(localSynced.preview ?? trackedPrev),
      timeLabel: trackedTime,
      messageCount: serverWatermark?.message_count ?? (allowEmptySkip ? 1 : 0),
      syncedAtMs: localSynced.syncedAt,
    },
    { skipUnchanged, skipUnread: false },
  );
  return decision.skip;
}

/**
 * Checks whether a single Telegram message UID is already stored in Wire
 * according to the chat's watermark.
 *
 * For linear chats (DM, standard group, channel), any numeric UID <= latest_msg_uid
 * is already covered by the stored watermark. For Forum topics (interleaved UIDs
 * across multiple topics under the same supergroup chat_key), checks exact
 * membership in known_msg_uids.
 */
export function isMessageAlreadyStored(
  uid: string | undefined | null,
  watermark: ChatWatermark | undefined,
  isForumTopic = false,
): boolean {
  const cleanUid = (uid || "").trim();
  if (!cleanUid || !watermark || watermark.message_count <= 0) return false;

  if (Array.isArray(watermark.known_msg_uids) && watermark.known_msg_uids.includes(cleanUid)) {
    return true;
  }
  if (!isForumTopic) {
    const uNum = parseNumericMessageUID(cleanUid);
    const latestNum = parseNumericMessageUID(watermark.latest_msg_uid);
    if (uNum !== null && latestNum !== null && uNum <= latestNum) {
      return true;
    }
  }
  return false;
}

export interface WatermarkEvaluation {
  action: "skip" | "delta" | "full";
  latestVisibleUid: string;
  newUids: string[];
  knownOverlap: boolean;
}

/**
 * Inspects the message UIDs currently visible in an open Telegram chat (or Forum
 * topic) against the server watermark and decides whether to:
 *  - "skip":  newest message is already in Wire -> 0 scrolls, 0 re-sends.
 *  - "delta": newest message is new, older messages exist in Wire -> send only
 *             new UIDs and stop scrolling as soon as knownOverlap becomes true.
 *  - "full":  no stored messages in Wire yet -> download and scroll normally.
 */
export function evaluateVisibleMessagesAgainstWatermark(
  visibleMsgUids: string[],
  watermark: ChatWatermark | undefined,
  isForumTopic = false,
): WatermarkEvaluation {
  const cleaned = visibleMsgUids.map((u) => (u || "").trim()).filter(Boolean);
  let latestVisibleUid = "";
  let latestVisibleNum = -1;
  for (const uid of cleaned) {
    const n = parseNumericMessageUID(uid);
    if (n !== null) {
      if (n > latestVisibleNum) {
        latestVisibleNum = n;
        latestVisibleUid = uid;
      }
    } else if (!latestVisibleUid) {
      latestVisibleUid = uid;
    }
  }
  if (!latestVisibleUid && cleaned.length > 0) {
    latestVisibleUid = cleaned[cleaned.length - 1];
  }

  if (!watermark || watermark.message_count <= 0) {
    return {
      action: "full",
      latestVisibleUid,
      newUids: cleaned,
      knownOverlap: false,
    };
  }

  if (cleaned.length === 0) {
    return {
      action: "full",
      latestVisibleUid: "",
      newUids: [],
      knownOverlap: false,
    };
  }

  const newUids: string[] = [];
  let knownOverlap = false;
  for (const uid of cleaned) {
    if (isMessageAlreadyStored(uid, watermark, isForumTopic)) {
      knownOverlap = true;
    } else {
      newUids.push(uid);
    }
  }

  if (latestVisibleUid && isMessageAlreadyStored(latestVisibleUid, watermark, isForumTopic)) {
    return {
      action: "skip",
      latestVisibleUid,
      newUids: [],
      knownOverlap: true,
    };
  }

  return {
    action: "delta",
    latestVisibleUid,
    newUids,
    knownOverlap,
  };
}

/**
 * Optimistically merges newly captured message UIDs into an existing chat
 * watermark so subsequent scroll rounds and runs immediately treat them as stored.
 */
export function mergeChatWatermark(
  prev: ChatWatermark | undefined,
  capturedUids: string[],
  latestHint?: string,
): ChatWatermark {
  const set = new Set<string>(prev?.known_msg_uids || []);
  for (const u of capturedUids) {
    const clean = (u || "").trim();
    if (clean) set.add(clean);
  }
  if (latestHint && latestHint.trim()) {
    set.add(latestHint.trim());
  }

  const sorted = Array.from(set).sort((a, b) => {
    const na = parseNumericMessageUID(a);
    const nb = parseNumericMessageUID(b);
    if (na !== null && nb !== null && na !== nb) return nb - na;
    return b.localeCompare(a);
  });

  let latest = prev?.latest_msg_uid || "";
  let oldest = prev?.oldest_msg_uid || "";
  if (sorted.length > 0) {
    const top = sorted[0];
    const topN = parseNumericMessageUID(top);
    const prevLatestN = parseNumericMessageUID(latest);
    if (!latest || (topN !== null && (prevLatestN === null || topN > prevLatestN))) {
      latest = top;
    }
    const bottom = sorted[sorted.length - 1];
    const bottomN = parseNumericMessageUID(bottom);
    const prevOldestN = parseNumericMessageUID(oldest);
    if (!oldest || (bottomN !== null && (prevOldestN === null || bottomN < prevOldestN))) {
      oldest = bottom;
    }
  }

  const addedCount = Math.max(0, set.size - (prev?.known_msg_uids?.length || 0));
  return {
    message_count: Math.max((prev?.message_count || 0) + addedCount, sorted.length > 0 ? 1 : 0),
    latest_msg_uid: latest || undefined,
    oldest_msg_uid: oldest || undefined,
    known_msg_uids: sorted.slice(0, 64),
    last_message_at: prev?.last_message_at,
  };
}
