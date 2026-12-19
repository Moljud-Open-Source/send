import type { Alarm } from "../deps/alarms.ts";
import type { Database, Databases } from "../deps/databases.ts";
import type { Http } from "../deps/http.ts";
import type { Secrets } from "../deps/secrets.ts";

/**
 * What every part of the app works with.
 * - index: the one shared database, with the list of sends (never their headers or body);
 * - databases: opens the database of one send (see store.ts);
 * - alarm: the wake-up of each send, by its id;
 * - credentials: the named secrets sends refer to as `{{NAME}}` (see credentials.ts).
 */
export type Ctx = { index: Database; credentials: Database; databases: Databases; secrets: Secrets; http: Http; alarm: Alarm };
export type Fields = Record<string, string>;

export const APP_NAME = "Moljud Edge Send";

/** The largest request the API reads: a 64 KB body, escaped inside JSON, and room for the rest. */
const MAX_REQUEST = 400_000;

const STRICT_CSP = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
// The panel also loads the brand fonts. The notice pages do not.
const FONTS_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export function empty(): Response {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/** The error format used by every API route. */
export function fail(status: number, code: string, message: string, fields?: Fields): Response {
  return json({ error: fields ? { code, message, fields } : { code, message } }, status);
}

export function page(html: string, fonts = false, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Strict-Transport-Security": "max-age=31536000",
      "Content-Security-Policy": fonts ? FONTS_CSP : STRICT_CSP,
    },
  });
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const line of cookies) headers.append("Set-Cookie", line);
  return new Response(null, { status: 302, headers });
}

/** Text that did not come from this code, made safe to put inside a page. */
export function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Both values come from the requester: treat them as untrusted text. */
export function client(request: Request): { ip: string; userAgent: string } {
  return {
    ip: (request.headers.get("CF-Connecting-IP") ?? "").slice(0, 64),
    userAgent: (request.headers.get("User-Agent") ?? "").slice(0, 512),
  };
}

/**
 * Optional setting: the address people open this app at, such as `https://send.suaempresa.com`.
 * It is for an installation reached through a domain that only forwards to it: the server
 * then sees its own address (say, `workers.dev`), not the one in the browser.
 */
export const PUBLIC_ORIGIN = "PUBLIC_ORIGIN";

/** The public address when it is set and valid; undefined when it is not set; null when it is set to something else than a site. */
export function publicOrigin(secrets: Secrets): string | null | undefined {
  let text: string;
  try {
    text = secrets.get(PUBLIC_ORIGIN).trim();
  } catch {
    return undefined;
  }
  if (text === "") return undefined;
  try {
    const url = new URL(text);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const allowed = url.protocol === "https:" || (url.protocol === "http:" && local);
    // Only the site: no path, query, user or anything after it.
    return allowed && (text === url.origin || text === `${url.origin}/`) ? url.origin : null;
  } catch {
    return null;
  }
}

/** This app's own address for a request: the public one when it is set, otherwise the one the request arrived at. */
export function ownOrigin(request: Request, secrets: Secrets): string {
  return publicOrigin(secrets) ?? new URL(request.url).origin;
}

/** False for a browser request sent by another site. Requests without `Origin` are not from a page. */
export function sameOrigin(request: Request, secrets: Secrets): boolean {
  const origin = request.headers.get("Origin");
  return origin === null || origin === ownOrigin(request, secrets);
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => "");
  if (text.length > MAX_REQUEST) return null;
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

/** Milliseconds to the unit of the API: Unix time in seconds. */
export function seconds(ms: number | null): number | null {
  return ms === null ? null : Math.floor(ms / 1000);
}
