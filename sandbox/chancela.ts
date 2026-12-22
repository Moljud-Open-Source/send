import type { Ctx } from "./http.ts";
import { PUBLIC_ORIGIN, publicOrigin } from "./http.ts";

// The only file that talks to Chancela, the organization's user directory.
// This app keeps no accounts, passwords or sessions of its own: on every
// request it asks Chancela who the person (or the service account behind a token)
// is, whether they are an administrator or the root there, and the two props of
// this app, `readAll` and `writeAll`. Nothing else is read; the only thing written
// there is this app's own schema. The rule is the Moljud Auth Standard:
// https://github.com/Moljud-Open-Source/Moljud-Auth-Specs
//
// Two secrets configure it (see LEIAME.md, "Como configurar"):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel

/**
 * What a person may do here. Everyone with access sees every send (never a header's value).
 * - edit: register, change, pause, resume and delete sends.
 */
export type Can = { edit: boolean };

const EVERYTHING: Can = { edit: true };
const READING: Can = { edit: false };

/** `admin` is whether Chancela says the person is one of its administrators or its root; `can` is null when there is no access here. */
export type Identity = { email: string; admin: boolean; can: Can | null };

/**
 * Why Chancela could not answer:
 * - NOT_CONFIGURED: a secret is missing or not in the expected form;
 * - REFUSED: Chancela answered and said no (see `Refusal` for what it refused);
 * - UNAVAILABLE: it did not answer, or answered something unexpected.
 */
export type Trouble = "NOT_CONFIGURED" | "REFUSED" | "UNAVAILABLE";

/**
 * What exactly Chancela refused:
 * - CREDENTIAL: the credential is not of any app there (wrong, rotated, or the app was deleted);
 * - SITE: the credential is fine, but this app's address is not among the app's sites;
 * - NO_SITE: the credential is fine, but the app has no site at all.
 */
export type Refusal = "CREDENTIAL" | "SITE" | "NO_SITE";

export class ChancelaError extends Error {
  readonly trouble: Trouble;
  /** Set when `trouble` is REFUSED. */
  readonly refusal: Refusal | null;
  constructor(trouble: Trouble, detail = "", refusal: Refusal | null = null) {
    super(`Chancela: ${trouble}${detail ? ` (${detail})` : ""}`);
    this.trouble = trouble;
    this.refusal = refusal;
  }
}

/** The props of this app in Chancela. The app defines them itself (see `SCHEMA`); nothing else is read. */
export const PROPS = { read: "readAll", write: "writeAll" } as const;

/**
 * The schema this app sends to Chancela before its first question (`PUT /api/v1/schema`).
 * Chancela keeps it, and its administrators tick the values, per user, in its panel.
 * The document replaces the whole schema; sending the same one again changes nothing.
 */
export const SCHEMA = {
  type: "object",
  properties: {
    [PROPS.read]: { type: "boolean", default: false, description: "Vê todos os disparos, o histórico e os nomes das credenciais.", "x-chancela-selfVisible": true },
    [PROPS.write]: { type: "boolean", default: false, description: "Vê tudo e também cadastra, edita, pausa e exclui disparos e credenciais.", "x-chancela-selfVisible": true },
  },
} as const;

const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Whether Chancela's answer says the person administers it: an administrator or the root. Only the boolean `true` counts. */
export const administers = (answer: unknown): boolean => objectOf(answer).admin === true || objectOf(answer).root === true;

/**
 * What Chancela's answer about a person allows here, or null for no access:
 * - an administrator or the root of Chancela, and whoever has `writeAll`, may do everything;
 * - `readAll` sees everything and changes nothing.
 * There is no other level, and only the boolean `true` grants.
 */
export function canOf(answer: unknown): Can | null {
  const props = objectOf(objectOf(answer).props);
  const flag = (name: string) => Object.hasOwn(props, name) && props[name] === true;
  if (administers(answer) || flag(PROPS.write)) return EVERYTHING;
  return flag(PROPS.read) ? READING : null;
}

/** The address of Chancela (no trailing slash), or null while it is not configured. Never throws. */
export function chancelaUrl(ctx: Ctx): string | null {
  try {
    const url = new URL(ctx.secrets.get("CHANCELA_URL").trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.origin : null;
  } catch {
    return null;
  }
}

function credential(ctx: Ctx): string | null {
  try {
    const key = ctx.secrets.get("CHANCELA_API_KEY").trim();
    return /^chk_[A-Za-z0-9_-]{20,100}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** The names of the secrets that are missing or not in the expected form (never a value). */
export function configProblems(ctx: Ctx): string[] {
  return [
    ...(chancelaUrl(ctx) ? [] : ["CHANCELA_URL"]),
    ...(credential(ctx) ? [] : ["CHANCELA_API_KEY"]),
    ...(publicOrigin(ctx.secrets) === null ? [PUBLIC_ORIGIN] : []), // optional: a problem only when set to something that is not a site
  ];
}

type Answer = { status: number; data: Record<string, unknown> };

async function call(ctx: Ctx, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Answer> {
  const base = chancelaUrl(ctx);
  const key = credential(ctx);
  if (!base || !key || configProblems(ctx).length > 0) throw new ChancelaError("NOT_CONFIGURED");
  let response: Response;
  try {
    response = await ctx.http.fetch(`${base}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ChancelaError("UNAVAILABLE", "no answer");
  }
  if (response.status === 401) throw new ChancelaError("REFUSED", "credential not accepted", "CREDENTIAL");
  const data: unknown = await response.json().catch(() => null);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ChancelaError("UNAVAILABLE", `status ${response.status}`);
  return { status: response.status, data: data as Record<string, unknown> };
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function identity(data: Record<string, unknown>): Identity {
  const email = text(data.email);
  if (!email) throw new ChancelaError("UNAVAILABLE", "answer without e-mail");
  return { email: email.toLowerCase(), admin: administers(data), can: canOf(data) };
}

// The schema is sent once per instance of the server, before the first question about
// a person. A failure is forgotten, so the next request tries again, and never stops
// the sign-in: without the schema, Chancela still says who the person is and whether
// they are an administrator or the root.
let schemaSent: Promise<void> | null = null;
function ensureSchema(ctx: Ctx): Promise<void> {
  schemaSent ??= call(ctx, "PUT", "/schema", SCHEMA).then(({ status }) => {
    if (status !== 200) throw new ChancelaError("UNAVAILABLE", `schema refused with status ${status}`);
  }).catch((error) => {
    schemaSent = null;
    throw error;
  });
  return schemaSent.catch(() => undefined);
}

/**
 * What Chancela says about a browser: who is signed in, or where to send them.
 * - `who` is the person, or null when the token opens nothing;
 * - `next` is the address to send the browser to (Chancela's sign-in, or back
 *   here after a code was traded), or null when there is nothing to do;
 * - `setCookie` comes when a one-time code was traded for this app's own token.
 */
export type Session = { who: Identity | null; next: string | null; setCookie: string | null };

/** `token` is this app's own cookie or the one-time code that just arrived; `returnUrl` is where the person is. */
export async function resolveSession(ctx: Ctx, token: string | null, returnUrl?: string): Promise<Session> {
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/sessions/resolve", { token, ...(returnUrl ? { return_url: returnUrl } : {}) });
  // 422: this address is not among the app's sites in Chancela. A setup problem, like a wrong credential.
  if (status === 422) throw new ChancelaError("REFUSED", "site not registered", "SITE");
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return { who: data.valid === true ? identity(data) : null, next: text(data.next), setCookie: text(data.set_cookie) };
}

/** Who holds a personal API token (`cht_…`) made in Chancela for this app, or null. */
export async function resolveApiToken(ctx: Ctx, token: string): Promise<Identity | null> {
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/tokens/resolve", { token });
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return data.valid === true ? identity(data) : null;
}
