import PocketBase, { BaseAuthStore, LocalAuthStore, type RecordAuthResponse } from "pocketbase";
import { retryReadFetch, type ExtensionSetupInfo } from "./kit";

export const sessionKey = "pocketcontext.wire.reader.auth";
export const ACCOUNT_EMAIL = "account@local.invalid";

function makeAuthStore(): BaseAuthStore {
  try {
    const k = `${sessionKey}.probe`;
    window.localStorage.setItem(k, "1");
    window.localStorage.removeItem(k);
    return new LocalAuthStore(sessionKey);
  } catch {
    return new BaseAuthStore();
  }
}

const authStore = makeAuthStore();
if (authStore.record?.collectionName !== "users" || !authStore.isValid) {
  authStore.clear();
}

export const pb = new PocketBase(
  typeof window === "undefined" ? "http://localhost" : window.location.origin,
  authStore,
);
pb.autoCancellation(false);

export type AuthMode = "password" | "email";

export interface AuthModeInfo {
  mode: AuthMode;
  identitySignIn: boolean;
  codeOnly: boolean;
}

export interface ChatRecord {
  id: string;
  natural_key: string;
  chat_key: string;
  chat_type: string;
  title: string;
  username: string;
  member_count: number;
  description: string;
  avatar_data?: string;
  list_order?: number;
  is_pinned?: boolean;
  folder: string;
  last_message_at: string;
  last_message_preview: string;
  last_message_status?: string;
  message_count: number;
  topic_count?: number;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface ContactRecord {
  id: string;
  natural_key: string;
  telegram_id: string;
  username: string;
  full_name: string;
  phone: string;
  bio: string;
  avatar_data?: string;
  is_bot: boolean;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface ChatTopicSummary {
  id?: string;
  topic_id?: string;
  name: string;
  list_order?: number;
  is_pinned?: boolean;
  last_message_at?: string;
  last_message_preview?: string;
  message_count: number;
}

export interface ChatMemberDetail {
  contact_id: string;
  telegram_id?: string;
  username?: string;
  full_name: string;
  phone?: string;
  bio?: string;
  avatar_data?: string;
  is_bot?: boolean;
  notes?: string;
  role?: string;
  status_text?: string;
  message_count: number;
  last_message_at?: string;
  first_seen_at?: string;
  last_seen_at?: string;
}

export interface MessageRecord {
  id: string;
  chat_id: string;
  chat_title?: string;
  chat_type?: string;
  message_uid: string;
  topic_name?: string;
  sender_contact_id: string;
  sender_name: string;
  sender_username: string;
  body: string;
  reply_sender?: string;
  reply_preview: string;
  forwarded_from: string;
  media_type: string;
  media_thumb_data?: string;
  link_preview_site?: string;
  link_preview_title?: string;
  link_preview_desc?: string;
  link_preview_url?: string;
  reactions?: string;
  delivery_status?: string;
  sent_at: string;
  is_from_me: boolean;
  source: string;
}

export interface IngestRunRecord {
  id: string;
  source: string;
  surface: string;
  items_received: number;
  items_upserted: number;
  items_skipped: number;
  page_url: string;
  created: string;
}

export interface IngestTokenMeta {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string;
  revoked_at: string;
  created: string;
}

export interface SyncRequestRecord {
  id: string;
  kind: string;
  chat_id?: string;
  chat_key?: string;
  topic_name?: string;
  topic_id?: string;
  contact_id?: string;
  telegram_url: string;
  status: "pending" | "claimed" | "done" | "failed";
  result_summary?: string;
  requested_at: string;
  claimed_at?: string;
  completed_at?: string;
}

export interface SearchResultItem {
  id: string;
  excerpt?: string;
  snippet?: string;
  score?: number;
}

export interface SearchResponse {
  query?: string;
  generation: string;
  hits?: SearchResultItem[];
  results?: SearchResultItem[];
  hasMore: boolean;
}

export interface GlobalSearchHit {
  type: "message" | "chat" | "contact";
  id: string;
  title: string;
  subtitle?: string;
  snippet: string;
  timestamp: string;
  score: number;
  matched_fields: string[];
  chat_id?: string;
  chat_title?: string;
  chat_type?: string;
  topic_name?: string;
  sender_name?: string;
  sender_contact_id?: string;
  avatar_data?: string;
  media_type?: string;
  has_media: boolean;
  is_from_me: boolean;
  has_note: boolean;
  message_count: number;
}

export interface GlobalSearchFacetBucket {
  value: string;
  label: string;
  count: number;
}

export interface GlobalSearchFacets {
  types: GlobalSearchFacetBucket[];
  dates: GlobalSearchFacetBucket[];
  attributes: {
    with_notes: number;
    with_media: number;
    from_me: number;
  };
}

export interface GlobalSearchResponse {
  query: string;
  took_ms: number;
  total: number;
  has_more: boolean;
  highlight_terms: string[];
  hits: GlobalSearchHit[];
  facets: GlobalSearchFacets;
}

export interface WorkspaceInfo {
  app?: string;
  display_name?: string;
  version?: string;
  commit?: string;
  drop_domain?: string;
  drop_app_manage_url?: string;
  drop_app_support_url?: string;
  mcp_redirect_exceptions?: string[];
  telegram_variant?: string;
  counts?: Record<string, number>;
  extension?: ExtensionSetupInfo;
}

export interface PortableRestoreResult {
  ok: boolean;
  app: string;
  version?: string;
  format: string;
  created_at?: string;
  total_rows: number;
  tables: Record<string, number>;
}

export function errorMessage(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { response?: { message?: string }; message?: string };
    if (e.response?.message) return e.response.message;
    if (e.message) return e.message;
  }
  return "Request failed";
}

function saveAuth(auth: RecordAuthResponse) {
  pb.authStore.save(auth.token, auth.record);
}

export const api = {
  isSignedIn(): boolean {
    return pb.authStore.isValid && pb.authStore.record?.collectionName === "users";
  },
  signOut(): void {
    pb.authStore.clear();
  },
  onAuthChange(cb: () => void): () => void {
    return pb.authStore.onChange(() => cb());
  },
  async loginMode(): Promise<AuthModeInfo> {
    const res = await pb.send<{ mode?: string; identitySignIn?: boolean; codeOnly?: boolean }>(
      "/api/bundle/auth-mode",
      { method: "GET", fetch: retryReadFetch },
    );
    return {
      mode: res.mode === "email" ? "email" : "password",
      identitySignIn: Boolean(res.identitySignIn),
      codeOnly: Boolean(res.codeOnly),
    };
  },
  async loginPassword(password: string): Promise<void> {
    const res = await pb.collection("users").authWithPassword(ACCOUNT_EMAIL, password);
    saveAuth(res);
  },
  async loginCode(code: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/bundle/redeem", {
      method: "POST",
      body: { code: code.trim() },
    });
    saveAuth(res);
  },
  async requestEmailLogin(email: string): Promise<string> {
    const res = await pb.send<{ otpId: string }>("/api/collections/users/request-otp", {
      method: "POST",
      body: { email: email.trim() },
    });
    return res.otpId;
  },
  async loginEmailCode(otpId: string, code: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/collections/users/auth-with-otp-code", {
      method: "POST",
      body: { otpId, code: code.trim() },
    });
    saveAuth(res);
  },
  async loginEmailLink(otpId: string, password: string): Promise<void> {
    const res = await pb.collection("users").authWithOTP(otpId, password);
    saveAuth(res);
  },
  async loginWithDrop(code: string, state: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/drop/sign-in", {
      method: "POST",
      body: { code, state },
    });
    saveAuth(res);
  },
  async read<T = unknown>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return pb.send<T>("/api/wire/read", {
      method: "POST",
      headers: { "X-PC-Idempotent-Read": "1" },
      body: { op, input },
      fetch: retryReadFetch,
    });
  },
  async write<T = unknown>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return pb.send<T>("/api/wire/write", {
      method: "POST",
      body: { op, input },
    });
  },
  async importJSON(filename: string, jsonText: string): Promise<{
    items_received: number;
    items_upserted: number;
    items_skipped: number;
    counts: Record<string, number>;
  }> {
    return pb.send("/api/wire/import-json", {
      method: "POST",
      body: { filename, json_text: jsonText },
    });
  },
  async search(index: string, query: string, limit = 25): Promise<SearchResponse> {
    return pb.send<SearchResponse>("/api/context/search", {
      method: "POST",
      headers: { "X-PC-Idempotent-Read": "1" },
      body: { index, query, limit },
      fetch: retryReadFetch,
    });
  },
  async downloadPortableBackup(): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers.Authorization = pb.authStore.token;
    }
    const res = await fetch("/api/wire/portable-backup", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!res.ok) {
      let msg = `Backup download failed (HTTP ${res.status})`;
      try {
        const data = (await res.json()) as { message?: string };
        if (data?.message) msg = data.message;
      } catch {
        // keep HTTP status fallback
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const filename = match?.[1] || "pocketcontext-wire-backup.zip";
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
  async downloadExtensionZip(filename?: string): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers.Authorization = pb.authStore.token;
    }
    const res = await fetch("/api/wire/extension.zip", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!res.ok) {
      let msg = `Extension download failed (HTTP ${res.status})`;
      try {
        const data = (await res.json()) as { message?: string };
        if (data?.message) msg = data.message;
      } catch {
        // keep HTTP status fallback
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const resolvedName = match?.[1] || filename || "pocketcontext-wire-extension.zip";
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = resolvedName;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
  async restorePortableBackup(file: File): Promise<PortableRestoreResult> {
    const form = new FormData();
    form.append("file", file, file.name);
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers.Authorization = pb.authStore.token;
    }
    const res = await fetch("/api/wire/portable-restore", {
      method: "POST",
      headers,
      body: form,
      credentials: "same-origin",
    });
    let data: (PortableRestoreResult & { message?: string }) | null = null;
    try {
      data = (await res.json()) as PortableRestoreResult & { message?: string };
    } catch {
      // non-JSON response
    }
    if (!res.ok || !data?.ok) {
      throw new Error(data?.message || `Restore failed (HTTP ${res.status})`);
    }
    return data;
  },
};
