import overviewPaths from "./overview-paths.json";
import { API_BASE_URL, API_KEY } from "./config";

/** Thrown for any non-2xx response. `message` is safe to show in a toast. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/* -------------------------------------------------------------------------
 * Session token from the login screen. Kept in localStorage so a refresh does
 * not sign the clinic out; every access is wrapped because storage can be
 * blocked (private windows, strict browser settings).
 * ---------------------------------------------------------------------- */

const TOKEN_KEY = "clinicvaani.token";
let memoryToken = "";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return memoryToken;
  }
}

export function setToken(token: string) {
  memoryToken = token;
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: the session lasts until the tab closes */
  }
}

/** Fired when the API says the session is no longer valid. */
export const AUTH_EXPIRED_EVENT = "clinicvaani:auth-expired";

function authHeaders(): Record<string, string> {
  const token = getToken() || API_KEY;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const session = getToken();
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      "Could not reach the server. Check that the API is running and CORS is enabled.",
      0
    );
  }

  if (!res.ok) {
    let message = `Request failed with status ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      message = body.error ?? body.message ?? message;
    } catch {
      /* keep the default message */
    }
    if (res.status === 401 && getToken() === session && !path.startsWith("/api/auth/")) {
      setToken("");
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
    throw new ApiError(message, res.status);
  }
  return res;
}

/**
 * The single fetch wrapper used by src/lib/api.ts.
 * Backends should return JSON and use `{ "error": "..." }` for failures.
 */
type OverviewResult = {status: number; data: unknown};
type PendingRead = {path: string; resolve: (value: unknown) => void; reject: (error: unknown) => void};
const queues = new Map<string, PendingRead[]>();

function overviewRead(path: string, token: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const entry = {path, resolve, reject};
    const queued = queues.get(token);
    if (queued) { queued.push(entry); return; }
    const entries = [entry];
    queues.set(token, entries);
    queueMicrotask(async () => {
      queues.delete(token);
      try {
        if (getToken() !== token) throw new Error("Session changed.");
        const paths = [...new Set(entries.map(item => item.path))];
        if (paths.length === 1) {
          const data = await (await request(path)).json();
          entries.forEach(item => item.resolve(data));
          return;
        }
        const response = await request("/api/workspace/overview", {
          method: "POST", body: JSON.stringify({paths}),
        });
        const results: Record<string, OverviewResult> = await response.json();
        for (const item of entries) {
          const result = results[item.path];
          if (result?.status === 200) item.resolve(result.data);
          else item.reject(new ApiError("Could not load clinic data.", result?.status ?? 503));
        }
      } catch (error) {
        // Older API instances may still serve traffic during a rolling deployment.
        if (error instanceof ApiError && error.status === 404 && getToken() === token) {
          await Promise.all(entries.map(async item => {
            try { item.resolve(await (await request(item.path)).json()); }
            catch (cause) { item.reject(cause); }
          }));
        } else entries.forEach(item => item.reject(error));
      }
    });
  });
}

export async function http<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  if (!Object.keys(init).length && token.startsWith("ws1.") && overviewPaths.includes(path))
    return await overviewRead(path, token) as T;
  const res = await request(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Binary download (call recordings) with the same auth and errors. */
export async function httpBlob(path: string): Promise<Blob> {
  const res = await request(path, { headers: { "Content-Type": "" } });
  return res.blob();
}

/** Builds a query string, skipping empty values and the "all" sentinel. */
export function qs(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value === undefined || value === null || value === "" || value === "all") continue;
    search.set(key, String(value));
  }
  const out = search.toString();
  return out ? `?${out}` : "";
}
