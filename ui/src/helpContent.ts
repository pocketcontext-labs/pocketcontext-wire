export type HelpTopic =
  | "overview"
  | "search"
  | "ingest_runs"
  | "chats"
  | "forum_topics"
  | "members"
  | "contacts"
  | "messages"
  | "private_notes"
  | "open_in_telegram"
  | "autopilot"
  | "import"
  | "connect"
  | "mcp"
  | "ingest_tokens";

export interface HelpEntry {
  name: string;
  question: string;
  what: string;
  action: string;
  section: "workspace" | "sync" | "setup";
}

export const helpContent: Record<HelpTopic, HelpEntry> = {
  overview: {
    name: "Overview",
    question: "What is Overview?",
    what: "Your personal Telegram archive home screen. It shows how many messages, chats, and contacts you have saved, plus instant search and recent sync activity.",
    action:
      "Click any summary card to jump straight to that section, search your entire archive below, or click Open in Telegram in the top right whenever you want to refresh directly from Telegram Web.",
    section: "workspace",
  },
  search: {
    name: "Global Search",
    question: "How does Global Search work?",
    what: "Ranks matches across every captured Telegram message, chat, group topic, contact, and private note in one faceted workspace — press ⌘K (or Ctrl+K) from any page to jump straight here.",
    action:
      'Use quotes for "exact phrases", -word to exclude terms, or operators like from:, chat:, type:message, has:note, has:media, and is:mine. Click any facet pill or timeframe on the left to narrow results, or click a message hit to jump directly to and highlight it in its chat.',
    section: "workspace",
  },
  ingest_runs: {
    name: "Recent Capture Batches",
    question: "What are Capture Batches?",
    what: "A live activity log showing each time the Chrome extension or a Telegram export file saved new chats, contacts, or messages into Wire.",
    action:
      "If you expect new messages that are not listed yet, click Open in Telegram in the top right or open the Wire extension icon in Chrome to check its connection.",
    section: "workspace",
  },
  chats: {
    name: "Chats",
    question: "How does the Chats view work?",
    what: "A searchable mirror of your Telegram Web conversations in the same order as Telegram, including pinned chats, photos, link previews, quotes, reactions, and read checkmarks.",
    action:
      "Click any conversation on the left to read it starting from the latest message, scroll up to load older history, filter by Direct, Groups, or Channels, or click Add note to save private context.",
    section: "workspace",
  },
  forum_topics: {
    name: "Group Topics",
    question: "How do Telegram Forum Topics work here?",
    what: "Telegram groups organized into topics (such as General Chat, Announcements, or Help Desk) open a topic sub-list on the left just like Telegram.",
    action:
      "Click any topic to read only that thread, click All to view messages across every topic, or use the back arrow (or browser Back) to return to the full chat list.",
    section: "workspace",
  },
  members: {
    name: "Group Members Directory",
    question: "What is the Group Members Directory?",
    what: "Shows everyone captured in a group with their profile photo, @username, role (such as Admin), bio, online status, and how many messages they sent.",
    action:
      "Search by name, handle, or role, click any member card to view their profile and notes, or click Open in Telegram to pull the full member list from Telegram's Group Info panel.",
    section: "workspace",
  },
  contacts: {
    name: "Contacts",
    question: "How are Contacts built and used?",
    what: "Your private address book of every person seen across your Telegram direct chats and groups, automatically merged so there are no duplicates.",
    action:
      "Search by name, @username, phone number, bio, or note. Click any contact card to see their details, recent messages, add a private note, or open them directly in Telegram.",
    section: "workspace",
  },
  messages: {
    name: "Messages",
    question: "What is the Messages view?",
    what: "A single chronological timeline of every captured message across all of your Telegram chats and group topics.",
    action:
      "Type a keyword or sender name to filter the stream, or click the green chat badge on any message to jump straight into that conversation.",
    section: "workspace",
  },
  private_notes: {
    name: "Private Notes",
    question: "Who can see my Private Notes?",
    what: "Private notes let you jot down personal reminders, context, or follow-ups on any chat or contact. They are stored only inside your private Wire workspace and are never sent to Telegram.",
    action:
      "Click Add note (or Edit note) to write or update a note. Everything you write becomes searchable in Wire and available to your connected AI assistant.",
    section: "workspace",
  },
  open_in_telegram: {
    name: "Open in Telegram & Instant Sync",
    question: "What happens when I click Open in Telegram?",
    what: "Opens the exact chat, topic, group, or contact you are viewing right now in Telegram Web, and immediately notifies your Wire Chrome extension to refresh this page.",
    action:
      "Whenever you are not sure if a chat or member list is completely up to date, click Open in Telegram: your extension wakes up automatically, captures the latest content, and refreshes Wire for you.",
    section: "sync",
  },
  autopilot: {
    name: "Autopilot Sync",
    question: "How does Autopilot work in the Chrome extension?",
    what: "An optional, read-only helper inside the Wire Chrome extension that walks through your Telegram chats from newest to oldest so you do not have to click through every chat by hand.",
    action:
      "Open the Wire extension popup on Telegram Web and click Start. Leave Skip unchanged checked so already-synced chats are skipped automatically, and click Stop whenever enough history is saved.",
    section: "sync",
  },
  import: {
    name: "JSON Backfill",
    question: "How do I import older Telegram history?",
    what: "Lets you upload an official result.json export file from Telegram Desktop to bring years of past chats and messages into Wire in one step.",
    action:
      "In Telegram Desktop open Settings → Advanced → Export Telegram data, choose Machine-readable JSON, and upload the result.json file here. Re-uploading is safe — duplicates are merged automatically.",
    section: "sync",
  },
  connect: {
    name: "Chrome & MCP",
    question: "How do I connect Chrome and AI assistants?",
    what: "Your setup hub for linking the Wire Chrome extension (so Telegram Web stays in sync automatically) and connecting AI assistants over Remote MCP.",
    action:
      "Follow the two cards below: copy your Server URL and generate an ingest token for Chrome, or copy your MCP URL into your favorite AI assistant.",
    section: "setup",
  },
  mcp: {
    name: "Remote MCP for AI Assistants",
    question: "How do AI assistants use Wire?",
    what: "Connects AI tools like Antigravity, Claude, or Codex to your private Telegram archive so you can ask questions about past conversations, search contacts, or summarize group discussions.",
    action:
      "Copy the MCP URL, add it as a Remote MCP server in your AI client, and sign in with your Wire account when prompted.",
    section: "setup",
  },
  ingest_tokens: {
    name: "Write-Only Chrome Ingest Tokens",
    question: "What is a Chrome Ingest Token and is it safe?",
    what: "A personal key that lets the Wire Chrome extension send captured Telegram pages to your server. It is write-only — it can never read your messages, search your archive, or export your data.",
    action:
      "Create one token per browser (for example 'MacBook Chrome'), paste it into the extension Settings, and click Revoke here anytime you stop using that browser.",
    section: "setup",
  },
};

export function guideHash(topic?: HelpTopic): string {
  return topic ? `#/guide?topic=${encodeURIComponent(topic)}` : "#/guide";
}

export function guideTopicFromHash(hash: string): HelpTopic | null {
  const qIdx = hash.indexOf("?");
  if (qIdx === -1) return null;
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const raw = params.get("topic") || "";
  return raw in helpContent ? (raw as HelpTopic) : null;
}
