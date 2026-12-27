import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Check,
  Chrome,
  Copy,
  Download,
  Hash,
  Key,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type ChatRecord,
  type ContactRecord,
  type IngestRunRecord,
  type IngestTokenMeta,
  type MessageRecord,
  type SearchResultItem,
} from "./api";
import Brand from "./Brand";
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import { useColorScheme } from "./theme";

type Tab = "overview" | "chats" | "contacts" | "messages" | "import" | "connect";
type ChatFilter = "all" | "dm" | "group" | "channel";

function tabFromHash(hash: string): Tab {
  const clean = hash.replace(/^#\/?/, "").split("?")[0];
  switch (clean) {
    case "chats":
    case "contacts":
    case "messages":
    case "import":
    case "connect":
      return clean;
    default:
      return "overview";
  }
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

export default function App() {
  const [scheme, setScheme] = useColorScheme();
  const [signedIn, setSignedIn] = useState(() => api.isSignedIn());
  const [hash, setHash] = useState(() => window.location.hash);
  const [tab, setTab] = useState<Tab>(() => tabFromHash(window.location.hash));
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [recentRuns, setRecentRuns] = useState<IngestRunRecord[]>([]);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [tokens, setTokens] = useState<IngestTokenMeta[]>([]);

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  // Global FTS5 search state
  const [searchIndex, setSearchIndex] = useState("messages");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResultItem[] | null>(null);

  // Detail state
  const [selectedChat, setSelectedChat] = useState<{
    chat: ChatRecord;
    messages: MessageRecord[];
  } | null>(null);
  const [chatNoteDraft, setChatNoteDraft] = useState("");
  const [chatNoteSaved, setChatNoteSaved] = useState(false);

  const [selectedContact, setSelectedContact] = useState<{
    contact: ContactRecord;
    messages: MessageRecord[];
  } | null>(null);
  const [contactNoteDraft, setContactNoteDraft] = useState("");

  // Tokens & JSON Backfill
  const [newTokenLabel, setNewTokenLabel] = useState("Chrome Extension");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState("");
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    return api.onAuthChange(() => setSignedIn(api.isSignedIn()));
  }, []);

  useEffect(() => {
    const onHash = () => {
      setHash(window.location.hash);
      setTab(tabFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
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

  const navigate = (next: Tab) => {
    window.location.hash = `#/${next === "overview" ? "" : next}`;
    setTab(next);
    setMobileMenu(false);
    setQuery("");
    setErr("");
  };

  const loadTab = useCallback(async (activeTab: Tab, q = "", filterType: ChatFilter = "all") => {
    if (!api.isSignedIn()) return;
    setLoading(true);
    setErr("");
    try {
      if (activeTab === "overview") {
        const data = await api.read<{ counts: Record<string, number>; recent_runs: IngestRunRecord[] }>(
          "stats.overview",
        );
        setCounts(data.counts || {});
        setRecentRuns(data.recent_runs || []);
      } else if (activeTab === "chats") {
        const input: Record<string, unknown> = { query: q, limit: 120 };
        if (filterType !== "all") input.chat_type = filterType;
        const data = await api.read<{ items: ChatRecord[] }>("chat.list", input);
        setChats(data.items || []);
      } else if (activeTab === "contacts") {
        const data = await api.read<{ items: ContactRecord[] }>("contact.list", { query: q, limit: 120 });
        setContacts(data.items || []);
      } else if (activeTab === "messages") {
        const data = await api.read<{ items: MessageRecord[] }>("message.list", { query: q, limit: 120 });
        setMessages(data.items || []);
      } else if (activeTab === "connect") {
        const data = await api.read<{ items: IngestTokenMeta[] }>("token.list");
        setTokens(data.items || []);
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (signedIn) {
      void loadTab(tab, query, chatFilter);
    }
  }, [signedIn, tab, chatFilter, loadTab]);

  if (!signedIn) {
    return (
      <SignIn
        onHashRestored={(restored) => {
          setHash(restored);
          setTab(tabFromHash(restored));
        }}
      />
    );
  }

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const runGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setLoading(true);
    setErr("");
    try {
      const res = await api.search(searchIndex, searchQuery.trim(), 25);
      setSearchResults(res.hits || res.results || []);
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setLoading(false);
    }
  };

  const openChat = async (id: string) => {
    try {
      const data = await api.read<{ chat: ChatRecord; messages: MessageRecord[] }>("chat.get", { id });
      setSelectedChat(data);
      setChatNoteDraft(data.chat.notes || "");
      setChatNoteSaved(false);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const saveChatNote = async () => {
    if (!selectedChat) return;
    try {
      await api.write("chat.note", { id: selectedChat.chat.id, notes: chatNoteDraft });
      setSelectedChat({
        ...selectedChat,
        chat: { ...selectedChat.chat, notes: chatNoteDraft },
      });
      setChatNoteSaved(true);
      setTimeout(() => setChatNoteSaved(false), 1800);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const openContact = async (id: string) => {
    try {
      const data = await api.read<{ contact: ContactRecord; messages: MessageRecord[] }>("contact.get", { id });
      setSelectedContact(data);
      setContactNoteDraft(data.contact.notes || "");
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const saveContactNote = async () => {
    if (!selectedContact) return;
    try {
      await api.write("contact.note", { id: selectedContact.contact.id, notes: contactNoteDraft });
      setSelectedContact({
        ...selectedContact,
        contact: { ...selectedContact.contact, notes: contactNoteDraft },
      });
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.write<{ token: string; meta: IngestTokenMeta }>("token.create", {
        label: newTokenLabel.trim() || "Chrome Extension",
      });
      setCreatedToken(res.token);
      setNewTokenLabel("Chrome Extension");
      void loadTab("connect");
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const revokeToken = async (id: string) => {
    try {
      await api.write("token.revoke", { id });
      void loadTab("connect");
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
      void loadTab("overview");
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
    { id: "chats", label: "Chats & Channels", icon: Send },
    { id: "contacts", label: "Contacts", icon: Users },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "import", label: "JSON Backfill", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: Chrome },
  ];

  const currentLabel = navItems.find((n) => n.id === tab)?.label || "Overview";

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
        <a
          href="/api/wire/portable-backup"
          className="pc-btn pc-btn--ghost pc-btn--sm text-xs min-w-0 truncate"
          title="Download Portable Backup"
        >
          <Download size={14} />
          <span className="truncate">Backup</span>
        </a>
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
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-[var(--pc-text-muted)] min-w-0">
              <span className="hidden sm:inline shrink-0">Wire</span>
              <span className="hidden sm:inline opacity-45" aria-hidden="true">/</span>
              <strong className="font-semibold text-[var(--pc-text)] truncate">{currentLabel}</strong>
            </nav>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadTab(tab, query, chatFilter)}
              className="pc-btn pc-btn--secondary pc-btn--sm"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </header>

        <main className="flex-1 min-w-0 p-4 md:p-8">
          <div className="max-w-5xl mx-auto space-y-6">
            {err && (
              <div
                role="alert"
                className="rounded-xl px-4 py-3 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] border border-[var(--pc-danger)]/20"
              >
                {err}
              </div>
            )}

            {/* OVERVIEW */}
            {tab === "overview" && (
              <div className="space-y-6">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    { label: "Chats & Channels", val: counts.chats ?? 0, target: "chats" as Tab },
                    { label: "Contacts", val: counts.contacts ?? 0, target: "contacts" as Tab },
                    { label: "Messages", val: counts.messages ?? 0, target: "messages" as Tab },
                    { label: "Ingest Runs", val: counts.ingest_runs ?? 0, target: "connect" as Tab },
                  ].map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => navigate(c.target)}
                      className="pc-card text-left p-4 hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-medium text-[var(--pc-text-muted)]">{c.label}</div>
                      <div className="mt-1 text-2xl font-bold tracking-tight text-[var(--pc-text)]">{c.val}</div>
                    </button>
                  ))}
                </div>

                {/* Global FTS5 Search */}
                <div className="pc-card p-5 space-y-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--pc-text)]">
                    <Search className="h-4 w-4 text-[var(--pc-accent)]" />
                    Instant Full-Text Search (FTS5)
                  </div>
                  <form onSubmit={runGlobalSearch} className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={searchIndex}
                      onChange={(e) => setSearchIndex(e.target.value)}
                      className="pc-select sm:w-44"
                    >
                      <option value="messages">Messages</option>
                      <option value="chats">Chats</option>
                      <option value="contacts">Contacts</option>
                    </select>
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search Telegram messages, channels, groups, or people…"
                      className="pc-input flex-1"
                    />
                    <button type="submit" className="pc-btn pc-btn--primary">
                      Search
                    </button>
                  </form>

                  {searchResults && (
                    <div className="space-y-2 pt-2">
                      <div className="text-xs text-[var(--pc-text-muted)]">
                        {searchResults.length} result{searchResults.length === 1 ? "" : "s"} in{" "}
                        <span className="font-mono text-[var(--pc-accent)]">{searchIndex}</span>
                      </div>
                      {searchResults.length === 0 ? (
                        <div className="text-sm text-[var(--pc-text-muted)] py-3">No matches found.</div>
                      ) : (
                        <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] overflow-hidden">
                          {searchResults.map((r) => (
                            <div
                              key={r.id}
                              className="p-3 flex items-center justify-between gap-3 hover:bg-[var(--pc-surface-subtle)]/60"
                            >
                              <div className="text-sm text-[var(--pc-text)] line-clamp-2">
                                {r.excerpt || r.snippet || r.id}
                              </div>
                              {searchIndex === "chats" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigate("chats");
                                    void openChat(r.id);
                                  }}
                                  className="shrink-0 text-xs font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                                >
                                  Open
                                </button>
                              )}
                              {searchIndex === "contacts" && (
                                <button
                                  type="button"
                                  onClick={() => void openContact(r.id)}
                                  className="shrink-0 text-xs font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                                >
                                  Inspect
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Recent Ingest Runs */}
                <div className="pc-card p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">Recent Capture Batches</h2>
                  {recentRuns.length === 0 ? (
                    <p className="text-sm text-[var(--pc-text-muted)] m-0">
                      No captures yet. Go to <strong>Chrome &amp; MCP</strong> to generate an ingest token for the Wire
                      Chrome extension on <code>web.telegram.org</code>, or upload a Telegram Desktop{" "}
                      <code>result.json</code> export under <strong>JSON Backfill</strong>.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="text-[var(--pc-text-muted)] border-b border-[var(--pc-border)]">
                          <tr>
                            <th className="py-2 pr-3 font-medium">When</th>
                            <th className="py-2 pr-3 font-medium">Source</th>
                            <th className="py-2 pr-3 font-medium">Surface</th>
                            <th className="py-2 pr-3 font-medium">Upserted</th>
                            <th className="py-2 font-medium">Page / File</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--pc-border)]">
                          {recentRuns.map((run) => (
                            <tr key={run.id} className="hover:bg-[var(--pc-surface-subtle)]/50">
                              <td className="py-2.5 pr-3 text-[var(--pc-text)] whitespace-nowrap">
                                {fmtDate(run.created)}
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className="pc-chip pc-chip--accent">{run.source}</span>
                              </td>
                              <td className="py-2.5 pr-3 text-[var(--pc-text)]">{run.surface}</td>
                              <td className="py-2.5 pr-3 font-mono font-semibold text-[var(--pc-text)]">
                                {run.items_upserted}
                              </td>
                              <td className="py-2.5 text-[var(--pc-text-muted)] truncate max-w-xs">
                                {run.page_url || "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* CHATS */}
            {tab === "chats" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="pc-seg">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "dm", label: "Direct" },
                        { id: "group", label: "Groups" },
                        { id: "channel", label: "Channels" },
                      ] as Array<{ id: ChatFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        aria-pressed={chatFilter === f.id}
                        onClick={() => setChatFilter(f.id)}
                        className="pc-seg-item"
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-h-[540px]">
                  <div className="pc-card overflow-hidden flex flex-col">
                    <div className="p-3 border-b border-[var(--pc-border)]">
                      <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void loadTab("chats", query, chatFilter);
                        }}
                        placeholder="Search chats…"
                        className="pc-input text-xs"
                      />
                    </div>
                    <div className="divide-y divide-[var(--pc-border)] overflow-y-auto flex-1">
                      {chats.map((ch) => {
                        const active = selectedChat?.chat.id === ch.id;
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() => void openChat(ch.id)}
                            className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                              active ? "bg-[var(--pc-accent-soft)]" : "hover:bg-[var(--pc-surface-subtle)]/70"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div
                                className={`text-sm font-semibold truncate ${
                                  active ? "text-[var(--pc-accent)]" : "text-[var(--pc-text)]"
                                }`}
                              >
                                {ch.title || (ch.username ? `@${ch.username}` : ch.chat_key)}
                              </div>
                              <span className="pc-chip pc-chip--neutral text-[10px]">
                                {chatTypeLabel(ch.chat_type)}
                              </span>
                            </div>
                            <div className="text-xs text-[var(--pc-text-muted)] truncate mt-0.5">
                              {ch.last_message_preview || "—"}
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-[var(--pc-text-muted)] mt-1">
                              <span>{fmtDate(ch.last_message_at)}</span>
                              {ch.message_count > 0 && <span>{ch.message_count} msgs</span>}
                            </div>
                          </button>
                        );
                      })}
                      {chats.length === 0 && (
                        <div className="p-6 text-xs text-[var(--pc-text-muted)] text-center">
                          No Telegram chats captured yet.
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="md:col-span-2 pc-card p-5 flex flex-col gap-4">
                    {selectedChat ? (
                      <>
                        <div className="pb-3 border-b border-[var(--pc-border)] flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0 truncate">
                                {selectedChat.chat.title || selectedChat.chat.chat_key}
                              </h2>
                              <span className="pc-chip pc-chip--accent">
                                {chatTypeLabel(selectedChat.chat.chat_type)}
                              </span>
                            </div>
                            <div className="text-xs text-[var(--pc-text-muted)] mt-1 flex flex-wrap gap-2">
                              {selectedChat.chat.username && <span>@{selectedChat.chat.username}</span>}
                              {selectedChat.chat.member_count > 0 && (
                                <span>{selectedChat.chat.member_count} members</span>
                              )}
                              <span>
                                {selectedChat.messages.length} message
                                {selectedChat.messages.length === 1 ? "" : "s"} captured
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="space-y-2.5 overflow-y-auto flex-1 max-h-[420px]">
                          {selectedChat.messages.map((m) => (
                            <div
                              key={m.id}
                              className={`rounded-xl border p-3.5 ${
                                m.is_from_me
                                  ? "border-[var(--pc-accent)]/30 bg-[var(--pc-accent-soft)]/50"
                                  : "border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60"
                              }`}
                            >
                              <div className="flex items-center justify-between text-xs mb-1 gap-2">
                                <span className="font-semibold text-[var(--pc-accent)]">
                                  {m.sender_name || (m.is_from_me ? "Me" : "Unknown")}
                                  {m.sender_username ? ` (@${m.sender_username})` : ""}
                                </span>
                                <span className="text-[var(--pc-text-muted)]">{fmtDate(m.sent_at)}</span>
                              </div>
                              {m.forwarded_from && (
                                <div className="text-[11px] text-[var(--pc-text-muted)] mb-1">
                                  Forwarded from {m.forwarded_from}
                                </div>
                              )}
                              {m.reply_preview && (
                                <div className="border-l-2 border-[var(--pc-accent)] pl-2.5 py-0.5 mb-1.5 text-xs text-[var(--pc-text-muted)] line-clamp-2">
                                  {m.reply_preview}
                                </div>
                              )}
                              <div className="text-sm text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed">
                                {m.body}
                              </div>
                            </div>
                          ))}
                          {selectedChat.messages.length === 0 && (
                            <div className="text-sm text-[var(--pc-text-muted)] py-8 text-center">
                              No messages captured for this chat yet.
                            </div>
                          )}
                        </div>

                        <div className="pt-3 border-t border-[var(--pc-border)] space-y-2">
                          <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                            Private Chat Notes (searchable via MCP)
                          </label>
                          <div className="flex gap-2">
                            <input
                              value={chatNoteDraft}
                              onChange={(e) => setChatNoteDraft(e.target.value)}
                              placeholder="Add context about this chat or channel…"
                              className="pc-input flex-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void saveChatNote()}
                              className="pc-btn pc-btn--primary pc-btn--sm"
                            >
                              {chatNoteSaved ? "Saved" : "Save"}
                            </button>
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="flex-1 flex items-center justify-center text-sm text-[var(--pc-text-muted)]">
                        Select a chat or channel to inspect captured messages.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* CONTACTS */}
            {tab === "contacts" && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadTab("contacts", query);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter contacts by name, @username, phone, bio…"
                    className="pc-input flex-1"
                  />
                  <button type="submit" className="pc-btn pc-btn--secondary">
                    Filter
                  </button>
                </form>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {contacts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => void openContact(c.id)}
                      className="pc-card text-left hover:border-[var(--pc-accent)] p-4 space-y-1.5 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-sm text-[var(--pc-text)] truncate">
                          {c.full_name || (c.username ? `@${c.username}` : c.telegram_id || c.id)}
                        </div>
                        {c.username && <span className="pc-chip pc-chip--accent">@{c.username}</span>}
                      </div>
                      {c.bio && <div className="text-xs text-[var(--pc-text-muted)] line-clamp-2">{c.bio}</div>}
                      <div className="flex items-center gap-3 text-[11px] text-[var(--pc-text-muted)] pt-1">
                        {c.phone && <span>{c.phone}</span>}
                        <span className="ml-auto">Seen {fmtDate(c.last_seen_at)}</span>
                      </div>
                    </button>
                  ))}
                  {contacts.length === 0 && (
                    <div className="col-span-full text-sm text-[var(--pc-text-muted)] py-10 text-center">
                      No contacts captured yet.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* MESSAGES STREAM */}
            {tab === "messages" && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadTab("messages", query);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter messages by text, sender, or chat…"
                    className="pc-input flex-1"
                  />
                  <button type="submit" className="pc-btn pc-btn--secondary">
                    Filter
                  </button>
                </form>

                <div className="space-y-2.5">
                  {messages.map((m) => (
                    <article key={m.id} className="pc-card p-4 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-[var(--pc-accent)] truncate">
                            {m.sender_name || (m.is_from_me ? "Me" : "Unknown")}
                          </span>
                          {m.chat_title && (
                            <span className="inline-flex items-center gap-1 text-[var(--pc-text-muted)] truncate">
                              <Hash className="h-3 w-3" />
                              {m.chat_title}
                            </span>
                          )}
                        </div>
                        <span className="text-[var(--pc-text-muted)] shrink-0">{fmtDate(m.sent_at)}</span>
                      </div>
                      <p className="text-sm text-[var(--pc-text)] whitespace-pre-wrap m-0 leading-relaxed">
                        {m.body}
                      </p>
                    </article>
                  ))}
                  {messages.length === 0 && (
                    <div className="text-sm text-[var(--pc-text-muted)] py-10 text-center">
                      No messages captured yet.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* JSON BACKFILL */}
            {tab === "import" && (
              <div className="pc-card p-6 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-[var(--pc-text)] m-0">
                    Telegram Desktop JSON Export Backfill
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
            )}

            {/* CHROME & MCP */}
            {tab === "connect" && (
              <div className="space-y-6">
                <div className="pc-card p-5 space-y-3">
                  <h2 className="text-base font-semibold text-[var(--pc-text)] m-0">
                    Remote MCP (OAuth 2.1)
                  </h2>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Connect Antigravity, Claude, or Codex to query your Telegram archive via{" "}
                    <code className="text-[var(--pc-accent)]">wire_search</code>,{" "}
                    <code className="text-[var(--pc-accent)]">wire_query</code>,{" "}
                    <code className="text-[var(--pc-accent)]">wire_read</code>,{" "}
                    <code className="text-[var(--pc-accent)]">wire_schema</code>, and{" "}
                    <code className="text-[var(--pc-accent)]">wire_write</code>.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] px-3 py-2 text-xs text-[var(--pc-accent)] font-mono truncate">
                      {mcpUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText("mcp", mcpUrl)}
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                    >
                      {copiedKey === "mcp" ? (
                        <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedKey === "mcp" ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                <div className="pc-card p-5 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--pc-text)] flex items-center gap-2 m-0">
                      <Key className="h-4 w-4 text-[var(--pc-accent)]" />
                      Chrome Extension Write-Only Ingest Tokens
                    </h2>
                    <p className="text-xs text-[var(--pc-text-muted)] mt-1 m-0">
                      Ingest tokens can <strong>only push</strong> observations to{" "}
                      <code>{origin}/api/ingest/batch</code>. They cannot read your archive or call MCP.
                    </p>
                  </div>

                  <form onSubmit={createToken} className="flex gap-2">
                    <input
                      value={newTokenLabel}
                      onChange={(e) => setNewTokenLabel(e.target.value)}
                      placeholder="Device label (e.g. MacBook Chrome)"
                      className="pc-input flex-1"
                    />
                    <button type="submit" className="pc-btn pc-btn--primary">
                      <Plus className="h-4 w-4" />
                      Generate Token
                    </button>
                  </form>

                  {createdToken && (
                    <div className="rounded-xl bg-[var(--pc-accent-soft)] border border-[var(--pc-accent)]/25 p-4 space-y-2">
                      <div className="text-xs font-semibold text-[var(--pc-accent)]">
                        Copy this token now — it will never be shown again:
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 rounded-lg bg-[var(--pc-surface)] border border-[var(--pc-border)] px-3 py-2 text-xs font-mono text-[var(--pc-text)] break-all">
                          {createdToken}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyText("tok", createdToken)}
                          className="pc-btn pc-btn--primary pc-btn--sm"
                        >
                          {copiedKey === "tok" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedKey === "tok" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] overflow-hidden">
                    {tokens.map((t) => (
                      <div key={t.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-medium text-[var(--pc-text)]">
                            {t.label}{" "}
                            <span className="font-mono text-[var(--pc-text-muted)] ml-1">{t.token_prefix}…</span>
                          </div>
                          <div className="text-[var(--pc-text-muted)] mt-0.5">
                            Created {fmtDate(t.created)} · Last used {fmtDate(t.last_used_at)}
                          </div>
                        </div>
                        {t.revoked_at ? (
                          <span className="pc-chip pc-chip--danger">Revoked</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void revokeToken(t.id)}
                            className="pc-btn pc-btn--danger-soft pc-btn--sm"
                          >
                            <Trash2 className="h-3 w-3" />
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                    {tokens.length === 0 && (
                      <div className="p-4 text-xs text-[var(--pc-text-muted)] text-center">
                        No ingest tokens created yet.
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-4 text-xs text-[var(--pc-text-muted)] space-y-1.5">
                    <div className="font-semibold text-[var(--pc-text)]">
                      Chrome Extension Setup (Unpacked / Developer Mode)
                    </div>
                    <ol className="list-decimal list-inside space-y-1 m-0 pl-0">
                      <li>
                        Open <code>chrome://extensions</code> and enable <strong>Developer mode</strong>.
                      </li>
                      <li>
                        Click <strong>Load unpacked</strong> and select <code>extension/dist</code> from{" "}
                        <code>pocketcontext-wire</code>.
                      </li>
                      <li>
                        Click the Wire icon in Chrome, paste Server URL{" "}
                        <code className="text-[var(--pc-accent)]">{origin}</code> and your{" "}
                        <code>wire_ing_…</code> token, then use <code>web.telegram.org</code> normally.
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Contact Detail Modal */}
      {selectedContact && (
        <div className="pc-dialog-backdrop" onClick={() => setSelectedContact(null)}>
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[var(--pc-text)] m-0">
                  {selectedContact.contact.full_name || selectedContact.contact.username}
                </h2>
                <div className="text-xs text-[var(--pc-text-muted)] mt-1 flex flex-wrap gap-3">
                  {selectedContact.contact.username && <span>@{selectedContact.contact.username}</span>}
                  {selectedContact.contact.phone && <span>{selectedContact.contact.phone}</span>}
                  {selectedContact.contact.telegram_id && <span>ID {selectedContact.contact.telegram_id}</span>}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedContact(null)}
                className="pc-btn pc-btn--ghost pc-btn--sm"
              >
                Close
              </button>
            </div>

            {selectedContact.contact.bio && (
              <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3.5 text-xs text-[var(--pc-text)] whitespace-pre-wrap">
                {selectedContact.contact.bio}
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                Personal Notes (searchable via MCP)
              </label>
              <textarea
                rows={3}
                value={contactNoteDraft}
                onChange={(e) => setContactNoteDraft(e.target.value)}
                placeholder="Add private context about this contact…"
                className="pc-textarea"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedContact(null)}
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => void saveContactNote()}
                  className="pc-btn pc-btn--primary pc-btn--sm"
                >
                  Save Note
                </button>
              </div>
            </div>

            {selectedContact.messages.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                  Recent Messages ({selectedContact.messages.length})
                </div>
                {selectedContact.messages.slice(0, 6).map((m) => (
                  <div
                    key={m.id}
                    className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3 text-xs text-[var(--pc-text)] line-clamp-3"
                  >
                    {m.body}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
