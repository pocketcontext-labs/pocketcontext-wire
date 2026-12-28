import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Check,
  Clock,
  Filter,
  Hash,
  Image,
  Link2,
  MessageSquare,
  MessagesSquare,
  Search,
  StickyNote,
  User,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type GlobalSearchHit,
  type GlobalSearchResponse,
} from "./api";
import { helpIds, PageExplainer } from "./HideHelp";
import {
  clearRecentSearches,
  dataUriToBlobUrl,
  loadRecentSearches,
  saveRecentSearch,
  splitHighlightSegments,
} from "./kit";
import {
  buildHash,
  parseRoute,
  type GlobalSearchDateWindow,
  type GlobalSearchEntityType,
  type GlobalSearchSort,
} from "./route";

const RECENT_SEARCHES_KEY = "wire_recent_global_searches";

export function HighlightedText({
  text,
  terms,
  className = "",
}: {
  text?: string;
  terms: string[];
  className?: string;
}) {
  const src = text || "";
  if (!src) return null;
  const segments = splitHighlightSegments(src, terms);
  if (segments.length === 1 && !segments[0].hit) {
    return <span className={className}>{src}</span>;
  }
  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark
            key={idx}
            className="bg-amber-200/80 dark:bg-amber-400/30 text-[var(--pc-text)] rounded px-0.5 font-semibold"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

function formatSearchTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function typeLabel(t: string): string {
  switch (t) {
    case "message":
      return "Message";
    case "chat":
      return "Chat";
    case "contact":
      return "Contact";
    default:
      return t;
  }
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

function initialsOf(name: string): string {
  const parts = (name || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return (parts[0] || "?").slice(0, 2).toUpperCase();
}

function SearchHitAvatar({ hit }: { hit: GlobalSearchHit }) {
  const [failed, setFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(hit.avatar_data), [hit.avatar_data]);
  useEffect(() => {
    setFailed(false);
  }, [blobUrl]);

  if (blobUrl && !failed) {
    return (
      <img
        src={blobUrl}
        alt=""
        onError={() => setFailed(true)}
        className="h-10 w-10 rounded-full object-cover border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]"
      />
    );
  }
  if (hit.type === "contact" || hit.type === "chat") {
    return (
      <div className="h-10 w-10 rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] flex items-center justify-center text-xs font-bold border border-[var(--pc-border)] select-none">
        {initialsOf(hit.title)}
      </div>
    );
  }
  return (
    <div className="h-10 w-10 rounded-full bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] flex items-center justify-center">
      <MessageSquare className="h-4 w-4 text-[var(--pc-accent)]" />
    </div>
  );
}

function hitHref(hit: GlobalSearchHit): string {
  if (hit.type === "message" && hit.chat_id) {
    return buildHash({
      tab: "chats",
      chatId: hit.chat_id,
      topic: hit.topic_name || undefined,
      msgId: hit.id,
    });
  }
  if (hit.type === "chat") {
    return buildHash({ tab: "chats", chatId: hit.id });
  }
  if (hit.type === "contact") {
    return buildHash({ tab: "contacts", contactId: hit.id });
  }
  return "#/search";
}

export interface GlobalSearchViewProps {
  hash: string;
  focusTick?: number;
  onOpenChat: (chatId: string, topic?: string, msgId?: string) => void;
  onOpenContact: (contactId: string) => void;
}

export default function GlobalSearchView({
  hash,
  focusTick = 0,
  onOpenChat,
  onOpenContact,
}: GlobalSearchViewProps) {
  const initial = useMemo(() => parseRoute(hash), [hash]);
  const [queryInput, setQueryInput] = useState(initial.q || "");
  const [typeFilter, setTypeFilter] = useState<GlobalSearchEntityType>(initial.searchType || "");
  const [sortBy, setSortBy] = useState<GlobalSearchSort>(initial.searchSort || "relevance");
  const [dateRange, setDateRange] = useState<GlobalSearchDateWindow>(initial.searchDate || "all");
  const [withNotes, setWithNotes] = useState(Boolean(initial.withNotes));
  const [withMedia, setWithMedia] = useState(Boolean(initial.withMedia));
  const [fromMe, setFromMe] = useState(Boolean(initial.fromMe));

  const [data, setData] = useState<GlobalSearchResponse | null>(null);
  const [items, setItems] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    loadRecentSearches(RECENT_SEARCHES_KEY),
  );
  const [mobileFacetsOpen, setMobileFacetsOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  // Sync URL hash changes into state when navigating externally (e.g. from Overview or Back/Forward).
  useEffect(() => {
    const p = parseRoute(hash);
    if (p.tab !== "search") return;
    setQueryInput(p.q || "");
    setTypeFilter(p.searchType || "");
    setSortBy(p.searchSort || "relevance");
    setDateRange(p.searchDate || "all");
    setWithNotes(Boolean(p.withNotes));
    setWithMedia(Boolean(p.withMedia));
    setFromMe(Boolean(p.fromMe));
  }, [hash]);

  useEffect(() => {
    inputRef.current?.focus();
    if (focusTick > 0) {
      inputRef.current?.select();
    }
  }, [focusTick]);

  const buildCurrentHash = useCallback(
    () =>
      buildHash({
        tab: "search",
        q: queryInput.trim(),
        searchType: typeFilter,
        searchSort: sortBy,
        searchDate: dateRange,
        withNotes,
        withMedia,
        fromMe,
      }),
    [queryInput, typeFilter, sortBy, dateRange, withNotes, withMedia, fromMe],
  );

  const hasAnyActiveFilter = Boolean(
    queryInput.trim() ||
      typeFilter ||
      (dateRange && dateRange !== "all") ||
      withNotes ||
      withMedia ||
      fromMe,
  );

  const executeSearch = useCallback(
    async (offsetVal = 0, append = false) => {
      if (!api.isSignedIn()) return;
      if (!hasAnyActiveFilter) {
        setData(null);
        setItems([]);
        setLoading(false);
        return;
      }
      const seq = ++seqRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setErr("");
      try {
        const res = await api.read<GlobalSearchResponse>("search.global", {
          query: queryInput.trim(),
          types: typeFilter ? [typeFilter] : [],
          sort: sortBy,
          date: dateRange,
          with_notes: withNotes,
          with_media: withMedia,
          from_me: fromMe,
          limit: 30,
          offset: offsetVal,
        });
        if (seq !== seqRef.current) return;
        setData(res);
        setItems((prev) => (append ? [...prev, ...(res.hits || [])] : res.hits || []));
        if (!append && queryInput.trim().length >= 2) {
          setRecentSearches(saveRecentSearch(RECENT_SEARCHES_KEY, queryInput.trim()));
        }
      } catch (e) {
        if (seq !== seqRef.current) return;
        setErr(errorMessage(e));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [hasAnyActiveFilter, queryInput, typeFilter, sortBy, dateRange, withNotes, withMedia, fromMe],
  );

  // Live 180ms debounced search + URL hash sync.
  useEffect(() => {
    const nextHash = buildCurrentHash();
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
    }
    const t = setTimeout(() => {
      void executeSearch(0, false);
    }, 180);
    return () => clearTimeout(t);
  }, [buildCurrentHash, executeSearch]);

  const clearAllFilters = () => {
    setTypeFilter("");
    setDateRange("all");
    setWithNotes(false);
    setWithMedia(false);
    setFromMe(false);
    setSortBy("relevance");
  };

  const openHitPrimary = (hit: GlobalSearchHit) => {
    if (hit.type === "message" && hit.chat_id) {
      onOpenChat(hit.chat_id, hit.topic_name || "", hit.id);
      return;
    }
    if (hit.type === "chat") {
      onOpenChat(hit.id);
      return;
    }
    if (hit.type === "contact") {
      onOpenContact(hit.id);
    }
  };

  const insertOperator = (snippet: string) => {
    const trimmed = queryInput.trim();
    const next = trimmed ? `${trimmed} ${snippet}` : snippet;
    setQueryInput(next);
    inputRef.current?.focus();
  };

  const copySearchLink = async () => {
    try {
      const abs = `${window.location.origin}${window.location.pathname}${buildCurrentHash()}`;
      await navigator.clipboard.writeText(abs);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore clipboard failures
    }
  };

  const facets = data?.facets;
  const totalAcrossTypes = (facets?.types || []).reduce((acc, b) => acc + b.count, 0);
  const highlightTerms = data?.highlight_terms || [];

  const dateCountMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const d of facets?.dates || []) {
      m[d.value] = d.count;
    }
    return m;
  }, [facets]);

  const activeChips: Array<{ label: string; onClear: () => void }> = [];
  if (typeFilter) activeChips.push({ label: `Type: ${typeLabel(typeFilter)}`, onClear: () => setTypeFilter("") });
  if (dateRange && dateRange !== "all") {
    const dl: Record<string, string> = {
      "7d": "Last 7 days",
      "30d": "Last 30 days",
      "90d": "Last 90 days",
      "365d": "Last year",
    };
    activeChips.push({ label: `Date: ${dl[dateRange] || dateRange}`, onClear: () => setDateRange("all") });
  }
  if (withNotes) activeChips.push({ label: "With notes", onClear: () => setWithNotes(false) });
  if (withMedia) activeChips.push({ label: "With media", onClear: () => setWithMedia(false) });
  if (fromMe) activeChips.push({ label: "Sent by me", onClear: () => setFromMe(false) });

  return (
    <div className="space-y-4">
      <PageExplainer id={helpIds.page("search")} topic="search" />

      {/* Main Search Bar + Syntax Helpers */}
      <div className="pc-card p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(0, false);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={inputRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder='Search Telegram archive… e.g. "release notes" from:ada has:media -draft'
              aria-label="Global search"
              className="pc-input !pl-9 !pr-9 w-full text-sm"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => setQueryInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] cursor-pointer bg-transparent border-0 p-0"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value === "newest" ? "newest" : "relevance")}
              aria-label="Sort results"
              className="pc-select text-xs h-9 !w-auto"
            >
              <option value="relevance">Sort: Relevance</option>
              <option value="newest">Sort: Newest</option>
            </select>
            <button type="submit" className="pc-btn pc-btn--primary pc-btn--sm h-9 px-4">
              Search
            </button>
            <button
              type="button"
              onClick={() => void copySearchLink()}
              title="Copy shareable Wire link for this search"
              className="pc-btn pc-btn--secondary pc-btn--sm h-9"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" /> : <Link2 className="h-3.5 w-3.5" />}
              <span className="hidden md:inline">{copiedLink ? "Copied" : "Link"}</span>
            </button>
          </div>
        </form>

        {/* Search operator chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--pc-text-muted)]">
          <span className="font-medium mr-0.5">Operators:</span>
          {[
            { label: '"exact phrase"', insert: '""' },
            { label: "-exclude", insert: "-" },
            { label: "from:", insert: "from:" },
            { label: "type:message", insert: "type:message" },
            { label: "has:note", insert: "has:note" },
            { label: "has:media", insert: "has:media" },
          ].map((op) => (
            <button
              key={op.label}
              type="button"
              onClick={() => insertOperator(op.insert)}
              className="font-mono px-2 py-0.5 rounded-md border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 hover:border-[var(--pc-accent)] text-[var(--pc-text)] cursor-pointer transition-colors"
            >
              {op.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMobileFacetsOpen((v) => !v)}
            className="lg:hidden ml-auto pc-btn pc-btn--secondary pc-btn--sm text-xs"
          >
            <Filter className="h-3.5 w-3.5" />
            Facets
          </button>
        </div>

        {/* Entity-Type Facet Bar */}
        {hasAnyActiveFilter && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--pc-border)]">
            <button
              type="button"
              onClick={() => setTypeFilter("")}
              className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                typeFilter === ""
                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
              }`}
            >
              All ({totalAcrossTypes.toLocaleString()})
            </button>
            {(
              facets?.types || [
                { value: "message", label: "Messages", count: 0 },
                { value: "chat", label: "Chats", count: 0 },
                { value: "contact", label: "Contacts", count: 0 },
              ]
            ).map((b) => {
              const val = b.value as GlobalSearchEntityType;
              const active = typeFilter === val;
              return (
                <button
                  key={b.value}
                  type="button"
                  onClick={() => setTypeFilter(active ? "" : val)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                      : b.count === 0
                        ? "bg-[var(--pc-surface)] text-[var(--pc-text-muted)] border-[var(--pc-border)] opacity-60 hover:opacity-100"
                        : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                  }`}
                >
                  {b.label} ({b.count.toLocaleString()})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Empty initial state: recent searches + starter queries */}
      {!hasAnyActiveFilter && (
        <div className="pc-card p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
              Search across your entire Telegram archive
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Ranks matches across Messages, Chats, Group Topics, Contacts, and Private Notes with live facets, date
              ranges, and highlighted snippets.
            </p>
          </div>
          {recentSearches.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--pc-text-muted)] flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" />
                  Recent searches
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearRecentSearches(RECENT_SEARCHES_KEY);
                    setRecentSearches([]);
                  }}
                  className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline cursor-pointer bg-transparent border-0 p-0"
                >
                  Clear history
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((rs) => (
                  <button
                    key={rs}
                    type="button"
                    onClick={() => setQueryInput(rs)}
                    className="pc-chip pc-chip--neutral hover:border-[var(--pc-accent)] border border-transparent cursor-pointer text-xs"
                  >
                    {rs}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--pc-text-muted)]">Try searching</div>
            <div className="flex flex-wrap gap-2">
              {[
                "has:note",
                "has:media",
                "is:mine",
                "type:chat",
                "type:contact",
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQueryInput(sample)}
                  className="font-mono text-xs px-2.5 py-1 rounded-lg border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 text-[var(--pc-text)] cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {err && (
        <div className="pc-card p-4 text-sm text-[var(--pc-danger)] bg-[var(--pc-danger-soft)]">
          {err}
        </div>
      )}

      {/* Faceted Search Workspace */}
      {hasAnyActiveFilter && (
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          {/* Left Facets Sidebar */}
          <aside
            className={`${mobileFacetsOpen ? "block" : "hidden"} lg:block pc-card p-4 space-y-5 lg:sticky lg:top-16`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)]">
                Facets
              </span>
              {activeChips.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs text-[var(--pc-accent)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                >
                  Clear all
                </button>
              )}
            </div>

            {/* Date range facet */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
                Date
              </div>
              <div className="space-y-1">
                {(
                  [
                    { id: "all", label: "Any time", count: undefined },
                    { id: "7d", label: "Last 7 days", count: dateCountMap["7d"] },
                    { id: "30d", label: "Last 30 days", count: dateCountMap["30d"] },
                    { id: "90d", label: "Last 90 days", count: dateCountMap["90d"] },
                    { id: "365d", label: "Last year", count: dateCountMap["365d"] },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDateRange(opt.id)}
                    className={`w-full flex items-center justify-between text-xs px-2 py-1 rounded-md cursor-pointer border-0 transition-colors ${
                      dateRange === opt.id
                        ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                        : "bg-transparent text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {typeof opt.count === "number" && (
                      <span className="text-[11px] tabular-nums opacity-75">{opt.count}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Attribute filters */}
            <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text)]">Attributes</div>
              {[
                {
                  label: "With notes",
                  checked: withNotes,
                  toggle: () => setWithNotes((v) => !v),
                  count: facets?.attributes?.with_notes,
                },
                {
                  label: "With media",
                  checked: withMedia,
                  toggle: () => setWithMedia((v) => !v),
                  count: facets?.attributes?.with_media,
                },
                {
                  label: "Sent by me",
                  checked: fromMe,
                  toggle: () => setFromMe((v) => !v),
                  count: facets?.attributes?.from_me,
                },
              ].map((attr) => (
                <label
                  key={attr.label}
                  className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text)] py-1 px-1 rounded hover:bg-[var(--pc-surface-subtle)] cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={attr.checked}
                      onChange={attr.toggle}
                      className="accent-[var(--pc-accent)]"
                    />
                    <span className="truncate">{attr.label}</span>
                  </span>
                  {typeof attr.count === "number" && (
                    <span className="text-[11px] text-[var(--pc-text-muted)] tabular-nums">{attr.count}</span>
                  )}
                </label>
              ))}
            </div>
          </aside>

          {/* Right Results Column */}
          <section className="space-y-3 min-w-0">
            {/* Result meta bar + active chips */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)] px-1">
              <div>
                {loading ? (
                  <span>Searching archive…</span>
                ) : data ? (
                  <span>
                    Found <strong className="text-[var(--pc-text)]">{data.total.toLocaleString()}</strong> result
                    {data.total === 1 ? "" : "s"} in <strong className="text-[var(--pc-text)]">{data.took_ms} ms</strong>
                  </span>
                ) : null}
              </div>
              {activeChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={chip.onClear}
                      className="pc-chip pc-chip--accent text-[11px] inline-flex items-center gap-1 cursor-pointer border-0"
                    >
                      {chip.label}
                      <X className="h-3 w-3" />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline cursor-pointer ml-1 bg-transparent border-0 p-0"
                  >
                    Clear all
                  </button>
                </div>
              )}
            </div>

            {/* Results list */}
            <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
              {items.map((hit) => {
                const href = hitHref(hit);
                return (
                  <article
                    key={`${hit.type}:${hit.id}`}
                    onClick={() => openHitPrimary(hit)}
                    className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                  >
                    <div className="shrink-0 pt-0.5">
                      <SearchHitAvatar hit={hit} />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="pc-chip pc-chip--neutral text-[10px] uppercase tracking-wider">
                          {typeLabel(hit.type)}
                        </span>
                        <a
                          href={href}
                          onClick={(e) => {
                            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              openHitPrimary(hit);
                            }
                          }}
                          className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline no-underline"
                        >
                          <HighlightedText text={hit.title} terms={highlightTerms} />
                        </a>
                        {hit.type === "chat" && hit.chat_type && (
                          <span className="pc-chip pc-chip--info text-[10px]">{chatTypeLabel(hit.chat_type)}</span>
                        )}
                        {hit.type === "message" && hit.topic_name && (
                          <span className="pc-chip pc-chip--neutral text-[10px]">
                            <Hash className="h-2.5 w-2.5" />
                            {hit.topic_name}
                          </span>
                        )}
                        {hit.type === "message" && hit.is_from_me && (
                          <span className="pc-chip pc-chip--accent text-[10px]">You</span>
                        )}
                        {hit.has_media && (
                          <span className="pc-chip pc-chip--info text-[10px]">
                            <Image className="h-2.5 w-2.5" />
                            {hit.media_type || "media"}
                          </span>
                        )}
                        {hit.has_note && (
                          <span className="pc-chip pc-chip--warn text-[10px]">
                            <StickyNote className="h-2.5 w-2.5" />
                            Note
                          </span>
                        )}
                        {hit.timestamp && (
                          <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] shrink-0">
                            {formatSearchTime(hit.timestamp)}
                          </span>
                        )}
                      </div>

                      {hit.subtitle && (
                        <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                          <HighlightedText text={hit.subtitle} terms={highlightTerms} />
                        </div>
                      )}

                      {hit.snippet && hit.snippet !== hit.subtitle && (
                        <p className="text-[13px] text-[var(--pc-text)]/90 leading-relaxed m-0 line-clamp-3">
                          <HighlightedText text={hit.snippet} terms={highlightTerms} />
                        </p>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-2 pt-1.5 text-[11px] text-[var(--pc-text-muted)]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {hit.type === "chat" && hit.message_count > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <MessagesSquare className="h-3 w-3" />
                            {hit.message_count.toLocaleString()} msg{hit.message_count === 1 ? "" : "s"}
                          </span>
                        )}
                        {hit.matched_fields && hit.matched_fields.length > 0 && (
                          <span className="opacity-75">matched: {hit.matched_fields.join(", ")}</span>
                        )}
                        <div className="ml-auto flex flex-wrap items-center gap-1.5">
                          {hit.type === "message" && hit.sender_contact_id && (
                            <button
                              type="button"
                              onClick={() => onOpenContact(hit.sender_contact_id!)}
                              className="pc-btn pc-btn--ghost pc-btn--sm text-[11px]"
                            >
                              <User className="h-3 w-3" />
                              Contact
                            </button>
                          )}
                          {hit.type === "message" && hit.chat_id && (
                            <button
                              type="button"
                              onClick={() => onOpenChat(hit.chat_id!, hit.topic_name || "", hit.id)}
                              className="pc-btn pc-btn--secondary pc-btn--sm text-[11px]"
                            >
                              Jump to Message
                            </button>
                          )}
                          {hit.type === "chat" && (
                            <button
                              type="button"
                              onClick={() => onOpenChat(hit.id)}
                              className="pc-btn pc-btn--secondary pc-btn--sm text-[11px]"
                            >
                              Open Chat
                            </button>
                          )}
                          {hit.type === "contact" && (
                            <button
                              type="button"
                              onClick={() => onOpenContact(hit.id)}
                              className="pc-btn pc-btn--secondary pc-btn--sm text-[11px]"
                            >
                              View Contact
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}

              {!loading && items.length === 0 && (
                <div className="p-10 text-center space-y-2">
                  <div className="text-sm font-medium text-[var(--pc-text)]">No matching results</div>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Try broadening your query, removing a facet filter, or searching across All types.
                  </p>
                  {activeChips.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="pc-btn pc-btn--secondary pc-btn--sm mt-2"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {data?.has_more && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void executeSearch(items.length, true)}
                  className="pc-btn pc-btn--secondary"
                >
                  {loadingMore
                    ? "Loading more…"
                    : `Load more (${Math.max(0, data.total - items.length).toLocaleString()} remaining)`}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
