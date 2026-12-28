import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCheck,
  ChevronRight,
  ChevronUp,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  Hash,
  Key,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  MessagesSquare,
  Moon,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Shield,
  StickyNote,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type ChatMemberDetail,
  type ChatRecord,
  type ChatTopicSummary,
  type ContactRecord,
  type GlobalSearchResponse,
  type IngestRunRecord,
  type IngestTokenMeta,
  type MessageRecord,
  type SyncRequestRecord,
} from "./api";
import Brand from "./Brand";
import BackupRestoreModal from "./BackupRestoreModal";
import GlobalSearchView, { HighlightedText } from "./GlobalSearchView";
import Help from "./Help";
import { helpIds, PageExplainer } from "./HideHelp";
import SignIn from "./SignIn";
import { guideTopicFromHash, helpContent, type HelpTopic } from "./helpContent";
import { showAllHelp } from "./helpPrefs";
import { dataUriToBlobUrl, registerGlobalSearchShortcut } from "./kit";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import {
  buildHash,
  parseRoute,
  type ChatFilter,
  type GlobalSearchEntityType,
  type Tab,
  type WireRoute,
} from "./route";
import {
  buildTelegramContactTarget,
  resolveMirrorTelegramTarget,
  type TelegramSyncTarget,
  type TelegramVariant,
} from "./telegram";
import { useColorScheme } from "./theme";

interface OverviewData {
  counts: Record<string, number>;
  dm_chats?: number;
  group_chats?: number;
  channel_chats?: number;
  active_tokens?: number;
  telegram_variant?: string;
  recent_runs: IngestRunRecord[];
}

function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays === 0) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (diffDays === 1) {
    return "Yesterday";
  }
  if (diffDays > 1 && diffDays < 7) {
    return d.toLocaleDateString("en-US", { weekday: "long" });
  }
  return d.toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "numeric" });
}

function fmtTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function localDayKey(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtDayLabel(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const today = localDayKey(now.toISOString());
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const k = localDayKey(iso);
  if (k === today) return "Today";
  if (k === localDayKey(yest.toISOString())) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

function chatTypeLabel(t?: string): string {
  switch ((t || "").toLowerCase()) {
    case "group":
      return "Group";
    case "channel":
      return "Channel";
    case "saved":
      return "Saved";
    default:
      return "Direct";
  }
}

const AVATAR_PALETTES = [
  { bg: "#dbeafe", fg: "#1e3a8a" },
  { bg: "#ede0d4", fg: "#5c4033" },
  { bg: "#dcfce7", fg: "#166534" },
  { bg: "#fce7f3", fg: "#9d174d" },
  { bg: "#fef3c7", fg: "#92400e" },
  { bg: "#e0e7ff", fg: "#3730a3" },
  { bg: "#f3e8ff", fg: "#6b21a8" },
  { bg: "#ccfbf1", fg: "#115e59" },
];

function avatarInitials(name: string): string {
  const clean = (name || "").trim();
  if (!clean) return "?";
  if (/^\+?\d[\d\s\-()]+$/.test(clean)) {
    const digits = clean.replace(/\D/g, "");
    return digits.slice(-2) || "#";
  }
  const words = clean
    .split(/[\s_|/\\-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length >= 2) {
    const a = Array.from(words[0])[0] || "";
    const b = Array.from(words[1])[0] || "";
    return (a + b).toUpperCase() || "?";
  }
  if (words.length === 1) {
    return Array.from(words[0]).slice(0, 2).join("").toUpperCase() || "?";
  }
  return Array.from(clean).slice(0, 2).join("").toUpperCase() || "?";
}

function avatarPaletteFor(name: string): { bg: string; fg: string } {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length];
}

function ChatAvatar({ name, src, size = 44 }: { name: string; src?: string; size?: number }) {
  const [imgFailed, setImgFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(src), [src]);
  useEffect(() => {
    setImgFailed(false);
  }, [blobUrl]);

  const palette = avatarPaletteFor(name || "?");
  const style = { width: size, height: size };
  if (blobUrl && !imgFailed) {
    return (
      <img
        src={blobUrl}
        alt=""
        loading="lazy"
        onError={() => setImgFailed(true)}
        style={style}
        className="rounded-full object-cover shrink-0 border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{
        ...style,
        backgroundColor: palette.bg,
        color: palette.fg,
        fontSize: Math.max(11, Math.round(size * 0.34)),
      }}
      className="rounded-full shrink-0 inline-flex items-center justify-center font-semibold tracking-tight select-none"
    >
      {avatarInitials(name)}
    </span>
  );
}

interface ReactionPill {
  emoji: string;
  count: number;
  chosen?: boolean;
}

function parseReactions(raw?: string): ReactionPill[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && typeof r.emoji === "string" && r.emoji.trim())
      .map((r) => ({
        emoji: String(r.emoji).trim(),
        count: Math.max(1, Number(r.count) || 1),
        chosen: Boolean(r.chosen),
      }));
  } catch {
    return [];
  }
}

function isEmojiOnlyText(text: string): boolean {
  const s = (text || "").trim();
  if (!s || s.length > 24) return false;
  if (/[A-Za-z0-9]/.test(s)) return false;
  return /\p{Extended_Pictographic}/u.test(s);
}

function renderLinkedText(text: string) {
  const parts = text.split(/(https?:\/\/[^\s<>"')]+)/gi);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--pc-accent)] underline decoration-[var(--pc-accent)]/40 hover:decoration-[var(--pc-accent)] break-all"
        >
          {part}
        </a>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function MediaThumbImage({
  src,
  alt,
  onZoom,
}: {
  src?: string;
  alt: string;
  onZoom?: (blobUrl: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(src), [src]);
  useEffect(() => {
    setFailed(false);
  }, [blobUrl]);
  if (!blobUrl || failed) return null;
  return (
    <img
      src={blobUrl}
      alt={alt}
      onError={() => setFailed(true)}
      onClick={() => onZoom?.(blobUrl)}
      className="block rounded-lg max-h-[340px] max-w-full w-auto object-contain bg-black/5 cursor-zoom-in mb-1.5"
    />
  );
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="pc-btn pc-btn--secondary pc-btn--sm"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        });
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? "Copied" : label}
    </button>
  );
}

export default function App() {
  const [scheme, setScheme] = useColorScheme();
  const [signedIn, setSignedIn] = useState(() => api.isSignedIn());
  const [hash, setHash] = useState(() => window.location.hash);
  const route = useMemo(() => parseRoute(hash), [hash]);
  const tab = route.tab;
  const chatFilter = route.chatFilter;
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [chatQuery, setChatQuery] = useState(() => (route.tab === "chats" ? route.q || "" : ""));
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactQuery, setContactQuery] = useState(() => (route.tab === "contacts" ? route.q || "" : ""));
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [messageQuery, setMessageQuery] = useState(() => (route.tab === "messages" ? route.q || "" : ""));
  const [tokens, setTokens] = useState<IngestTokenMeta[]>([]);

  const [err, setErr] = useState("");

  // Quick Global Search state (Overview) & Global Search Cmd+K focus
  const [quickSearchType, setQuickSearchType] = useState<GlobalSearchEntityType>("");
  const [searchQuery, setSearchQuery] = useState(() => (route.tab === "overview" ? route.q || "" : ""));
  const [quickSearchData, setQuickSearchData] = useState<GlobalSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFocusTick, setSearchFocusTick] = useState(0);

  // Chat detail state (bottom-anchored chat ergonomics + ?msg=<id> deep-link highlight)
  const [highlightedMsgId, setHighlightedMsgId] = useState("");
  const lastJumpedMsgKeyRef = useRef("");
  const lastVisRefreshRef = useRef(0);
  const [selectedChatId, setSelectedChatId] = useState(() => route.chatId || "");
  const [selectedChat, setSelectedChat] = useState<{
    chat: ChatRecord;
    messages: MessageRecord[];
    topics: ChatTopicSummary[];
    senderAvatars: Record<string, string>;
    activeTopic: string;
    hasMore: boolean;
    nextOffset: number;
  } | null>(null);
  const [openForumChat, setOpenForumChat] = useState<ChatRecord | null>(null);
  const [forumTopics, setForumTopics] = useState<ChatTopicSummary[]>([]);
  const [topicQuery, setTopicQuery] = useState(() => (route.tab === "chats" ? route.tq || "" : ""));
  const [chatMembersState, setChatMembersState] = useState<{
    chat: ChatRecord;
    members: ChatMemberDetail[];
    totalCaptured: number;
    totalDeclared: number;
  } | null>(null);
  const [memberQuery, setMemberQuery] = useState(() => (route.tab === "chats" ? route.mq || "" : ""));
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [chatNoteDraft, setChatNoteDraft] = useState("");
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [savingChatNote, setSavingChatNote] = useState(false);
  const [chatScrollGen, setChatScrollGen] = useState(0);
  const [chatScrolledUp, setChatScrolledUp] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatLoadSeqRef = useRef(0);
  const memberLoadSeqRef = useRef(0);
  const contactLoadSeqRef = useRef(0);
  const editingChatNote = Boolean(route.tab === "chats" && route.note && route.chatId);

  // Contact modal state
  const [selectedContact, setSelectedContact] = useState<{
    contact: ContactRecord;
    messages: MessageRecord[];
  } | null>(null);
  const [contactNoteDraft, setContactNoteDraft] = useState("");
  const [savingContactNote, setSavingContactNote] = useState(false);

  // Tokens & JSON Backfill
  const [newTokenLabel, setNewTokenLabel] = useState("");
  const [createdToken, setCreatedToken] = useState<{ label: string; value: string } | null>(null);
  const [importStatus, setImportStatus] = useState("");
  const [importBusy, setImportBusy] = useState(false);

  // Telegram Web preferred variant & on-demand extension sync backlog status
  const [telegramVariant, setTelegramVariant] = useState<TelegramVariant>("a");
  const [syncBadge, setSyncBadge] = useState<{
    id: string;
    status: "pending" | "claimed" | "done" | "failed";
    summary: string;
  } | null>(null);
  const syncPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncSeqRef = useRef(0);

  useEffect(() => {
    return api.onAuthChange(() => setSignedIn(api.isSignedIn()));
  }, []);

  useEffect(() => {
    const onHash = () => {
      setHash(window.location.hash);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    if (isSigninHash(hash)) {
      const target = oauthTargetFromHash(hash);
      if (target) {
        window.location.replace(target);
      }
    }
  }, [signedIn, hash]);

  const pushRoute = useCallback((next: Partial<WireRoute> & { tab: Tab }) => {
    const nextHash = buildHash(next);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    } else {
      setHash(nextHash);
    }
    setMobileMenu(false);
    setErr("");
  }, []);

  const replaceRoute = useCallback((next: Partial<WireRoute> & { tab: Tab }) => {
    const nextHash = buildHash(next);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
      setHash(nextHash);
    }
  }, []);

  const navigate = useCallback(
    (next: Tab) => {
      pushRoute({ tab: next });
    },
    [pushRoute],
  );

  // Sync controlled search/filter inputs whenever browser Back/Forward changes the URL.
  useEffect(() => {
    if (route.tab === "chats") {
      setChatQuery(route.q || "");
      setTopicQuery(route.tq || "");
      setMemberQuery(route.mq || "");
    } else if (route.tab === "contacts") {
      setContactQuery(route.q || "");
    } else if (route.tab === "messages") {
      setMessageQuery(route.q || "");
    } else if (route.tab === "overview") {
      setSearchQuery(route.q || "");
      if (!route.q) setQuickSearchData(null);
    }
  }, [route.tab, route.q, route.tq, route.mq]);

  const loadOverview = useCallback(async () => {
    const data = await api.read<OverviewData>("stats.overview");
    setOverview(data);
    if (data.telegram_variant === "k" || data.telegram_variant === "a") {
      setTelegramVariant(data.telegram_variant);
    }
  }, []);

  const loadChats = useCallback(async () => {
    const input: Record<string, unknown> = { query: chatQuery, limit: 120 };
    if (chatFilter !== "all") input.chat_type = chatFilter;
    const data = await api.read<{ items: ChatRecord[] }>("chat.list", input);
    setChats(data.items || []);
  }, [chatQuery, chatFilter]);

  const loadContacts = useCallback(async () => {
    const data = await api.read<{ items: ContactRecord[] }>("contact.list", {
      query: contactQuery,
      limit: 120,
    });
    setContacts(data.items || []);
  }, [contactQuery]);

  const loadMessages = useCallback(async () => {
    const data = await api.read<{ items: MessageRecord[] }>("message.list", {
      query: messageQuery,
      limit: 120,
    });
    setMessages(data.items || []);
  }, [messageQuery]);

  const loadTokens = useCallback(async () => {
    const data = await api.read<{ items: IngestTokenMeta[] }>("token.list");
    setTokens(data.items || []);
  }, []);

  const loadChatById = useCallback(async (id: string, topic = "", syncForumPanel = true, focusMsgId = "") => {
    if (!id) return;
    const seq = ++chatLoadSeqRef.current;
    setSelectedChatId(id);
    try {
      const payload: Record<string, unknown> = { id, limit: 100, offset: 0 };
      if (topic) payload.topic = topic;
      if (focusMsgId) payload.around_message_id = focusMsgId;
      const data = await api.read<{
        chat: ChatRecord;
        messages: MessageRecord[];
        topics?: ChatTopicSummary[];
        sender_avatars?: Record<string, string>;
        has_more?: boolean;
        next_offset?: number;
      }>("chat.get", payload);
      if (seq !== chatLoadSeqRef.current) return;
      const topics = data.topics || [];
      if (syncForumPanel) {
        if (topics.length > 0) {
          setOpenForumChat(data.chat);
          setForumTopics(topics);
        } else {
          setOpenForumChat(null);
          setForumTopics([]);
        }
      }
      const msgs = data.messages || [];
      setSelectedChat({
        chat: data.chat,
        messages: msgs,
        topics,
        senderAvatars: data.sender_avatars || {},
        activeTopic: topic,
        hasMore: Boolean(data.has_more),
        nextOffset: data.next_offset ?? msgs.length,
      });
      setChatNoteDraft(data.chat.notes || "");
      if (!focusMsgId) {
        setChatScrolledUp(false);
        setChatScrollGen((g) => g + 1);
      }
    } catch (ex) {
      if (seq === chatLoadSeqRef.current) setErr(errorMessage(ex));
    }
  }, []);

  const loadContactById = useCallback(async (id: string) => {
    if (!id) return;
    const seq = ++contactLoadSeqRef.current;
    try {
      const data = await api.read<{ contact: ContactRecord; messages: MessageRecord[] }>("contact.get", { id });
      if (seq !== contactLoadSeqRef.current) return;
      setSelectedContact(data);
      setContactNoteDraft(data.contact.notes || "");
    } catch (ex) {
      if (seq === contactLoadSeqRef.current) setErr(errorMessage(ex));
    }
  }, []);

  const loadChatMembers = useCallback(async (id: string, query: string) => {
    if (!id) return;
    const seq = ++memberLoadSeqRef.current;
    setLoadingMembers(true);
    setSelectedChatId(id);
    try {
      const data = await api.read<{
        chat: ChatRecord;
        topics?: ChatTopicSummary[];
        members: ChatMemberDetail[];
        total_captured?: number;
        total_declared?: number;
      }>("chat.members", { id, query });
      if (seq !== memberLoadSeqRef.current) return;
      const topics = data.topics || [];
      if (topics.length > 0) {
        setOpenForumChat(data.chat);
        setForumTopics(topics);
      } else {
        setOpenForumChat(null);
        setForumTopics([]);
      }
      setChatMembersState({
        chat: data.chat,
        members: data.members || [],
        totalCaptured: data.total_captured ?? (data.members || []).length,
        totalDeclared: data.total_declared ?? data.chat.member_count ?? 0,
      });
    } catch (ex) {
      if (seq === memberLoadSeqRef.current) setErr(errorMessage(ex));
    } finally {
      if (seq === memberLoadSeqRef.current) setLoadingMembers(false);
    }
  }, []);

  const navigateToChatMembers = useCallback(
    (id: string) => {
      pushRoute({
        tab: "chats",
        chatId: id,
        members: true,
        chatFilter,
        q: chatQuery,
      });
    },
    [pushRoute, chatFilter, chatQuery],
  );

  const navigateToChat = useCallback(
    (id: string, topic = "", opts?: { note?: boolean; keepFilters?: boolean; msgId?: string }) => {
      pushRoute({
        tab: "chats",
        chatId: id,
        msgId: opts?.msgId,
        topic: topic || undefined,
        chatFilter: opts?.keepFilters ? chatFilter : "all",
        q: opts?.keepFilters ? chatQuery : undefined,
        tq: opts?.keepFilters ? topicQuery : undefined,
        note: opts?.note,
      });
    },
    [pushRoute, chatFilter, chatQuery, topicQuery],
  );

  const navigateToContact = useCallback(
    (id: string) => {
      pushRoute({
        tab: "contacts",
        contactId: id,
        q: tab === "contacts" ? contactQuery : undefined,
      });
    },
    [pushRoute, tab, contactQuery],
  );

  // URL-driven Chats state (restores exact chat, Forum sub-list, topic, Members page, and Back/Forward transitions).
  useEffect(() => {
    if (!signedIn || route.tab !== "chats") return;
    if (route.chatId && route.members) {
      const t = setTimeout(() => {
        void loadChatMembers(route.chatId!, memberQuery);
        if ((route.mq || "") !== memberQuery.trim()) {
          replaceRoute({
            tab: "chats",
            chatId: route.chatId,
            members: true,
            chatFilter,
            q: chatQuery,
            mq: memberQuery,
          });
        }
      }, 140);
      return () => clearTimeout(t);
    }
    setChatMembersState(null);
    if (route.chatId) {
      void loadChatById(route.chatId, route.topic || "", true, route.msgId || "");
    } else {
      setOpenForumChat(null);
      setForumTopics([]);
    }
  }, [signedIn, route.tab, route.chatId, route.topic, route.msgId, route.members, route.mq, memberQuery, chatFilter, chatQuery, loadChatById, loadChatMembers, replaceRoute]);

  // Deep-link jump & highlight pulse for #/chats/<id>?msg=<msgId>.
  useEffect(() => {
    if (!signedIn || route.tab !== "chats" || !route.chatId || !route.msgId) {
      lastJumpedMsgKeyRef.current = "";
      return;
    }
    if (!selectedChat || selectedChat.chat.id !== route.chatId) return;
    const targetId = route.msgId;
    if (!selectedChat.messages.some((m) => m.id === targetId)) return;
    const key = `${route.chatId}:${route.topic || ""}:${targetId}`;
    if (lastJumpedMsgKeyRef.current === key) return;
    lastJumpedMsgKeyRef.current = key;

    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(`wire-msg-${targetId}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      setHighlightedMsgId(targetId);
      clearTimer = setTimeout(() => {
        setHighlightedMsgId((cur) => (cur === targetId ? "" : cur));
      }, 2600);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [signedIn, route.tab, route.chatId, route.topic, route.msgId, selectedChat]);

  // Global Cmd+K / Ctrl+K shortcut to open Global Search from any view.
  useEffect(() => {
    if (!signedIn) return;
    return registerGlobalSearchShortcut(() => {
      pushRoute({ tab: "search" });
      setSearchFocusTick((n) => n + 1);
    });
  }, [signedIn, pushRoute]);

  // URL-driven Contacts modal state (deep-linkable #/contacts/:id + Back closes modal).
  useEffect(() => {
    if (!signedIn || route.tab !== "contacts") {
      setSelectedContact(null);
      return;
    }
    if (route.contactId) {
      void loadContactById(route.contactId);
    } else {
      setSelectedContact(null);
    }
  }, [signedIn, route.tab, route.contactId, loadContactById]);

  // Sync note draft when opening the note modal via URL (?note=1).
  useEffect(() => {
    if (editingChatNote && selectedChat) {
      setChatNoteDraft(selectedChat.chat.notes || "");
    }
  }, [editingChatNote, selectedChat]);

  useEffect(() => {
    if (!signedIn || tab !== "guide") return;
    const focusTopic = guideTopicFromHash(hash);
    if (!focusTopic) return;
    const t = setTimeout(() => {
      document.getElementById(`guide-${focusTopic}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    return () => clearTimeout(t);
  }, [signedIn, tab, hash]);

  useEffect(() => {
    if (!signedIn) return;
    setErr("");
    if (tab === "overview") void loadOverview().catch((e) => setErr(errorMessage(e)));
    else if (tab === "connect") void loadTokens().catch((e) => setErr(errorMessage(e)));
  }, [signedIn, tab, loadOverview, loadTokens]);

  useEffect(() => {
    if (!signedIn) return;
    void api
      .read<{ telegram_variant?: string }>("workspace.info")
      .then((info) => {
        if (info?.telegram_variant === "k" || info?.telegram_variant === "a") {
          setTelegramVariant(info.telegram_variant);
        }
      })
      .catch(() => {});
  }, [signedIn]);

  useEffect(() => {
    return () => {
      if (syncPollTimerRef.current) clearTimeout(syncPollTimerRef.current);
      if (syncClearTimerRef.current) clearTimeout(syncClearTimerRef.current);
    };
  }, []);

  const refreshActiveMirrorView = useCallback(() => {
    if (route.tab === "overview") {
      void loadOverview().catch(() => {});
    } else if (route.tab === "chats") {
      void loadChats().catch(() => {});
      if (route.chatId && route.members) {
        void loadChatMembers(route.chatId, memberQuery);
      } else if (route.chatId) {
        void loadChatById(route.chatId, route.topic || "", true, route.msgId || "");
      } else if (selectedChatId) {
        void loadChatById(selectedChatId, "", false);
      }
    } else if (route.tab === "contacts") {
      void loadContacts().catch(() => {});
      if (route.contactId) void loadContactById(route.contactId);
    } else if (route.tab === "messages") {
      void loadMessages().catch(() => {});
    }
  }, [
    route.tab,
    route.chatId,
    route.topic,
    route.msgId,
    route.members,
    route.contactId,
    memberQuery,
    selectedChatId,
    loadOverview,
    loadChats,
    loadChatMembers,
    loadChatById,
    loadContacts,
    loadContactById,
    loadMessages,
  ]);

  // Lightweight throttled (5s) background refresh when returning to the Wire tab from Telegram Web.
  useEffect(() => {
    if (!signedIn) return;
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastVisRefreshRef.current < 5000) return;
      lastVisRefreshRef.current = now;
      refreshActiveMirrorView();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [signedIn, refreshActiveMirrorView]);

  const triggerTelegramSync = useCallback(
    async (target: TelegramSyncTarget) => {
      const seq = ++syncSeqRef.current;
      if (syncPollTimerRef.current) clearTimeout(syncPollTimerRef.current);
      if (syncClearTimerRef.current) clearTimeout(syncClearTimerRef.current);

      setSyncBadge({ id: "", status: "pending", summary: "Waking Wire extension…" });
      try {
        const res = await api.write<{ request?: SyncRequestRecord }>("sync.request", {
          kind: target.kind,
          chat_id: target.chatId || "",
          chat_key: target.chatKey || "",
          topic_name: target.topicName || "",
          topic_id: target.topicId || "",
          contact_id: target.contactId || "",
          telegram_url: target.url,
          variant: telegramVariant,
        });
        if (seq !== syncSeqRef.current) return;
        const req = res?.request;
        if (!req?.id) {
          setSyncBadge(null);
          return;
        }
        setSyncBadge({ id: req.id, status: req.status, summary: "Waiting for extension…" });

        const deadline = Date.now() + 45_000;
        const poll = async () => {
          if (seq !== syncSeqRef.current) return;
          try {
            const st = await api.read<{ request?: SyncRequestRecord }>("sync.status", { id: req.id });
            if (seq !== syncSeqRef.current) return;
            const cur = st?.request;
            if (!cur) return;
            if (cur.status === "done") {
              setSyncBadge({ id: cur.id, status: "done", summary: cur.result_summary || "Synced" });
              refreshActiveMirrorView();
              syncClearTimerRef.current = setTimeout(() => {
                if (seq === syncSeqRef.current) setSyncBadge(null);
              }, 6000);
              return;
            }
            if (cur.status === "failed") {
              setSyncBadge({ id: cur.id, status: "failed", summary: cur.result_summary || "Sync failed" });
              syncClearTimerRef.current = setTimeout(() => {
                if (seq === syncSeqRef.current) setSyncBadge(null);
              }, 7000);
              return;
            }
            setSyncBadge({
              id: cur.id,
              status: cur.status,
              summary: cur.status === "claimed" ? "Syncing from Telegram…" : "Waiting for extension…",
            });
          } catch {
            // keep polling until deadline
          }
          if (Date.now() < deadline && seq === syncSeqRef.current) {
            syncPollTimerRef.current = setTimeout(() => {
              void poll();
            }, 1200);
          } else if (seq === syncSeqRef.current) {
            setSyncBadge(null);
          }
        };
        syncPollTimerRef.current = setTimeout(() => {
          void poll();
        }, 900);
      } catch {
        if (seq === syncSeqRef.current) setSyncBadge(null);
      }
    },
    [telegramVariant, refreshActiveMirrorView],
  );

  const mirrorTelegramTarget = useMemo(
    () =>
      resolveMirrorTelegramTarget({
        route,
        variant: telegramVariant,
        selectedChat,
        openForumChat,
        forumTopics,
        chatMembersChat: chatMembersState?.chat || null,
        selectedContact: selectedContact?.contact || null,
      }),
    [route, telegramVariant, selectedChat, openForumChat, forumTopics, chatMembersState, selectedContact],
  );

  // Restore Overview Quick Global Search results when arriving via deep link or Back/Forward (#/?q=...).
  useEffect(() => {
    if (!signedIn || route.tab !== "overview" || !route.q) return;
    let active = true;
    setSearching(true);
    void api
      .read<GlobalSearchResponse>("search.global", {
        query: route.q,
        types: quickSearchType ? [quickSearchType] : [],
        limit: 8,
      })
      .then((res) => {
        if (active) setQuickSearchData(res);
      })
      .catch((ex) => {
        if (active) setErr(errorMessage(ex));
      })
      .finally(() => {
        if (active) setSearching(false);
      });
    return () => {
      active = false;
    };
  }, [signedIn, route.tab, route.q, quickSearchType]);

  // Live debounced search for Chats (+ replaceState URL sync so search queries are linkable without spamming history).
  useEffect(() => {
    if (!signedIn || tab !== "chats") return;
    const t = setTimeout(() => {
      void loadChats().catch((e) => setErr(errorMessage(e)));
      if ((route.q || "") !== chatQuery.trim() || (route.tq || "") !== topicQuery.trim()) {
        replaceRoute({
          tab: "chats",
          chatId: route.chatId,
          topic: route.topic,
          members: route.members,
          chatFilter,
          q: chatQuery,
          tq: topicQuery,
          mq: route.mq,
          note: route.note,
        });
      }
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, chatQuery, topicQuery, chatFilter, loadChats, replaceRoute, route.chatId, route.topic, route.members, route.q, route.tq, route.mq, route.note]);

  // On bare #/chats (no chatId in URL), preview the top chat on the right without mutating browser history.
  useEffect(() => {
    if (!signedIn || tab !== "chats" || route.chatId) return;
    if (chats.length > 0 && (!selectedChatId || !chats.some((c) => c.id === selectedChatId))) {
      void loadChatById(chats[0].id, "", false);
    }
  }, [signedIn, tab, route.chatId, selectedChatId, chats, loadChatById]);

  useEffect(() => {
    if (!signedIn || tab !== "contacts") return;
    const t = setTimeout(() => {
      void loadContacts().catch((e) => setErr(errorMessage(e)));
      if ((route.q || "") !== contactQuery.trim()) {
        replaceRoute({ tab: "contacts", contactId: route.contactId, q: contactQuery });
      }
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, contactQuery, loadContacts, replaceRoute, route.contactId, route.q]);

  useEffect(() => {
    if (!signedIn || tab !== "messages") return;
    const t = setTimeout(() => {
      void loadMessages().catch((e) => setErr(errorMessage(e)));
      if ((route.q || "") !== messageQuery.trim()) {
        replaceRoute({ tab: "messages", q: messageQuery });
      }
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, messageQuery, loadMessages, replaceRoute, route.q]);

  // Always land on the latest message at the bottom when opening a chat.
  useLayoutEffect(() => {
    if (!chatScrollGen) return;
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setChatScrolledUp(false);
    }
  }, [chatScrollGen]);

  const scrollChatToBottom = (smooth = true) => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    setChatScrolledUp(false);
  };

  if (!signedIn) {
    return (
      <SignIn
        onHashRestored={(restored) => {
          setHash(restored);
        }}
      />
    );
  }

  const executeQuickSearch = async (queryText: string, typeFilter: GlobalSearchEntityType) => {
    const trimmed = queryText.trim();
    if (!trimmed) {
      setQuickSearchData(null);
      pushRoute({ tab: "overview" });
      return;
    }
    pushRoute({ tab: "overview", q: trimmed });
    setSearching(true);
    setErr("");
    try {
      const res = await api.read<GlobalSearchResponse>("search.global", {
        query: trimmed,
        types: typeFilter ? [typeFilter] : [],
        limit: 8,
      });
      setQuickSearchData(res);
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setSearching(false);
    }
  };

  const runGlobalSearch = async (e: FormEvent) => {
    e.preventDefault();
    await executeQuickSearch(searchQuery, quickSearchType);
  };

  const loadOlderMessages = async () => {
    if (!selectedChat || !selectedChat.hasMore || loadingOlder) return;
    const chatId = selectedChat.chat.id;
    const offset = selectedChat.nextOffset;
    const el = chatScrollRef.current;
    const prevScrollHeight = el ? el.scrollHeight : 0;
    const prevScrollTop = el ? el.scrollTop : 0;
    setLoadingOlder(true);
    try {
      const payload: Record<string, unknown> = { id: chatId, limit: 100, offset };
      if (selectedChat.activeTopic) payload.topic = selectedChat.activeTopic;
      const data = await api.read<{
        chat: ChatRecord;
        messages: MessageRecord[];
        sender_avatars?: Record<string, string>;
        has_more?: boolean;
        next_offset?: number;
      }>("chat.get", payload);
      const older = data.messages || [];
      setSelectedChat((cur) => {
        if (!cur || cur.chat.id !== chatId) return cur;
        const existingIds = new Set(cur.messages.map((m) => m.id));
        const uniqueOlder = older.filter((m) => !existingIds.has(m.id));
        return {
          ...cur,
          messages: [...uniqueOlder, ...cur.messages],
          senderAvatars: { ...cur.senderAvatars, ...(data.sender_avatars || {}) },
          hasMore: Boolean(data.has_more),
          nextOffset: data.next_offset ?? offset + older.length,
        };
      });
      requestAnimationFrame(() => {
        const node = chatScrollRef.current;
        if (node) {
          node.scrollTop = node.scrollHeight - prevScrollHeight + prevScrollTop;
        }
      });
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleChatScroll = () => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setChatScrolledUp(distFromBottom > 120);
    if (el.scrollTop < 40 && selectedChat?.hasMore && !loadingOlder) {
      void loadOlderMessages();
    }
  };

  const closeChatNoteModal = () => {
    if (!selectedChat) return;
    pushRoute({
      tab: "chats",
      chatId: selectedChat.chat.id,
      topic: selectedChat.activeTopic || undefined,
      chatFilter,
      q: chatQuery,
      tq: topicQuery,
      note: false,
    });
  };

  const openChatNoteModal = () => {
    if (!selectedChat) return;
    setChatNoteDraft(selectedChat.chat.notes || "");
    pushRoute({
      tab: "chats",
      chatId: selectedChat.chat.id,
      topic: selectedChat.activeTopic || undefined,
      chatFilter,
      q: chatQuery,
      tq: topicQuery,
      note: true,
    });
  };

  const saveChatNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedChat) return;
    setSavingChatNote(true);
    try {
      await api.write("chat.note", { id: selectedChat.chat.id, notes: chatNoteDraft });
      const updatedChat = { ...selectedChat.chat, notes: chatNoteDraft };
      setSelectedChat({
        ...selectedChat,
        chat: updatedChat,
      });
      setChats((prev) => prev.map((c) => (c.id === updatedChat.id ? updatedChat : c)));
      if (openForumChat?.id === updatedChat.id) {
        setOpenForumChat(updatedChat);
      }
      closeChatNoteModal();
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setSavingChatNote(false);
    }
  };

  const closeContactModal = () => {
    pushRoute({ tab: "contacts", q: contactQuery });
  };

  const saveContactNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedContact) return;
    setSavingContactNote(true);
    try {
      await api.write("contact.note", { id: selectedContact.contact.id, notes: contactNoteDraft });
      const updated = { ...selectedContact.contact, notes: contactNoteDraft };
      setSelectedContact({ ...selectedContact, contact: updated });
      setContacts((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setSavingContactNote(false);
    }
  };

  const createToken = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const label = newTokenLabel.trim() || "Chrome Extension";
      const res = await api.write<{ token: string; meta: IngestTokenMeta }>("token.create", { label });
      setCreatedToken({ label: res.meta?.label || label, value: res.token });
      setNewTokenLabel("");
      void loadTokens();
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const revokeToken = async (id: string) => {
    try {
      await api.write("token.revoke", { id });
      void loadTokens();
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const handleJSONUpload = async (file: File) => {
    setImportBusy(true);
    setImportStatus("");
    setErr("");
    try {
      const text = await file.text();
      const res = await api.importJSON(file.name, text);
      setImportStatus(
        `Imported ${res.items_upserted} items from ${file.name} (chats: ${res.counts.chats || 0}, contacts: ${res.counts.contacts || 0}, messages: ${res.counts.messages || 0}, skipped: ${res.items_skipped}).`,
      );
      void loadOverview();
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setImportBusy(false);
    }
  };

  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "search", label: "Search", icon: Search },
    { id: "chats", label: "Chats", icon: MessagesSquare },
    { id: "contacts", label: "Contacts", icon: Users },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "import", label: "JSON Backfill", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: Chrome },
    { id: "guide", label: "Guide", icon: BookOpen },
  ];

  const currentLabel = navItems.find((n) => n.id === tab)?.label || "Overview";
  const currentHelpTopic: HelpTopic | null =
    tab === "guide"
      ? null
      : tab === "chats"
        ? route.members
          ? "members"
          : route.topic || selectedChat?.activeTopic
            ? "forum_topics"
            : "chats"
        : tab === "overview" ||
            tab === "search" ||
            tab === "contacts" ||
            tab === "messages" ||
            tab === "import" ||
            tab === "connect"
          ? tab
          : "overview";

  const sidebarContent = (isDrawer: boolean) => (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-[var(--pc-border)]">
        <Brand href="#/" />
        {isDrawer && (
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close navigation"
            onClick={() => setMobileMenu(false)}
          >
            <X size={16} />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5" aria-label="Primary navigation">
        {navItems.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => navigate(id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                  : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)] font-medium"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-3 py-2.5 border-t border-[var(--pc-border)] flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => {
            setBackupModalOpen(true);
            setMobileMenu(false);
          }}
          className="pc-btn pc-btn--ghost pc-btn--sm text-xs min-w-0 truncate"
          title="Backup & Restore"
        >
          <Download size={14} />
          <span className="truncate">Backup</span>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Toggle color theme"
            title="Toggle color theme"
            onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
          >
            {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => api.signOut()}
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </div>
  );

  const counts = overview?.counts || {};
  const recentRuns = overview?.recent_runs || [];

  return (
    <div className="min-h-dvh flex bg-[var(--pc-bg)] text-[var(--pc-text)]">
      <aside
        hidden={navCollapsed}
        className="hidden md:block shrink-0 w-[252px] border-r border-[var(--pc-border)] bg-[var(--pc-surface)] sticky top-0 h-dvh"
      >
        {sidebarContent(false)}
      </aside>

      {mobileMenu && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={() => setMobileMenu(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[min(280px,85vw)] bg-[var(--pc-surface)] h-full shadow-2xl border-r border-[var(--pc-border)]">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 px-4 md:px-6 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]/95 backdrop-blur-sm">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              className="md:hidden pc-btn pc-btn--ghost pc-btn--icon"
              aria-label="Open navigation"
              onClick={() => setMobileMenu(true)}
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              className="hidden md:inline-flex pc-btn pc-btn--ghost pc-btn--icon"
              aria-label={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              title={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              onClick={() => setNavCollapsed((v) => !v)}
            >
              <PanelLeft size={16} />
            </button>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 text-sm text-[var(--pc-text-muted)] min-w-0"
            >
              <a
                href="#/"
                onClick={(e) => {
                  e.preventDefault();
                  navigate("overview");
                }}
                className="hidden sm:inline shrink-0 text-inherit no-underline hover:text-[var(--pc-text)]"
              >
                Wire
              </a>
              <span className="hidden sm:inline opacity-45" aria-hidden="true">
                /
              </span>
              {tab === "chats" && route.chatId && route.members && chatMembersState?.chat.id === route.chatId ? (
                <>
                  <a
                    href={buildHash({ tab: "chats", chatFilter, q: chatQuery })}
                    onClick={(e) => {
                      e.preventDefault();
                      pushRoute({ tab: "chats", chatFilter, q: chatQuery });
                    }}
                    className="shrink-0 text-inherit no-underline hover:text-[var(--pc-text)]"
                  >
                    Chats
                  </a>
                  <span className="opacity-45 shrink-0" aria-hidden="true">
                    /
                  </span>
                  <a
                    href={buildHash({ tab: "chats", chatId: chatMembersState.chat.id, chatFilter, q: chatQuery })}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateToChat(chatMembersState.chat.id, "", { keepFilters: true });
                    }}
                    className="truncate max-w-[220px] text-inherit no-underline hover:text-[var(--pc-text)]"
                  >
                    {chatMembersState.chat.title || chatMembersState.chat.chat_key}
                  </a>
                  <span className="opacity-45 shrink-0" aria-hidden="true">
                    /
                  </span>
                  <strong className="font-semibold text-[var(--pc-text)] shrink-0">Members</strong>
                </>
              ) : tab === "chats" && route.chatId && selectedChat?.chat.id === route.chatId ? (
                <>
                  <a
                    href={buildHash({ tab: "chats", chatFilter, q: chatQuery })}
                    onClick={(e) => {
                      e.preventDefault();
                      pushRoute({ tab: "chats", chatFilter, q: chatQuery });
                    }}
                    className="shrink-0 text-inherit no-underline hover:text-[var(--pc-text)]"
                  >
                    Chats
                  </a>
                  <span className="opacity-45 shrink-0" aria-hidden="true">
                    /
                  </span>
                  {selectedChat.activeTopic ? (
                    <>
                      <a
                        href={buildHash({ tab: "chats", chatId: selectedChat.chat.id, chatFilter, q: chatQuery })}
                        onClick={(e) => {
                          e.preventDefault();
                          navigateToChat(selectedChat.chat.id, "", { keepFilters: true });
                        }}
                        className="truncate max-w-[220px] text-inherit no-underline hover:text-[var(--pc-text)]"
                      >
                        {selectedChat.chat.title || selectedChat.chat.chat_key}
                      </a>
                      <span className="opacity-45 shrink-0" aria-hidden="true">
                        /
                      </span>
                      <strong className="font-semibold text-[var(--pc-text)] truncate">
                        # {selectedChat.activeTopic}
                      </strong>
                    </>
                  ) : (
                    <strong className="font-semibold text-[var(--pc-text)] truncate">
                      {selectedChat.chat.title || selectedChat.chat.chat_key}
                    </strong>
                  )}
                </>
              ) : tab === "contacts" && route.contactId && selectedContact?.contact.id === route.contactId ? (
                <>
                  <a
                    href={buildHash({ tab: "contacts", q: contactQuery })}
                    onClick={(e) => {
                      e.preventDefault();
                      closeContactModal();
                    }}
                    className="shrink-0 text-inherit no-underline hover:text-[var(--pc-text)]"
                  >
                    Contacts
                  </a>
                  <span className="opacity-45 shrink-0" aria-hidden="true">
                    /
                  </span>
                  <strong className="font-semibold text-[var(--pc-text)] truncate">
                    {selectedContact.contact.full_name ||
                      (selectedContact.contact.username ? `@${selectedContact.contact.username}` : "Contact")}
                  </strong>
                </>
              ) : (
                <strong className="font-semibold text-[var(--pc-text)] truncate">{currentLabel}</strong>
              )}
              {currentHelpTopic && <Help topic={currentHelpTopic} />}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {syncBadge && (
              <span
                title={syncBadge.summary}
                className={`pc-chip text-xs shrink-0 ${
                  syncBadge.status === "done"
                    ? "pc-chip--accent"
                    : syncBadge.status === "failed"
                      ? "pc-chip--danger"
                      : "pc-chip--info"
                }`}
              >
                {(syncBadge.status === "pending" || syncBadge.status === "claimed") && (
                  <Loader2 size={12} className="animate-spin" />
                )}
                {syncBadge.status === "done" && <Check size={12} />}
                <span className="max-w-[180px] truncate">{syncBadge.summary}</span>
              </span>
            )}
            {tab !== "search" && (
              <button
                type="button"
                onClick={() => {
                  pushRoute({ tab: "search" });
                  setSearchFocusTick((n) => n + 1);
                }}
                title="Global Search (⌘K / Ctrl+K)"
                className="pc-btn pc-btn--secondary pc-btn--sm shrink-0"
              >
                <Search size={14} />
                <span className="hidden sm:inline">Search</span>
                <kbd className="hidden md:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono rounded bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-[var(--pc-text-muted)]">
                  ⌘K
                </kbd>
              </button>
            )}
            <a
              href={mirrorTelegramTarget.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => void triggerTelegramSync(mirrorTelegramTarget)}
              title={mirrorTelegramTarget.tooltip}
              className="pc-btn pc-btn--secondary pc-btn--sm no-underline shrink-0"
            >
              <ExternalLink size={14} />
              <span className="hidden sm:inline">{mirrorTelegramTarget.label}</span>
              <span className="sm:hidden">Telegram</span>
            </a>
            <Help topic="open_in_telegram" />
          </div>
        </header>

        <main className={`flex-1 min-w-0 ${tab === "chats" ? "p-3 md:p-5" : "p-4 md:p-8"}`}>
          <div className={`${tab === "chats" ? "max-w-[1440px]" : "max-w-5xl"} mx-auto space-y-6`}>
            {err && (
              <div
                role="alert"
                className="rounded-lg px-4 py-3 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] flex items-center justify-between gap-3"
              >
                <span>{err}</span>
                <button
                  type="button"
                  className="pc-btn pc-btn--ghost pc-btn--icon"
                  onClick={() => setErr("")}
                  aria-label="Dismiss error"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {/* OVERVIEW */}
            {tab === "overview" && (
              <div className="space-y-6">
                <PageExplainer id={helpIds.page("overview")} topic="overview" />
                <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <button
                    type="button"
                    onClick={() => navigate("messages")}
                    className="pc-card p-4 space-y-1 text-left hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Messages</p>
                    <p className="text-2xl font-semibold tracking-tight m-0">
                      {overview ? (counts.messages ?? 0).toLocaleString() : "—"}
                    </p>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">Deduplicated Telegram history</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate("chats")}
                    className="pc-card p-4 space-y-1 text-left hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Chats</p>
                    <p className="text-2xl font-semibold tracking-tight m-0">
                      {overview ? (counts.chats ?? 0).toLocaleString() : "—"}
                    </p>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">
                      {overview
                        ? `${overview.dm_chats ?? 0} direct · ${overview.group_chats ?? 0} groups${
                            overview.channel_chats ? ` · ${overview.channel_chats} channels` : ""
                          }`
                        : "—"}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate("contacts")}
                    className="pc-card p-4 space-y-1 text-left hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Contacts</p>
                    <p className="text-2xl font-semibold tracking-tight m-0">
                      {overview ? (counts.contacts ?? 0).toLocaleString() : "—"}
                    </p>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">People &amp; Telegram handles</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate("connect")}
                    className="pc-card p-4 space-y-1 text-left hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Ingest Tokens</p>
                    <p className="text-2xl font-semibold tracking-tight m-0">
                      {overview ? (overview.active_tokens ?? 0).toLocaleString() : "—"}
                    </p>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">
                      {overview ? `${counts.ingest_runs ?? 0} capture batches` : "—"}
                    </p>
                  </button>
                </section>

                {/* Quick Global Search */}
                <section className="pc-card p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
                        <span>Quick Global Search</span>
                        <Help topic="search" />
                      </h2>
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5">
                        Instant ranked search across messages, chats, contacts, and private notes.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        pushRoute({
                          tab: "search",
                          q: searchQuery.trim() || undefined,
                          searchType: quickSearchType,
                        });
                        setSearchFocusTick((n) => n + 1);
                      }}
                      className="pc-btn pc-btn--ghost pc-btn--sm text-xs text-[var(--pc-accent)]"
                    >
                      Open faceted search (⌘K) →
                    </button>
                  </div>

                  <form onSubmit={runGlobalSearch} className="flex gap-2">
                    <div className="relative flex-1">
                      <Search
                        size={15}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                      />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder='Search messages, chats, contacts… e.g. "release" from:ada has:note'
                        className="pc-input !pl-9"
                      />
                    </div>
                    <button type="submit" disabled={searching} className="pc-btn pc-btn--primary">
                      {searching ? "Searching…" : "Search"}
                    </button>
                  </form>

                  {/* Clickable type-facet pills */}
                  {quickSearchData && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(() => {
                        const typeBuckets = quickSearchData.facets?.types || [];
                        const allCount = typeBuckets.reduce((acc, b) => acc + b.count, 0);
                        return (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setQuickSearchType("");
                                void executeQuickSearch(searchQuery, "");
                              }}
                              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border transition-colors cursor-pointer ${
                                quickSearchType === ""
                                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                              }`}
                            >
                              All ({allCount.toLocaleString()})
                            </button>
                            {typeBuckets.map((b) => {
                              const val = b.value as GlobalSearchEntityType;
                              const active = quickSearchType === val;
                              return (
                                <button
                                  key={b.value}
                                  type="button"
                                  onClick={() => {
                                    const next = active ? "" : val;
                                    setQuickSearchType(next);
                                    void executeQuickSearch(searchQuery, next);
                                  }}
                                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border transition-colors cursor-pointer ${
                                    active
                                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                                      : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                                  }`}
                                >
                                  {b.label} ({b.count.toLocaleString()})
                                </button>
                              );
                            })}
                          </>
                        );
                      })()}
                    </div>
                  )}

                  {quickSearchData !== null && (
                    <div className="space-y-2 pt-1">
                      <p className="text-xs text-[var(--pc-text-muted)] m-0">
                        {quickSearchData.total.toLocaleString()} result{quickSearchData.total === 1 ? "" : "s"} in{" "}
                        {quickSearchData.took_ms} ms
                      </p>
                      {quickSearchData.hits.length === 0 ? (
                        <p className="text-sm text-[var(--pc-text-muted)] py-3 m-0">No matches found.</p>
                      ) : (
                        <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
                          {quickSearchData.hits.map((hit) => (
                            <div
                              key={`${hit.type}:${hit.id}`}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-[var(--pc-surface)] hover:bg-[var(--pc-surface-subtle)]"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="pc-chip pc-chip--neutral !text-[10px] uppercase">
                                    {hit.type}
                                  </span>
                                  <span className="text-sm font-medium text-[var(--pc-text)] truncate">
                                    <HighlightedText text={hit.title} terms={quickSearchData.highlight_terms || []} />
                                  </span>
                                  {hit.type === "message" && hit.topic_name && (
                                    <span className="pc-chip pc-chip--neutral !text-[10px]"># {hit.topic_name}</span>
                                  )}
                                  {hit.subtitle && (
                                    <span className="text-xs text-[var(--pc-text-muted)] truncate">
                                      {hit.subtitle}
                                    </span>
                                  )}
                                </div>
                                {hit.snippet && (
                                  <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-2">
                                    <HighlightedText text={hit.snippet} terms={quickSearchData.highlight_terms || []} />
                                  </p>
                                )}
                              </div>
                              {hit.type === "message" && hit.chat_id && (
                                <button
                                  type="button"
                                  className="pc-btn pc-btn--secondary pc-btn--sm"
                                  onClick={() =>
                                    navigateToChat(hit.chat_id!, hit.topic_name || "", { msgId: hit.id })
                                  }
                                >
                                  Open in chat
                                </button>
                              )}
                              {hit.type === "chat" && (
                                <button
                                  type="button"
                                  className="pc-btn pc-btn--secondary pc-btn--sm"
                                  onClick={() => navigateToChat(hit.id)}
                                >
                                  Open chat
                                </button>
                              )}
                              {hit.type === "contact" && (
                                <button
                                  type="button"
                                  className="pc-btn pc-btn--secondary pc-btn--sm"
                                  onClick={() => navigateToContact(hit.id)}
                                >
                                  View contact
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {quickSearchData.total > quickSearchData.hits.length && (
                        <div className="pt-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() =>
                              pushRoute({
                                tab: "search",
                                q: searchQuery.trim(),
                                searchType: quickSearchType,
                              })
                            }
                            className="pc-btn pc-btn--ghost pc-btn--sm text-xs text-[var(--pc-accent)]"
                          >
                            View all {quickSearchData.total.toLocaleString()} results in Global Search →
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                {/* Recent Capture Batches */}
                <section className="pc-card p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
                      <span>Recent Capture Batches</span>
                      <Help topic="ingest_runs" />
                    </h2>
                    <button
                      type="button"
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                      onClick={() => navigate("connect")}
                    >
                      Configure Chrome Extension
                    </button>
                  </div>
                  {recentRuns.length === 0 ? (
                    <p className="text-sm text-[var(--pc-text-muted)] m-0 py-4">
                      No capture batches yet. Connect the passive Chrome extension in{" "}
                      <strong>Chrome &amp; MCP</strong> or upload a Telegram Desktop <code>result.json</code> export in{" "}
                      <strong>JSON Backfill</strong>.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)]">
                            <th className="py-2 pr-3 font-medium">When</th>
                            <th className="py-2 pr-3 font-medium">Source</th>
                            <th className="py-2 pr-3 font-medium">Surface</th>
                            <th className="py-2 pr-3 font-medium text-right">Received</th>
                            <th className="py-2 pr-3 font-medium text-right">Upserted</th>
                            <th className="py-2 font-medium text-right">Skipped</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--pc-border)]">
                          {recentRuns.map((run) => (
                            <tr key={run.id}>
                              <td className="py-2 pr-3 whitespace-nowrap text-xs text-[var(--pc-text-muted)]">
                                {fmtDate(run.created)}
                              </td>
                              <td className="py-2 pr-3">
                                <span className="pc-chip pc-chip--accent">{run.source}</span>
                              </td>
                              <td className="py-2 pr-3 text-xs font-mono text-[var(--pc-text-muted)]">
                                {run.surface}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono text-xs">{run.items_received}</td>
                              <td className="py-2 pr-3 text-right font-mono text-xs text-[var(--pc-accent)]">
                                +{run.items_upserted}
                              </td>
                              <td className="py-2 text-right font-mono text-xs text-[var(--pc-text-muted)]">
                                {run.items_skipped}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* GLOBAL SEARCH */}
            {tab === "search" && (
              <GlobalSearchView
                hash={hash}
                focusTick={searchFocusTick}
                onOpenChat={(chatId, topic, msgId) => navigateToChat(chatId, topic || "", { msgId })}
                onOpenContact={(contactId) => navigateToContact(contactId)}
              />
            )}

            {/* CHATS (Unified Echo-style Split Master-Detail + Telegram Forum sub-list) */}
            {tab === "chats" && (
              <div className="flex flex-col gap-3 h-[calc(100dvh-6.25rem)] min-h-[520px]">
                <div className="shrink-0">
                  <PageExplainer id={helpIds.page("chats")} topic="chats" />
                </div>
                <div className="pc-card overflow-hidden flex flex-col lg:flex-row flex-1 min-h-[360px]">
                {/* Master List (Echo style + Telegram Forum sub-list drill-down) */}
                <aside className="w-full lg:w-[340px] xl:w-[360px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--pc-border)] flex flex-col max-h-[38dvh] lg:max-h-none bg-[var(--pc-surface)]">
                  {openForumChat ? (
                    <>
                      <div className="p-3 border-b border-[var(--pc-border)] space-y-2.5 shrink-0 bg-[var(--pc-surface)]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            onClick={() =>
                              pushRoute({
                                tab: "chats",
                                chatFilter,
                                q: chatQuery,
                              })
                            }
                            aria-label="Back to all chats"
                            title="Back to all chats"
                            className="pc-btn pc-btn--ghost pc-btn--icon shrink-0"
                          >
                            <ArrowLeft size={16} />
                          </button>
                          <ChatAvatar
                            name={openForumChat.title || openForumChat.chat_key}
                            src={openForumChat.avatar_data}
                            size={34}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold truncate text-[var(--pc-text)] flex items-center gap-1">
                              <span className="truncate">{openForumChat.title || openForumChat.chat_key}</span>
                              <Help topic="forum_topics" />
                            </div>
                            <div className="text-[11px] text-[var(--pc-text-muted)] truncate flex items-center gap-1">
                              {openForumChat.member_count > 0 && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => navigateToChatMembers(openForumChat.id)}
                                    className="bg-transparent border-0 p-0 text-inherit cursor-pointer hover:text-[var(--pc-accent)] hover:underline"
                                    title="Open group members directory"
                                  >
                                    {openForumChat.member_count.toLocaleString()} members
                                  </button>
                                  <span>·</span>
                                </>
                              )}
                              <span>
                                {forumTopics.length} topic{forumTopics.length === 1 ? "" : "s"}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => navigateToChat(openForumChat.id, "", { keepFilters: true })}
                            className={`text-[11px] px-2 py-1 rounded-md border transition-colors cursor-pointer shrink-0 ${
                              selectedChat?.chat.id === openForumChat.id && !selectedChat.activeTopic
                                ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] border-transparent font-medium"
                                : "bg-transparent text-[var(--pc-text-muted)] border-[var(--pc-border)] hover:text-[var(--pc-text)]"
                            }`}
                            title="Show all messages across every topic"
                          >
                            All
                          </button>
                        </div>
                        <div className="relative">
                          <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                          />
                          <input
                            type="search"
                            value={topicQuery}
                            onChange={(e) => setTopicQuery(e.target.value)}
                            placeholder="Filter topics…"
                            className="pc-input !pl-8 !py-1.5 text-sm"
                          />
                        </div>
                      </div>

                      <div className="overflow-y-auto divide-y divide-[var(--pc-border)]">
                        {forumTopics
                          .filter((tp) => {
                            const q = topicQuery.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              tp.name.toLowerCase().includes(q) ||
                              (tp.last_message_preview || "").toLowerCase().includes(q)
                            );
                          })
                          .map((tp) => {
                            const active =
                              selectedChat?.chat.id === openForumChat.id &&
                              selectedChat.activeTopic.toLowerCase() === tp.name.toLowerCase();
                            const ts = formatShortTime(tp.last_message_at);
                            return (
                              <button
                                key={tp.id || tp.name}
                                type="button"
                                onClick={() => navigateToChat(openForumChat.id, tp.name, { keepFilters: true })}
                                className={`w-full text-left px-3 py-2.5 transition-colors border-0 cursor-pointer flex items-center gap-3 ${
                                  active
                                    ? "bg-[var(--pc-accent-soft)]"
                                    : "bg-transparent hover:bg-[var(--pc-surface-subtle)]"
                                }`}
                              >
                                <span
                                  aria-hidden="true"
                                  className={`shrink-0 inline-flex items-center justify-center rounded-full w-9 h-9 ${
                                    active
                                      ? "bg-[var(--pc-accent)] text-white"
                                      : "bg-[var(--pc-surface-subtle)] text-[var(--pc-text-muted)]"
                                  }`}
                                >
                                  <Hash size={15} />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="font-medium text-sm truncate text-[var(--pc-text)]">
                                      {tp.name}
                                    </span>
                                    {ts && (
                                      <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0">
                                        {ts}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center justify-between gap-2 mt-0.5">
                                    <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 flex-1">
                                      {tp.last_message_preview ||
                                        (tp.message_count > 0
                                          ? `${tp.message_count} captured message${tp.message_count === 1 ? "" : "s"}`
                                          : "No messages captured yet")}
                                    </p>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {tp.message_count > 0 && (
                                        <span className="inline-flex items-center justify-center rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] text-[10px] font-semibold px-1.5 min-w-[18px] h-[18px]">
                                          {tp.message_count}
                                        </span>
                                      )}
                                      {tp.is_pinned && (
                                        <span
                                          title="Pinned topic"
                                          aria-label="Pinned topic"
                                          className="inline-flex items-center text-[var(--pc-text-muted)]"
                                        >
                                          <Pin size={13} className="rotate-45 fill-current opacity-80" />
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="p-3 border-b border-[var(--pc-border)] space-y-2.5 shrink-0">
                        <div className="relative">
                          <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                          />
                          <input
                            type="search"
                            value={chatQuery}
                            onChange={(e) => setChatQuery(e.target.value)}
                            placeholder="Filter chats…"
                            className="pc-input !pl-8 !py-1.5 text-sm"
                          />
                        </div>
                        <div className="pc-seg w-full" role="tablist" aria-label="Chat type">
                          {(
                            [
                              ["all", "All"],
                              ["dm", "Direct"],
                              ["group", "Groups"],
                              ["channel", "Channels"],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              role="tab"
                              aria-selected={chatFilter === val}
                              onClick={() =>
                                pushRoute({
                                  tab: "chats",
                                  chatId: route.chatId,
                                  topic: route.topic,
                                  chatFilter: val,
                                  q: chatQuery,
                                })
                              }
                              className="pc-seg-item flex-1"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="overflow-y-auto divide-y divide-[var(--pc-border)]">
                        {chats.length === 0 ? (
                          <p className="p-5 text-sm text-[var(--pc-text-muted)] text-center m-0">
                            No chats match this filter.
                          </p>
                        ) : (
                          chats.map((ch) => {
                            const active = ch.id === selectedChatId;
                            const displayName = ch.title || (ch.username ? `@${ch.username}` : ch.chat_key);
                            const ts = formatShortTime(ch.last_message_at);
                            const hasTopics = (ch.topic_count || 0) > 0;
                            return (
                              <button
                                key={ch.id}
                                type="button"
                                onClick={() => navigateToChat(ch.id, "", { keepFilters: true })}
                                className={`w-full text-left px-3 py-2.5 transition-colors border-0 cursor-pointer flex items-center gap-3 ${
                                  active
                                    ? "bg-[var(--pc-accent-soft)]"
                                    : "bg-transparent hover:bg-[var(--pc-surface-subtle)]"
                                }`}
                              >
                                <ChatAvatar name={displayName} src={ch.avatar_data} size={44} />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="font-medium text-sm truncate text-[var(--pc-text)]">
                                      {displayName}
                                    </span>
                                    {ts && (
                                      <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0 inline-flex items-center gap-0.5">
                                        {ch.last_message_status === "read" && (
                                          <CheckCheck size={12} className="text-[var(--pc-accent)]" />
                                        )}
                                        {ch.last_message_status === "sent" && (
                                          <Check size={12} className="text-[var(--pc-text-muted)]" />
                                        )}
                                        <span>{ts}</span>
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center justify-between gap-2 mt-0.5">
                                    <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 flex-1">
                                      {ch.last_message_preview || "No preview yet"}
                                    </p>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {ch.chat_type === "group" && (
                                        <span className="pc-chip pc-chip--info !text-[10px] !py-0">
                                          {hasTopics ? `${ch.topic_count} topics` : "Group"}
                                        </span>
                                      )}
                                      {ch.chat_type === "channel" && (
                                        <span className="pc-chip pc-chip--neutral !text-[10px] !py-0">Channel</span>
                                      )}
                                      {ch.notes && (
                                        <span className="pc-chip pc-chip--warn !text-[10px] !py-0" title="Has private note">
                                          <StickyNote size={9} />
                                        </span>
                                      )}
                                      {ch.message_count > 0 && (
                                        <span className="inline-flex items-center justify-center rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] text-[10px] font-semibold px-1.5 min-w-[18px] h-[18px]">
                                          {ch.message_count}
                                        </span>
                                      )}
                                      {ch.is_pinned && (
                                        <span
                                          title="Pinned on Telegram"
                                          aria-label="Pinned on Telegram"
                                          className="inline-flex items-center text-[var(--pc-text-muted)]"
                                        >
                                          <Pin size={13} className="rotate-45 fill-current opacity-80" />
                                        </span>
                                      )}
                                      {hasTopics && (
                                        <ChevronRight
                                          size={13}
                                          className="text-[var(--pc-text-muted)] opacity-70"
                                          aria-hidden="true"
                                        />
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </>
                  )}
                </aside>

                {/* Detail Thread OR Group Members Directory */}
                <section className="flex-1 min-w-0 flex flex-col bg-[var(--pc-surface)] overflow-hidden">
                  {route.members && route.chatId ? (
                    <div className="flex-1 flex flex-col min-h-0">
                      <div className="px-4 py-2.5 border-b border-[var(--pc-border)] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[var(--pc-surface)]">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => navigateToChat(route.chatId!, "", { keepFilters: true })}
                            className="pc-btn pc-btn--ghost pc-btn--icon shrink-0"
                            aria-label="Back to chat"
                            title="Back to chat"
                          >
                            <ArrowLeft size={16} />
                          </button>
                          <ChatAvatar
                            name={chatMembersState?.chat.title || chatMembersState?.chat.chat_key || "Group"}
                            src={chatMembersState?.chat.avatar_data}
                            size={38}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0 truncate">
                                {chatMembersState?.chat.title || "Group"} — Members
                              </h2>
                              <Help topic="members" />
                              <span className="pc-chip pc-chip--accent !text-[10.5px] shrink-0">
                                {chatMembersState
                                  ? chatMembersState.totalDeclared > 0
                                    ? `${chatMembersState.totalCaptured} / ${chatMembersState.totalDeclared.toLocaleString()}`
                                    : `${chatMembersState.totalCaptured}`
                                  : "…"}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5 truncate">
                              Directory of captured group members, avatars, roles, handles, and activity
                            </p>
                          </div>
                        </div>
                        <div className="relative w-full sm:w-64">
                          <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                          />
                          <input
                            type="search"
                            value={memberQuery}
                            onChange={(e) => setMemberQuery(e.target.value)}
                            placeholder="Filter members, @handle, role…"
                            className="pc-input !pl-8 !py-1.5 text-xs"
                          />
                        </div>
                      </div>

                      {chatMembersState &&
                        chatMembersState.totalDeclared > chatMembersState.totalCaptured && (
                          <div className="px-4 py-2 border-b border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/70 text-xs text-[var(--pc-text-muted)] flex flex-wrap items-center justify-between gap-2 shrink-0">
                            <span>
                              Captured <strong>{chatMembersState.totalCaptured}</strong> of{" "}
                              <strong>{chatMembersState.totalDeclared.toLocaleString()}</strong> members so far. Click{" "}
                              <strong>Open in Telegram</strong> to pull the full roster with avatars now.
                            </span>
                            <a
                              href={mirrorTelegramTarget.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => void triggerTelegramSync(mirrorTelegramTarget)}
                              className="pc-btn pc-btn--secondary pc-btn--sm !text-xs no-underline shrink-0"
                            >
                              <ExternalLink size={12} />
                              Open in Telegram
                            </a>
                          </div>
                        )}

                      <div className="flex-1 overflow-y-auto p-4 md:p-5 bg-[var(--pc-surface-subtle)]/40">
                        {loadingMembers && !chatMembersState ? (
                          <p className="text-sm text-[var(--pc-text-muted)] text-center py-10 m-0">
                            Loading members…
                          </p>
                        ) : !chatMembersState || chatMembersState.members.length === 0 ? (
                          <div className="my-auto text-sm text-[var(--pc-text-muted)] py-10 text-center">
                            {memberQuery.trim()
                              ? "No members match this filter."
                              : "No members captured for this group yet. Open Group Info → Members on Telegram Web or run Autopilot."}
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                            {chatMembersState.members.map((mb) => {
                              const displayName =
                                mb.full_name ||
                                (mb.username ? `@${mb.username}` : mb.telegram_id ? `#${mb.telegram_id}` : "Member");
                              return (
                                <button
                                  key={mb.contact_id}
                                  type="button"
                                  onClick={() => navigateToContact(mb.contact_id)}
                                  className="pc-card p-3.5 text-left hover:border-[var(--pc-accent)] transition-colors cursor-pointer flex items-start gap-3 bg-[var(--pc-surface)]"
                                >
                                  <ChatAvatar name={displayName} src={mb.avatar_data} size={44} />
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                        <span className="font-semibold text-sm text-[var(--pc-text)] truncate">
                                          {displayName}
                                        </span>
                                        {mb.role && mb.role.toLowerCase() !== "member" && (
                                          <span className="pc-chip pc-chip--accent !text-[10px] !py-0">
                                            {mb.role}
                                          </span>
                                        )}
                                        {mb.is_bot && (
                                          <span className="pc-chip pc-chip--info !text-[10px] !py-0">Bot</span>
                                        )}
                                        {mb.notes && (
                                          <span
                                            className="pc-chip pc-chip--warn !text-[10px] !py-0"
                                            title="Has private note"
                                          >
                                            <StickyNote size={9} />
                                          </span>
                                        )}
                                      </div>
                                      {mb.message_count > 0 && (
                                        <span className="inline-flex items-center justify-center rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] text-[10px] font-semibold px-1.5 min-w-[20px] h-[18px] shrink-0">
                                          {mb.message_count} msg{mb.message_count === 1 ? "" : "s"}
                                        </span>
                                      )}
                                    </div>

                                    {(mb.username || mb.telegram_id || mb.phone) && (
                                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--pc-text-muted)] font-mono">
                                        {mb.username && <span>@{mb.username}</span>}
                                        {mb.phone && <span>{mb.phone}</span>}
                                        {mb.telegram_id && <span className="opacity-75">id:{mb.telegram_id}</span>}
                                      </div>
                                    )}

                                    {mb.bio && (
                                      <p className="text-xs text-[var(--pc-text)] m-0 line-clamp-2 leading-snug">
                                        {mb.bio}
                                      </p>
                                    )}

                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--pc-text-muted)] pt-0.5">
                                      <span className="truncate">{mb.status_text || ""}</span>
                                      <span className="shrink-0">
                                        {mb.last_message_at
                                          ? `Active ${formatShortTime(mb.last_message_at)}`
                                          : mb.last_seen_at
                                            ? `Seen ${formatShortTime(mb.last_seen_at)}`
                                            : ""}
                                      </span>
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : selectedChat ? (
                    <>
                      {/* Compact Echo-style single-bar header with top-right Add note button */}
                      <div className="px-4 py-2.5 border-b border-[var(--pc-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--pc-surface)]">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ChatAvatar
                            name={selectedChat.chat.title || selectedChat.chat.chat_key}
                            src={selectedChat.chat.avatar_data}
                            size={40}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0 truncate">
                                {selectedChat.activeTopic
                                  ? `# ${selectedChat.activeTopic}`
                                  : selectedChat.chat.title || selectedChat.chat.chat_key}
                              </h2>
                              <span className="pc-chip pc-chip--accent !text-[10.5px] shrink-0">
                                {selectedChat.activeTopic ? "Topic" : chatTypeLabel(selectedChat.chat.chat_type)}
                              </span>
                              {selectedChat.chat.is_pinned && !selectedChat.activeTopic && (
                                <span
                                  title="Pinned on Telegram"
                                  className="inline-flex items-center gap-1 pc-chip pc-chip--neutral !text-[10.5px] shrink-0"
                                >
                                  <Pin size={10} className="rotate-45 fill-current" />
                                  Pinned
                                </span>
                              )}
                            </div>
                            {(selectedChat.activeTopic ||
                              selectedChat.chat.username ||
                              (selectedChat.chat.member_count > 0 && !selectedChat.activeTopic)) && (
                              <div className="text-xs text-[var(--pc-text-muted)] truncate m-0 mt-0.5 flex items-center gap-1.5 flex-wrap">
                                {selectedChat.activeTopic && (
                                  <span>{selectedChat.chat.title || selectedChat.chat.chat_key}</span>
                                )}
                                {selectedChat.chat.username && <span>@{selectedChat.chat.username}</span>}
                                {selectedChat.chat.member_count > 0 && !selectedChat.activeTopic && (
                                  <button
                                    type="button"
                                    onClick={() => navigateToChatMembers(selectedChat.chat.id)}
                                    className="bg-transparent border-0 p-0 text-inherit cursor-pointer hover:text-[var(--pc-accent)] hover:underline"
                                    title="View all captured group members"
                                  >
                                    {selectedChat.chat.member_count.toLocaleString()} members
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {(selectedChat.chat.chat_type === "group" ||
                            selectedChat.chat.chat_type === "channel" ||
                            selectedChat.chat.member_count > 0) && (
                            <button
                              type="button"
                              className="pc-btn pc-btn--secondary pc-btn--sm"
                              onClick={() => navigateToChatMembers(selectedChat.chat.id)}
                              title="Open group members directory"
                            >
                              <Users size={14} />
                              <span className="hidden sm:inline">Members</span>
                            </button>
                          )}
                          {selectedChat.topics.length > 0 && !openForumChat && (
                            <button
                              type="button"
                              onClick={() => navigateToChat(selectedChat.chat.id, "", { keepFilters: true })}
                              className="pc-btn pc-btn--secondary pc-btn--sm"
                            >
                              <Hash size={13} />
                              <span>Topics ({selectedChat.topics.length})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="pc-btn pc-btn--secondary pc-btn--sm"
                            onClick={openChatNoteModal}
                          >
                            <StickyNote size={14} />
                            <span className="hidden sm:inline">
                              {selectedChat.chat.notes ? "Edit note" : "Add note"}
                            </span>
                          </button>
                          <Help topic="private_notes" />
                        </div>
                      </div>

                      {/* Compact private note strip (Echo style) when note exists */}
                      {selectedChat.chat.notes && (
                        <div className="px-4 py-1.5 border-b border-[var(--pc-border)] bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] text-xs flex items-center justify-between gap-2 shrink-0">
                          <span className="truncate">
                            <strong>Note:</strong> {selectedChat.chat.notes}
                          </span>
                          <button
                            type="button"
                            className="text-[11px] underline bg-transparent border-0 text-current cursor-pointer shrink-0"
                            onClick={openChatNoteModal}
                          >
                            Edit
                          </button>
                        </div>
                      )}

                      <div className="relative flex-1 min-h-0 bg-[var(--pc-surface-subtle)]/55">
                        <div
                          ref={chatScrollRef}
                          onScroll={handleChatScroll}
                          className="h-full overflow-y-auto px-4 md:px-6 py-4 flex flex-col"
                        >
                          {selectedChat.messages.length === 0 ? (
                            <div className="my-auto text-sm text-[var(--pc-text-muted)] py-8 text-center">
                              No messages captured for this chat yet. Open the conversation on Telegram Web, run
                              Autopilot, or import a Telegram <code>result.json</code> export.
                            </div>
                          ) : (
                            <div className="mt-auto flex flex-col gap-2">
                              {selectedChat.hasMore && (
                                <div className="flex justify-center pb-2">
                                  <button
                                    type="button"
                                    disabled={loadingOlder}
                                    onClick={() => void loadOlderMessages()}
                                    className="pc-btn pc-btn--secondary pc-btn--sm text-xs"
                                  >
                                    <ChevronUp size={14} />
                                    {loadingOlder ? "Loading older…" : "Load older messages"}
                                  </button>
                                </div>
                              )}

                              {selectedChat.messages.map((m, idx) => {
                                const prev = idx > 0 ? selectedChat.messages[idx - 1] : null;
                                const next =
                                  idx + 1 < selectedChat.messages.length ? selectedChat.messages[idx + 1] : null;
                                const day = localDayKey(m.sent_at);
                                const prevDay = prev ? localDayKey(prev.sent_at) : "";
                                const nextDay = next ? localDayKey(next.sent_at) : "";
                                const showDayDivider = Boolean(day) && day !== prevDay;
                                const showSender =
                                  !m.is_from_me &&
                                  (!prev ||
                                    prev.is_from_me ||
                                    prev.sender_name !== m.sender_name ||
                                    showDayDivider);
                                // Mirror Telegram: anchor sender avatar at the bottom-left of the last
                                // consecutive incoming message from that sender.
                                const isLastInSenderRun =
                                  !m.is_from_me &&
                                  (!next ||
                                    next.is_from_me ||
                                    next.sender_name !== m.sender_name ||
                                    (Boolean(nextDay) && nextDay !== day));
                                const senderDisplay =
                                  m.sender_name ||
                                  (selectedChat.chat.chat_type === "dm"
                                    ? selectedChat.chat.title || selectedChat.chat.chat_key
                                    : "Unknown");
                                const senderAvatarSrc =
                                  (m.sender_contact_id ? selectedChat.senderAvatars[m.sender_contact_id] : undefined) ||
                                  (m.sender_name
                                    ? selectedChat.senderAvatars[`name:${m.sender_name.trim().toLowerCase()}`]
                                    : undefined) ||
                                  (selectedChat.chat.chat_type === "dm" ? selectedChat.chat.avatar_data : undefined);

                                const reactions = parseReactions(m.reactions);
                                const hasThumb = Boolean(m.media_thumb_data);
                                const hasLinkPreview = Boolean(
                                  m.link_preview_title || m.link_preview_site || m.link_preview_desc,
                                );
                                const hidePlaceholderBody =
                                  hasThumb && /^\[(photo|video|sticker|media)\]$/i.test((m.body || "").trim());
                                const emojiOnly = !hasThumb && !hasLinkPreview && isEmojiOnlyText(m.body || "");

                                const bubble = (
                                  <div
                                    id={`wire-msg-${m.id}`}
                                    data-msg-id={m.id}
                                    className={`rounded-xl border px-3.5 py-2 text-sm shadow-2xs ${
                                      m.is_from_me
                                        ? "max-w-[78%] self-end rounded-tr-sm border-[var(--pc-accent)]/25 bg-[var(--pc-accent-soft)]"
                                        : "min-w-0 rounded-tl-sm border-[var(--pc-border)] bg-[var(--pc-surface)]"
                                    }${highlightedMsgId === m.id ? " wire-msg-highlight" : ""}`}
                                  >
                                    {(showSender || (m.topic_name && !selectedChat.activeTopic)) && (
                                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                                        {showSender && (
                                          <span className="text-xs font-semibold text-[var(--pc-accent)]">
                                            {m.sender_name || "Unknown"}
                                            {m.sender_username ? ` (@${m.sender_username})` : ""}
                                          </span>
                                        )}
                                        {m.topic_name && !selectedChat.activeTopic && (
                                          <span className="text-[10.5px] font-medium px-1.5 py-0 rounded bg-[var(--pc-surface-subtle)] text-[var(--pc-text-muted)]">
                                            # {m.topic_name}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                    {m.forwarded_from && (
                                      <div className="text-[11px] text-[var(--pc-text-muted)] mb-1">
                                        Forwarded from {m.forwarded_from}
                                      </div>
                                    )}
                                    {(m.reply_preview || m.reply_sender) && (
                                      <div className="rounded-md border-l-[3px] border-[var(--pc-accent)] bg-[var(--pc-accent-soft)]/55 px-2.5 py-1.5 mb-1.5 text-xs space-y-0.5">
                                        {m.reply_sender && (
                                          <div className="font-semibold text-[var(--pc-accent)] leading-tight truncate">
                                            {m.reply_sender}
                                          </div>
                                        )}
                                        {m.reply_preview && (
                                          <div className="text-[var(--pc-text-muted)] line-clamp-2 leading-snug">
                                            {m.reply_preview}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    {hasThumb && !hasLinkPreview && (
                                      <MediaThumbImage
                                        src={m.media_thumb_data}
                                        alt={m.media_type || "Media attachment"}
                                        onZoom={setLightboxUrl}
                                      />
                                    )}
                                    {!hidePlaceholderBody && m.body && (
                                      <div
                                        className={`text-[var(--pc-text)] whitespace-pre-wrap break-words ${
                                          emojiOnly ? "text-2xl leading-snug" : "text-sm leading-relaxed"
                                        }`}
                                      >
                                        {renderLinkedText(m.body)}
                                      </div>
                                    )}
                                    {hasLinkPreview && (
                                      <div className="mt-1.5 rounded-md border-l-[3px] border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/75 px-2.5 py-1.5 space-y-1 text-xs">
                                        {m.link_preview_site && (
                                          <div className="font-semibold text-[var(--pc-accent)]">
                                            {m.link_preview_site}
                                          </div>
                                        )}
                                        {m.link_preview_title &&
                                          (m.link_preview_url ? (
                                            <a
                                              href={m.link_preview_url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="font-medium text-[var(--pc-text)] hover:underline block"
                                            >
                                              {m.link_preview_title}
                                            </a>
                                          ) : (
                                            <div className="font-medium text-[var(--pc-text)]">
                                              {m.link_preview_title}
                                            </div>
                                          ))}
                                        {m.link_preview_desc && (
                                          <div className="text-[var(--pc-text-muted)] line-clamp-3">
                                            {m.link_preview_desc}
                                          </div>
                                        )}
                                        {hasThumb && (
                                          <MediaThumbImage
                                            src={m.media_thumb_data}
                                            alt={m.link_preview_title || "Link preview"}
                                            onZoom={setLightboxUrl}
                                          />
                                        )}
                                      </div>
                                    )}
                                    <div className="mt-1 flex items-end justify-between gap-2">
                                      <div className="flex items-center gap-1 flex-wrap">
                                        {reactions.map((rx) => (
                                          <span
                                            key={rx.emoji}
                                            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-none border ${
                                              rx.chosen
                                                ? "bg-[var(--pc-accent)]/15 border-[var(--pc-accent)]/40 text-[var(--pc-accent)] font-medium"
                                                : "bg-[var(--pc-surface-subtle)] border-[var(--pc-border)] text-[var(--pc-text)]"
                                            }`}
                                          >
                                            <span>{rx.emoji}</span>
                                            {rx.count > 1 && (
                                              <span className="text-[10px] opacity-80">{rx.count}</span>
                                            )}
                                          </span>
                                        ))}
                                      </div>
                                      <div
                                        title={fmtDate(m.sent_at)}
                                        className="text-[10.5px] text-[var(--pc-text-muted)] inline-flex items-center gap-1 ml-auto select-none shrink-0"
                                      >
                                        <span>{fmtTime(m.sent_at) || fmtDate(m.sent_at)}</span>
                                        {m.is_from_me && m.delivery_status === "read" && (
                                          <CheckCheck
                                            size={13}
                                            className="text-[var(--pc-accent)]"
                                            aria-label="Read"
                                          />
                                        )}
                                        {m.is_from_me && m.delivery_status === "sent" && (
                                          <Check
                                            size={13}
                                            className="text-[var(--pc-text-muted)]"
                                            aria-label="Sent"
                                          />
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );

                                return (
                                  <div key={m.id} className="flex flex-col gap-2">
                                    {showDayDivider && (
                                      <div className="flex justify-center my-1.5">
                                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[var(--pc-text-muted)] shadow-xs">
                                          {fmtDayLabel(m.sent_at)}
                                        </span>
                                      </div>
                                    )}
                                    {m.is_from_me ? (
                                      bubble
                                    ) : (
                                      <div className="flex items-end gap-2 self-start max-w-[85%]">
                                        <div className="w-[30px] shrink-0">
                                          {isLastInSenderRun && (
                                            <ChatAvatar name={senderDisplay} src={senderAvatarSrc} size={30} />
                                          )}
                                        </div>
                                        {bubble}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {chatScrolledUp && (
                          <button
                            type="button"
                            onClick={() => scrollChatToBottom(true)}
                            aria-label="Jump to latest message"
                            className="absolute bottom-3 right-4 pc-btn pc-btn--primary pc-btn--sm shadow-md rounded-full"
                          >
                            <ArrowDown size={14} />
                            Latest
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)] bg-[var(--pc-surface-subtle)]/40">
                      Select a chat to read captured messages.
                    </div>
                  )}
                </section>
              </div>
              </div>
            )}

            {/* CONTACTS (Echo 3-column avatar card grid) */}
            {tab === "contacts" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("contacts")} topic="contacts" />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-lg font-semibold m-0">Contacts</h1>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">
                      Captured Telegram contacts, @usernames, bios, and your private annotations.
                    </p>
                  </div>
                  <div className="relative w-full sm:w-72">
                    <Search
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                    />
                    <input
                      type="search"
                      value={contactQuery}
                      onChange={(e) => setContactQuery(e.target.value)}
                      placeholder="Search contacts…"
                      className="pc-input !pl-8"
                    />
                  </div>
                </div>

                {contacts.length === 0 ? (
                  <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                    No contacts found yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {contacts.map((c) => {
                      const label = c.full_name || (c.username ? `@${c.username}` : c.telegram_id || "Unnamed Contact");
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => navigateToContact(c.id)}
                          className="pc-card p-4 text-left space-y-2 hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ChatAvatar name={label} src={c.avatar_data} size={38} />
                              <div className="min-w-0">
                                <h3 className="text-sm font-semibold m-0 truncate text-[var(--pc-text)]">{label}</h3>
                                {c.username && c.full_name && (
                                  <p className="text-xs text-[var(--pc-text-muted)] m-0 truncate">@{c.username}</p>
                                )}
                              </div>
                            </div>
                            {c.notes && (
                              <span className="pc-chip pc-chip--warn shrink-0">
                                <StickyNote size={10} /> Note
                              </span>
                            )}
                          </div>
                          {c.phone && <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">{c.phone}</p>}
                          {c.bio && <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-2">{c.bio}</p>}
                          <p className="text-[11px] text-[var(--pc-text-muted)] m-0 pt-1">
                            Last seen {formatShortTime(c.last_seen_at) || "—"}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* MESSAGES (Echo unified card stream) */}
            {tab === "messages" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("messages")} topic="messages" />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-lg font-semibold m-0">Messages</h1>
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">
                      Chronological stream across all captured Telegram chats.
                    </p>
                  </div>
                  <div className="relative w-full sm:w-80">
                    <Search
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                    />
                    <input
                      type="search"
                      value={messageQuery}
                      onChange={(e) => setMessageQuery(e.target.value)}
                      placeholder="Filter messages or senders…"
                      className="pc-input !pl-8"
                    />
                  </div>
                </div>

                {messages.length === 0 ? (
                  <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                    No messages match your filter.
                  </div>
                ) : (
                  <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                    {messages.map((m) => (
                      <article key={m.id} className="p-4 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => navigateToChat(m.chat_id, m.topic_name || "", { msgId: m.id })}
                              className="pc-chip pc-chip--accent border-0 cursor-pointer"
                            >
                              {m.chat_title || "Chat"}
                              {m.topic_name ? ` · # ${m.topic_name}` : ""}
                            </button>
                            <span className="font-semibold text-[var(--pc-text)]">
                              {m.is_from_me ? m.sender_name || "You" : m.sender_name || "Contact"}
                            </span>
                            {m.is_from_me && <span className="pc-chip pc-chip--neutral">You</span>}
                            {m.media_type && <span className="pc-chip pc-chip--info uppercase">{m.media_type}</span>}
                          </div>
                          <span className="text-[var(--pc-text-muted)]">{fmtDate(m.sent_at)}</span>
                        </div>
                        {m.reply_preview && (
                          <div className="border-l-2 border-[var(--pc-accent)] pl-2.5 text-xs text-[var(--pc-text-muted)]">
                            {m.reply_preview}
                          </div>
                        )}
                        <p className="text-sm m-0 whitespace-pre-wrap break-words leading-relaxed">
                          {m.body || `[${m.media_type || "media"}]`}
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* JSON BACKFILL */}
            {tab === "import" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("import")} topic="import" />
                <div className="pc-card p-6 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-[var(--pc-text)] m-0 inline-flex items-center gap-1">
                    <span>Telegram Desktop JSON Export Backfill</span>
                    <Help topic="import" />
                  </h2>
                  <p className="text-sm text-[var(--pc-text-muted)] mt-1 m-0">
                    In Telegram Desktop, open <em>Settings → Advanced → Export Telegram data</em> (or export any single
                    chat) in <strong>Machine-readable JSON</strong> format and upload{" "}
                    <code className="text-[var(--pc-accent)]">result.json</code> here. Safe to re-upload anytime —
                    duplicates are merged idempotently.
                  </p>
                </div>
                <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--pc-border-strong)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 p-10 cursor-pointer transition-colors">
                  <Upload className="h-8 w-8 text-[var(--pc-accent)] mb-2" />
                  <span className="text-sm font-medium text-[var(--pc-text)]">
                    {importBusy ? "Importing…" : "Choose Telegram result.json"}
                  </span>
                  <span className="text-xs text-[var(--pc-text-muted)] mt-1">
                    Supports both single-chat exports and full account exports
                  </span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={importBusy}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleJSONUpload(f);
                      e.target.value = "";
                    }}
                  />
                </label>
                {importStatus && (
                  <div className="rounded-xl bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] px-4 py-3 text-sm font-medium">
                    {importStatus}
                  </div>
                )}
              </div>
              </div>
            )}

            {/* CHROME & MCP */}
            {tab === "connect" && (
              <div className="space-y-5">
                <PageExplainer id={helpIds.page("connect")} topic="connect" />
                <section className="pc-card p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
                        <span>Remote MCP Server</span>
                        <Help topic="mcp" />
                      </h2>
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
                        Connect Antigravity, Claude, Codex, or any MCP-compatible assistant to search and query your
                        Telegram archive using OAuth.
                      </p>
                    </div>
                    <span className="pc-chip pc-chip--accent">
                      <Shield size={11} /> OAuth 2.1 + PKCE
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs">
                      {mcpUrl}
                    </code>
                    <CopyButton value={mcpUrl} label="Copy MCP URL" />
                  </div>

                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Available tools: <code>wire_read</code>, <code>wire_write</code>, <code>wire_search</code>,{" "}
                    <code>wire_schema</code>, <code>wire_query</code>.
                  </p>
                </section>

                <section className="pc-card p-6 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold flex items-center gap-2 m-0">
                      <Key className="h-4 w-4 text-[var(--pc-accent)]" />
                      <span>Write-Only Chrome Ingest Tokens</span>
                      <Help topic="ingest_tokens" />
                    </h2>
                    <p className="text-xs text-[var(--pc-text-muted)] mt-1 m-0">
                      Tokens (<code>wire_ing_…</code>) can only push captures to <code>/api/ingest/batch</code>, test{" "}
                      <code>/api/ingest/ping</code>, and read PII-free URL queues from{" "}
                      <code>/api/ingest/enrichment-queue</code> for opt-in Autopilot. They cannot read your archive, run
                      SQL, or appear in backups.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[var(--pc-text-muted)]">
                      Server URL (for Chrome Extension)
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs text-[var(--pc-accent)] font-mono truncate">
                        {origin}
                      </code>
                      <CopyButton value={origin} label="Copy URL" />
                    </div>
                  </div>

                  <form onSubmit={createToken} className="flex flex-wrap gap-2">
                    <input
                      value={newTokenLabel}
                      onChange={(e) => setNewTokenLabel(e.target.value)}
                      placeholder="Token label (e.g. MacBook Chrome)"
                      className="pc-input flex-1 min-w-[200px]"
                    />
                    <button type="submit" className="pc-btn pc-btn--primary">
                      <Plus size={15} />
                      Generate Ingest Token
                    </button>
                  </form>

                  {createdToken && (
                    <div className="rounded-lg border border-[var(--pc-accent)]/40 bg-[var(--pc-accent-soft)] p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-xs text-[var(--pc-accent)]">
                          New token for &ldquo;{createdToken.label}&rdquo; — copy now, shown once!
                        </strong>
                        <button
                          type="button"
                          className="pc-btn pc-btn--ghost pc-btn--icon"
                          onClick={() => setCreatedToken(null)}
                          aria-label="Close"
                        >
                          <X size={14} />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="flex-1 min-w-[220px] px-3 py-2 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-xs break-all">
                          {createdToken.value}
                        </code>
                        <CopyButton value={createdToken.value} label="Copy token" />
                      </div>
                    </div>
                  )}

                  {tokens.length === 0 ? (
                    <p className="text-sm text-[var(--pc-text-muted)] m-0">
                      No ingest tokens yet. Generate one above for the Chrome extension.
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
                      {tokens.map((t) => (
                        <div
                          key={t.id}
                          className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[var(--pc-surface)]"
                        >
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{t.label}</span>
                              <span className={`pc-chip ${t.revoked_at ? "pc-chip--danger" : "pc-chip--accent"}`}>
                                {t.revoked_at ? "Revoked" : "Active"}
                              </span>
                            </div>
                            <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">
                              {t.token_prefix}… ·{" "}
                              {t.last_used_at ? `Last used ${fmtDate(t.last_used_at)}` : "Never used"}
                            </p>
                          </div>
                          {!t.revoked_at && (
                            <button
                              type="button"
                              onClick={() => void revokeToken(t.id)}
                              className="pc-btn pc-btn--danger-soft pc-btn--sm"
                            >
                              <Trash2 size={13} />
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="pc-card p-6 space-y-3">
                  <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
                    <span>Chrome Extension Setup</span>
                    <Help topic="autopilot" />
                  </h2>
                  <ol className="text-sm text-[var(--pc-text-muted)] space-y-2 pl-5 m-0 leading-relaxed">
                    <li>
                      Open <code>chrome://extensions</code> with <strong>Developer mode</strong> enabled.
                    </li>
                    <li>
                      Click <strong>Load unpacked</strong> and select <code>extension/dist</code> from{" "}
                      <code>pocketcontext-wire</code>.
                    </li>
                    <li>
                      Click the PocketContext Wire icon, paste your Server URL (<code>{origin}</code>) and an active{" "}
                      <code>wire_ing_…</code> token, then click <strong>Test connection</strong>.
                    </li>
                    <li>
                      Use <code>https://web.telegram.org</code> normally for 100% passive capture, or optionally start
                      read-only <strong>Autopilot</strong> from the extension popup (Start / Stop — skips
                      already-synced chats automatically).
                    </li>
                  </ol>
                </section>
              </div>
            )}

            {/* GUIDE */}
            {tab === "guide" && (() => {
              const focusTopic = guideTopicFromHash(hash);
              const groups: Array<{ id: "workspace" | "sync" | "setup"; title: string; subtitle: string }> = [
                {
                  id: "workspace",
                  title: "Workspace & Archive",
                  subtitle:
                    "Where to find your chats, group topics, member lists, contacts, full-text search, and private notes.",
                },
                {
                  id: "sync",
                  title: "Syncing with Telegram",
                  subtitle:
                    "How Wire stays up to date automatically, how Open in Telegram triggers an instant refresh, and how to import older history.",
                },
                {
                  id: "setup",
                  title: "Setup & AI Assistants",
                  subtitle:
                    "How to connect the Chrome extension safely and let AI assistants search your private Telegram archive.",
                },
              ];
              return (
                <div className="space-y-6">
                  <div className="pc-card p-5 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-base font-semibold text-[var(--pc-text)]">
                        <BookOpen className="h-4 w-4 text-[var(--pc-accent)]" />
                        PocketContext Wire Guide
                      </div>
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
                        Plain-language guide to every page, button, and workflow. Click any <strong>?</strong> icon
                        anywhere in the app to see where you are, what you can do next, or jump straight to its topic
                        here.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        showAllHelp();
                      }}
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                    >
                      Show all help tips again
                    </button>
                  </div>

                  <section className="pc-card p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
                      Quick Start in 3 Simple Steps
                    </h2>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/55 p-3.5 space-y-1">
                        <div className="font-semibold text-[var(--pc-text)]">1. Connect Chrome once</div>
                        <p className="m-0 text-[var(--pc-text-muted)] leading-relaxed">
                          Open{" "}
                          <button
                            type="button"
                            onClick={() => navigate("connect")}
                            className="bg-transparent border-0 p-0 text-[var(--pc-accent)] underline cursor-pointer font-medium"
                          >
                            Chrome &amp; MCP
                          </button>
                          , copy your Server URL, generate a token, and paste both into the Wire extension in Chrome.
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/55 p-3.5 space-y-1">
                        <div className="font-semibold text-[var(--pc-text)]">2. Sync your Telegram chats</div>
                        <p className="m-0 text-[var(--pc-text-muted)] leading-relaxed">
                          Use Telegram Web normally (Wire saves quietly in the background), turn on{" "}
                          <strong>Autopilot</strong> in the extension popup to back up all chats automatically, or
                          upload a Telegram <code>result.json</code> export in{" "}
                          <button
                            type="button"
                            onClick={() => navigate("import")}
                            className="bg-transparent border-0 p-0 text-[var(--pc-accent)] underline cursor-pointer font-medium"
                          >
                            JSON Backfill
                          </button>
                          .
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/55 p-3.5 space-y-1">
                        <div className="font-semibold text-[var(--pc-text)]">3. Search, annotate &amp; refresh</div>
                        <p className="m-0 text-[var(--pc-text-muted)] leading-relaxed">
                          Search across every message, add private notes on any chat or contact, and click{" "}
                          <strong>Open in Telegram</strong> in the top bar anytime you want to open that exact page in
                          Telegram and refresh it immediately.
                        </p>
                      </div>
                    </div>
                  </section>

                  {groups.map((grp) => {
                    const entries = (Object.entries(helpContent) as Array<[HelpTopic, (typeof helpContent)[HelpTopic]]>)
                      .filter(([, entry]) => entry.section === grp.id);
                    return (
                      <section key={grp.id} className="space-y-3">
                        <div>
                          <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">{grp.title}</h2>
                          <p className="text-xs text-[var(--pc-text-muted)] mt-0.5 m-0">{grp.subtitle}</p>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {entries.map(([key, entry]) => {
                            const highlighted = focusTopic === key;
                            return (
                              <article
                                key={key}
                                id={`guide-${key}`}
                                className={`pc-card p-4 space-y-1.5 transition-colors ${
                                  highlighted ? "border-[var(--pc-accent)] ring-2 ring-[var(--pc-accent)]/20" : ""
                                }`}
                              >
                                <div className="text-sm font-semibold text-[var(--pc-text)]">{entry.name}</div>
                                <p className="text-xs text-[var(--pc-text)] leading-relaxed m-0">{entry.what}</p>
                                <p className="text-xs text-[var(--pc-text-muted)] leading-relaxed m-0">
                                  {entry.action}
                                </p>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </main>
      </div>

      <BackupRestoreModal
        open={backupModalOpen}
        onClose={() => setBackupModalOpen(false)}
        onRestored={() => {
          setSelectedChat(null);
          setSelectedContact(null);
          setOpenForumChat(null);
          setForumTopics([]);
          setChatMembersState(null);
          setQuickSearchData(null);
          void loadOverview().catch(() => {});
          void loadChats().catch(() => {});
          void loadContacts().catch(() => {});
          void loadMessages().catch(() => {});
          refreshActiveMirrorView();
        }}
      />

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setLightboxUrl("")}
        >
          <div className="relative max-w-[92vw] max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxUrl("")}
              aria-label="Close preview"
              className="absolute -top-3 -right-3 pc-btn pc-btn--secondary pc-btn--icon rounded-full shadow-md"
            >
              <X size={16} />
            </button>
            <img
              src={lightboxUrl}
              alt="Captured Telegram media"
              className="block max-w-[92vw] max-h-[88vh] rounded-xl shadow-2xl object-contain bg-[var(--pc-surface)]"
            />
          </div>
        </div>
      )}

      {/* Chat Private Note Modal (Echo style, URL-linkable via ?note=1) */}
      {editingChatNote && selectedChat && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Edit chat note"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeChatNoteModal();
          }}
        >
          <div className="pc-dialog-content space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold m-0 truncate">
                Private Note — {selectedChat.chat.title || selectedChat.chat.chat_key}
              </h3>
              <button
                type="button"
                className="pc-btn pc-btn--ghost pc-btn--icon"
                onClick={closeChatNoteModal}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={saveChatNote} className="space-y-4">
              <textarea
                rows={5}
                value={chatNoteDraft}
                onChange={(e) => setChatNoteDraft(e.target.value)}
                placeholder="Your private notes about this chat (searchable via FTS5 & MCP)…"
                className="pc-textarea"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="pc-btn pc-btn--secondary"
                  onClick={closeChatNoteModal}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingChatNote} className="pc-btn pc-btn--primary">
                  {savingChatNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Contact Detail Modal (Echo style, URL-linkable via #/contacts/:id) */}
      {selectedContact && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Contact detail"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeContactModal();
          }}
        >
          <div className="pc-dialog-content space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <ChatAvatar
                  name={
                    selectedContact.contact.full_name ||
                    selectedContact.contact.username ||
                    selectedContact.contact.telegram_id ||
                    "?"
                  }
                  src={selectedContact.contact.avatar_data}
                  size={44}
                />
                <div className="min-w-0">
                  <h3 className="text-base font-semibold m-0 truncate">
                    {selectedContact.contact.full_name ||
                      (selectedContact.contact.username ? `@${selectedContact.contact.username}` : "Contact")}
                  </h3>
                  {selectedContact.contact.username && (
                    <p className="text-xs text-[var(--pc-text-muted)] m-0">@{selectedContact.contact.username}</p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {(() => {
                  const contactTarget = buildTelegramContactTarget(selectedContact.contact, telegramVariant);
                  return (
                    <a
                      href={contactTarget.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void triggerTelegramSync(contactTarget)}
                      title={contactTarget.tooltip}
                      className="pc-btn pc-btn--secondary pc-btn--sm no-underline shrink-0"
                    >
                      <ExternalLink size={13} />
                      <span>Open in Telegram</span>
                    </a>
                  );
                })()}
                <button
                  type="button"
                  onClick={closeContactModal}
                  className="pc-btn pc-btn--ghost pc-btn--icon"
                  aria-label="Close"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs m-0">
              {selectedContact.contact.phone && (
                <div>
                  <dt className="text-[var(--pc-text-muted)]">Phone</dt>
                  <dd className="font-mono m-0 mt-0.5">{selectedContact.contact.phone}</dd>
                </div>
              )}
              {selectedContact.contact.telegram_id && (
                <div>
                  <dt className="text-[var(--pc-text-muted)]">Telegram ID</dt>
                  <dd className="font-mono m-0 mt-0.5">{selectedContact.contact.telegram_id}</dd>
                </div>
              )}
              {selectedContact.contact.bio && (
                <div className="sm:col-span-2">
                  <dt className="text-[var(--pc-text-muted)]">Bio</dt>
                  <dd className="m-0 mt-0.5 whitespace-pre-wrap">{selectedContact.contact.bio}</dd>
                </div>
              )}
            </dl>

            <form onSubmit={saveContactNote} className="space-y-2.5">
              <label className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pc-text-muted)]">
                <span>Private note (searchable via MCP)</span>
                <Help topic="private_notes" />
              </label>
              <textarea
                rows={3}
                value={contactNoteDraft}
                onChange={(e) => setContactNoteDraft(e.target.value)}
                placeholder="Private context about this contact…"
                className="pc-textarea"
              />
              <div className="flex justify-end">
                <button type="submit" disabled={savingContactNote} className="pc-btn pc-btn--primary pc-btn--sm">
                  {savingContactNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>

            <div className="space-y-2 pt-2 border-t border-[var(--pc-border)]">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)] m-0">
                Recent Messages ({selectedContact.messages.length})
              </h4>
              {selectedContact.messages.length === 0 ? (
                <p className="text-xs text-[var(--pc-text-muted)] m-0">No messages recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {selectedContact.messages.slice(0, 12).map((m) => (
                    <div key={m.id} className="rounded-lg p-2.5 bg-[var(--pc-surface-subtle)] text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--pc-text-muted)]">
                        <button
                          type="button"
                          className="font-medium text-[var(--pc-accent)] bg-transparent border-0 p-0 cursor-pointer"
                          onClick={() => navigateToChat(m.chat_id, m.topic_name || "", { msgId: m.id })}
                        >
                          Open chat{m.topic_name ? ` (# ${m.topic_name})` : ""}
                        </button>
                        <span>{fmtDate(m.sent_at)}</span>
                      </div>
                      <p className="m-0 whitespace-pre-wrap text-[var(--pc-text)] line-clamp-3">{m.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
