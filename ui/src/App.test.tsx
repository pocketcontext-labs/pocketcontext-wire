import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { dataUriToBlobUrl } from "./kit";
import { api } from "./api";
import App from "./App";
import Help from "./Help";

const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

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

  it("renders the Stock Apps collapsible left <aside> sidebar and Help component cleanly", async () => {
    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelector("aside")).not.toBeNull();
    });

    const helpBtn = screen.getByRole("button", { name: /what is overview/i });
    fireEvent.click(helpBtn);
    expect(screen.getByText(/Learn more in Guide/i)).toBeTruthy();

    const { unmount } = render(<Help topic="chats" />);
    const chatsHelpBtn = screen.getByRole("button", { name: /how does the chats view work/i });
    fireEvent.click(chatsHelpBtn);
    expect(screen.getAllByText(/Learn more in Guide/i).length).toBeGreaterThanOrEqual(2);
    unmount();
  });
});
