import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { dataUriToBlobUrl } from "./kit";
import { api, type GlobalSearchResponse } from "./api";
import App from "./App";
import GlobalSearchView, { HighlightedText } from "./GlobalSearchView";
import Help from "./Help";
import { buildHash, parseRoute } from "./route";

const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const MOCK_GLOBAL_SEARCH: GlobalSearchResponse = {
  query: "faceted search",
  took_ms: 4,
  total: 2,
  has_more: false,
  highlight_terms: ["faceted", "search"],
  hits: [
    {
      type: "message",
      id: "msg_42",
      title: "PocketContext Builders",
      subtitle: "Ada Lovelace · # Releases",
      snippet: "Shipping faceted search with Drop v2 today!",
      timestamp: "2026-12-27T14:15:00Z",
      score: 120,
      matched_fields: ["body"],
      chat_id: "chat_1",
      chat_title: "PocketContext Builders",
      chat_type: "group",
      topic_name: "Releases",
      sender_name: "Ada Lovelace",
      has_media: true,
      media_type: "photo",
      is_from_me: false,
      has_note: false,
      message_count: 0,
    },
    {
      type: "contact",
      id: "contact_7",
      title: "Ada Lovelace",
      subtitle: "@ada_l",
      snippet: "Working on faceted search launch",
      timestamp: "2026-12-27T14:15:00Z",
      score: 80,
      matched_fields: ["notes"],
      has_media: false,
      is_from_me: false,
      has_note: true,
      message_count: 0,
    },
  ],
  facets: {
    types: [
      { value: "message", label: "Messages", count: 1 },
      { value: "chat", label: "Chats", count: 0 },
      { value: "contact", label: "Contacts", count: 1 },
    ],
    dates: [
      { value: "7d", label: "Last 7 days", count: 2 },
      { value: "30d", label: "Last 30 days", count: 2 },
      { value: "90d", label: "Last 90 days", count: 2 },
      { value: "365d", label: "Last year", count: 2 },
    ],
    attributes: {
      with_notes: 1,
      with_media: 1,
      from_me: 0,
    },
  },
};

describe("PocketContext Wire UI invariants", () => {
  beforeEach(() => {
    window.location.hash = "#/";
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "read").mockImplementation(async (op: string) => {
      if (op === "stats.overview") {
        return {
          counts: { chats: 2, messages: 10, contacts: 3, ingest_runs: 1 },
          recent_chats: [],
          recent_runs: [],
        } as never;
      }
      if (op === "search.global") {
        return MOCK_GLOBAL_SEARCH as never;
      }
      if (op === "chat.list" || op === "contact.list" || op === "message.list" || op === "token.list") {
        return { items: [] } as never;
      }
      return {} as never;
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("converts data:image/... URIs into CSP-safe blob: ObjectURLs and rejects unsafe schemes", () => {
    const blobUrl = dataUriToBlobUrl(SAMPLE_PNG_DATA_URI);
    expect(blobUrl).toMatch(/^blob:/);
    expect(dataUriToBlobUrl("javascript:alert(1)")).toBe("");
    expect(dataUriToBlobUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe("");
  });

  it("keeps ui/index.html free of inline <script> tags for Drop CSP compliance", () => {
    const indexHtml = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    const hasInlineScript = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(indexHtml);
    expect(hasInlineScript).toBe(false);
  });

  it("renders the Stock Apps collapsible left <aside> sidebar, Search nav item, Search ⌘K topbar button, and Help component cleanly", async () => {
    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelector("aside")).not.toBeNull();
    });

    // Verify Search is #2 in Primary navigation right after Overview.
    const navButtons = Array.from(container.querySelectorAll('nav[aria-label="Primary navigation"] button'));
    expect(navButtons.length).toBeGreaterThanOrEqual(2);
    expect(navButtons[0].textContent?.trim()).toBe("Overview");
    expect(navButtons[1].textContent?.trim()).toBe("Search");

    // Verify topbar Search ⌘K button is visible outside Search view and navigates to #/search.
    const topbarSearchBtn = screen.getByTitle(/Global Search \(⌘K/i);
    expect(topbarSearchBtn).toBeTruthy();
    expect(topbarSearchBtn.textContent).toContain("⌘K");

    const helpBtn = screen.getByRole("button", { name: /what is overview/i });
    fireEvent.click(helpBtn);
    expect(screen.getByText(/Learn more in Guide/i)).toBeTruthy();

    // Clicking Search ⌘K opens Search tab and hides the topbar Search ⌘K button.
    fireEvent.click(topbarSearchBtn);
    await waitFor(() => {
      expect(window.location.hash).toBe("#/search");
      expect(screen.queryByTitle(/Global Search \(⌘K/i)).toBeNull();
    });

    const { unmount } = render(<Help topic="chats" />);
    const chatsHelpBtn = screen.getByRole("button", { name: /how does the chats view work/i });
    fireEvent.click(chatsHelpBtn);
    expect(screen.getAllByText(/Learn more in Guide/i).length).toBeGreaterThanOrEqual(2);
    unmount();
  });

  it("renders GlobalSearchView with <mark> highlighted snippets, facets, and message deep-link jump", async () => {
    const onOpenChat = vi.fn();
    const onOpenContact = vi.fn();

    const { container } = render(
      <GlobalSearchView
        hash="#/search?q=faceted%20search"
        onOpenChat={onOpenChat}
        onOpenContact={onOpenContact}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Found/i)).toBeTruthy();
      expect(screen.getByText("Jump to Message")).toBeTruthy();
    });

    const marks = Array.from(container.querySelectorAll("mark")).map((m) => m.textContent?.toLowerCase());
    expect(marks).toContain("faceted");
    expect(marks).toContain("search");

    fireEvent.click(screen.getByText("Jump to Message"));
    expect(onOpenChat).toHaveBeenCalledWith("chat_1", "Releases", "msg_42");

    // Direct HighlightedText sanity check (no HTML injection).
    const { container: hContainer } = render(
      <HighlightedText text="Check <b>raw</b> faceted search" terms={["faceted"]} />,
    );
    expect(hContainer.querySelector("b")).toBeNull();
    expect(hContainer.querySelector("mark")?.textContent).toBe("faceted");
  });

  it("parses and builds #/search and #/chats/:id?msg=:msgId deep-link routes cleanly", () => {
    const parsedSearch = parseRoute("#/search?q=drop%20v2&type=message&sort=newest&date=7d&notes=1&media=1&mine=1");
    expect(parsedSearch.tab).toBe("search");
    expect(parsedSearch.q).toBe("drop v2");
    expect(parsedSearch.searchType).toBe("message");
    expect(parsedSearch.searchSort).toBe("newest");
    expect(parsedSearch.searchDate).toBe("7d");
    expect(parsedSearch.withNotes).toBe(true);
    expect(parsedSearch.withMedia).toBe(true);
    expect(parsedSearch.fromMe).toBe(true);

    const rebuiltSearch = buildHash(parsedSearch);
    expect(rebuiltSearch).toBe("#/search?q=drop+v2&type=message&sort=newest&date=7d&notes=1&media=1&mine=1");

    const parsedChatMsg = parseRoute("#/chats/chat_1/topic/Releases?msg=msg_42");
    expect(parsedChatMsg.tab).toBe("chats");
    expect(parsedChatMsg.chatId).toBe("chat_1");
    expect(parsedChatMsg.topic).toBe("Releases");
    expect(parsedChatMsg.msgId).toBe("msg_42");

    expect(buildHash({ tab: "chats", chatId: "chat_1", topic: "Releases", msgId: "msg_42" })).toBe(
      "#/chats/chat_1/topic/Releases?msg=msg_42",
    );
  });

  it("opens the Backup & Restore modal from the sidebar Backup button with Download and Restore controls", async () => {
    const downloadSpy = vi.spyOn(api, "downloadPortableBackup").mockResolvedValue(undefined);
    const restoreSpy = vi.spyOn(api, "restorePortableBackup").mockResolvedValue({
      ok: true,
      app: "wire",
      version: "0.4.2",
      format: "drop-backup/v1",
      total_rows: 12,
      tables: { chats: 2, messages: 10 },
    });

    render(<App />);

    const sidebarBackupBtn = await screen.findByRole("button", { name: /^backup$/i });
    fireEvent.click(sidebarBackupBtn);

    const dialog = await screen.findByRole("dialog", { name: /backup & restore/i });
    expect(dialog).toBeTruthy();

    const downloadBtn = screen.getByRole("button", { name: /download portable backup/i });
    expect(downloadBtn).toBeTruthy();
    fireEvent.click(downloadBtn);
    await waitFor(() => {
      expect(downloadSpy).toHaveBeenCalledTimes(1);
    });

    const restoreBtn = screen.getByRole("button", { name: /restore backup/i }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);

    const fileInput = screen.getByLabelText(/portable backup archive/i) as HTMLInputElement;
    const mockZip = new File([new Uint8Array([80, 75, 3, 4])], "wire-backup.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [mockZip] } });

    expect(restoreBtn.disabled).toBe(false);
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledWith(mockZip);
      expect(screen.getByText(/restored 12 records/i)).toBeTruthy();
    });
  });

  it("renders ExtensionSetupCard in Chrome & MCP tab and shows update indicator on Connect nav item", async () => {
    const extDownloadSpy = vi.spyOn(api, "downloadExtensionZip").mockResolvedValue(undefined);
    vi.spyOn(api, "read").mockImplementation(async (op: string) => {
      if (op === "workspace.info") {
        return {
          version: "0.7.0",
          extension: {
            app_version: "0.7.0",
            download_path: "/api/wire/extension.zip",
            embedded_available: true,
            embedded_sha256: "abc123",
            embedded_size_bytes: 12345,
            github_repo: "pocketcontext-labs/pocketcontext-wire",
            github_release_tag: "v0.7.0",
            github_zip_url:
              "https://github.com/pocketcontext-labs/pocketcontext-wire/releases/download/v0.7.0/pocketcontext-wire-extension-v0.7.0.zip",
            github_sha256_url:
              "https://github.com/pocketcontext-labs/pocketcontext-wire/releases/download/v0.7.0/pocketcontext-wire-extension-v0.7.0.zip.sha256",
            install_dir: "~/.pocketcontext/extensions/pocketcontext-wire",
            last_seen_version: "0.6.0",
            update_available: true,
          },
        } as never;
      }
      if (op === "stats.overview") {
        return { counts: { chats: 0, messages: 0, contacts: 0, ingest_runs: 0 }, recent_runs: [] } as never;
      }
      if (op === "token.list") {
        return { items: [] } as never;
      }
      return {} as never;
    });

    window.location.hash = "#/connect";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTitle(/chrome extension update available/i)).toBeTruthy();
      expect(screen.getByText(/extension update available \(v0\.6\.0 → v0\.7\.0\)/i)).toBeTruthy();
    });

    expect(screen.getByRole("button", { name: /copy agent prompt/i })).toBeTruthy();
    const downloadLink = screen.getByRole("link", { name: /download \.zip/i }) as HTMLAnchorElement;
    expect(downloadLink.href).toContain("pocketcontext-wire-extension-v0.7.0.zip");

    const serverFallbackBtn = screen.getByRole("button", { name: /or download from this server/i });
    fireEvent.click(serverFallbackBtn);
    await waitFor(() => {
      expect(extDownloadSpy).toHaveBeenCalledWith("pocketcontext-wire-extension-v0.7.0.zip");
    });
  });
});
