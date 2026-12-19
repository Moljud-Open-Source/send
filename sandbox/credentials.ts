import type { Databases, Database } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { guarded } from "./auth.ts";
import type { Ctx } from "./http.ts";
import { empty, fail, json, readBody, seconds } from "./http.ts";

// Credentials: named secrets (a destination's token, an API key) kept here once
// and used by any send as `{{NAME}}` in a header value or in the body. The name
// is swapped for the value at the moment of each delivery, so replacing a token
// here reaches every send that uses it, and the send itself never holds it.
//
// A value goes in and never comes out: no route returns it, to anyone.

/** A credential's name: capital letters, digits and "_", starting with a letter. */
export const CREDENTIAL = /^[A-Z][A-Z0-9_]{0,63}$/;
const PLACEHOLDER = /\{\{([A-Z][A-Z0-9_]{0,63})\}\}/g;
const MAX_VALUE = 8 * 1024;

export function openCredentials(databases: Databases): Database {
  return databases.open("credentials", [
    "CREATE TABLE credentials (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  ]);
}

/** The credential names the texts refer to, each once. */
export function placeholders(texts: (string | null)[]): string[] {
  const names = new Set<string>();
  for (const text of texts) for (const match of (text ?? "").matchAll(PLACEHOLDER)) names.add(match[1]!);
  return [...names];
}

/** Which of `names` are not registered. */
export async function missing(ctx: Ctx, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const rows = await ctx.credentials.query<{ name: string }>(`SELECT name FROM credentials WHERE name IN (${names.map(() => "?").join(", ")})`, ...names);
  const known = new Set(rows.map((row) => row.name));
  return names.filter((name) => !known.has(name));
}

/**
 * The headers and the body with every `{{NAME}}` swapped for its value, or the
 * names that have no credential. Text that is not a credential's name, such as
 * `{{nome}}` or `{{ X }}`, is left as it is.
 */
export async function fillIn(ctx: Ctx, headers: Record<string, string>, body: string | null): Promise<{ headers: Record<string, string>; body: string | null } | { missing: string[] }> {
  const names = placeholders([...Object.values(headers), body]);
  if (names.length === 0) return { headers, body };
  const rows = await ctx.credentials.query<{ name: string; value: string }>(`SELECT name, value FROM credentials WHERE name IN (${names.map(() => "?").join(", ")})`, ...names);
  const values = new Map(rows.map((row) => [row.name, row.value]));
  const absent = names.filter((name) => !values.has(name));
  if (absent.length > 0) return { missing: absent };
  const swap = (text: string) => text.replace(PLACEHOLDER, (_all, name: string) => values.get(name)!);
  return { headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, swap(value)])), body: body === null ? null : swap(body) };
}

export function credentialRoutes(server: Server, ctx: Ctx): void {
  server.route("GET", "/credentials", guarded(ctx, "read", async () => {
    const rows = await ctx.credentials.query<{ name: string; updated_by: string; updated_at: number }>("SELECT name, updated_by, updated_at FROM credentials ORDER BY name");
    return json({ credentials: rows.map((row) => ({ ...row, updated_at: seconds(row.updated_at) })) });
  }));

  // Creates the credential or replaces its value.
  server.route("PUT", "/credentials/:name", guarded(ctx, "edit", async (request, user, { name }) => {
    if (!CREDENTIAL.test(name)) {
      return fail(400, "invalid_request", "Nome inválido.", { name: "Use letras maiúsculas, números e _, começando por letra, até 64 caracteres. Exemplo: TOKEN_DO_APP." });
    }
    const body = await readBody(request);
    const value = body?.value;
    if (typeof value !== "string" || value === "") return fail(400, "invalid_request", "Informe o valor.", { value: "Informe o valor da credencial." });
    if (/[\r\n\0]/.test(value)) return fail(400, "invalid_request", "Valor inválido.", { value: "O valor deve ter uma linha só." });
    if (new TextEncoder().encode(value).length > MAX_VALUE) return fail(400, "invalid_request", "Valor grande demais.", { value: "O valor passa de 8 KB." });
    const now = Date.now();
    await ctx.credentials.query(
      "INSERT INTO credentials (name, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      name, value, user.email, now,
    );
    return json({ name, updated_by: user.email, updated_at: seconds(now) });
  }));

  // Sends that use it are not looked for: their next delivery fails, saying which credential is missing.
  server.route("DELETE", "/credentials/:name", guarded(ctx, "edit", async (_request, _user, { name }) => {
    const rows = CREDENTIAL.test(name) ? await ctx.credentials.query("DELETE FROM credentials WHERE name = ? RETURNING name", name) : [];
    return rows.length > 0 ? empty() : fail(404, "not_found", "Credencial não encontrada.");
  }));
}
