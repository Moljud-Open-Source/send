import type { Server } from "../deps/server.ts";
import type { SqlParam } from "../deps/databases.ts";
import { guarded, type User } from "./auth.ts";
import { missing, placeholders } from "./credentials.ts";
import type { Ctx } from "./http.ts";
import { empty, fail, json, readBody, seconds } from "./http.ts";
import { arm, LATE_START_MS, schedule } from "./runner.ts";
import { erase, FINAL, insertIndex, loadState, RETENTION_MS, save, sendDb, STATUSES, view, type State, type Status } from "./store.ts";
import { checkSpec, ID, MASK, TARGET_FIELDS, targets, type Spec, type Target } from "./validate.ts";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Header values are never shown, so in an edit the mask sent back means "the value
 * you have". Returns the headers with the stored values in place of the mask, or
 * the name of a header that has the mask and no stored value.
 */
function unmask(headers: Record<string, unknown>, storedHeaders: Record<string, string>): { headers: Record<string, unknown> } | { unknown: string } {
  const stored = new Map(Object.entries(storedHeaders).map(([name, value]) => [name.toLowerCase(), value]));
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === MASK && !stored.has(name.toLowerCase())) return { unknown: name };
    kept[name] = value === MASK ? stored.get(name.toLowerCase()) : value;
  }
  return { headers: kept };
}

/**
 * The same for the list of requests of a send. A mask in a request stands for the value stored
 * for a request to the same address (the one in the same place, if it is one of them): a value
 * never goes on to another address because the list moved. `field` is where the header is.
 */
function unmaskAll(requests: unknown[], stored: Target[]): { requests: unknown[] } | { unknown: string; field: string } {
  const kept: unknown[] = [];
  for (const [place, entry] of requests.entries()) {
    if (!isObject(entry) || !isObject(entry.headers)) {
      kept.push(entry);
      continue;
    }
    const same = (one: Target | undefined) => one !== undefined && URL.canParse(String(entry.url)) && new URL(String(entry.url)).href === one.url;
    const from = same(stored[place]) ? stored[place] : stored.find(same);
    const headers = unmask(entry.headers, from?.headers ?? {});
    if ("unknown" in headers) return { unknown: headers.unknown, field: `requests.${place}.headers` };
    kept.push({ ...entry, headers: headers.headers });
  }
  return { requests: kept };
}

// The API. Every route asks Chancela who is calling (auth.ts): reading needs
// any access, everything else needs the permission to edit. Times are Unix
// seconds, in and out. Errors are `{ "error": { "code", "message", "fields"? } }`.

const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;

const notFound = () => fail(404, "not_found", "Disparo não encontrado.");

/** A page position, opaque to the caller. */
const encode = (parts: (string | number)[]): string => btoa(JSON.stringify(parts)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function decode(cursor: string): unknown[] | null {
  try {
    const value: unknown = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function pageSize(url: URL): number | null {
  const text = url.searchParams.get("limit");
  if (text === null || text === "") return DEFAULT_PAGE;
  const limit = Number(text);
  return Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE ? limit : null;
}

const BAD_LIMIT = () => fail(400, "invalid_request", `limit deve ser um número de 1 a ${MAX_PAGE}.`, { limit: `Use um número de 1 a ${MAX_PAGE}.` });
const BAD_CURSOR = () => fail(400, "invalid_request", "cursor inválido: use o next_cursor da página anterior.", { cursor: "Cursor inválido." });

type IndexRow = {
  id: string; url: string; method: string; status: Status; next_run: number | null; recurring: number; every: number | null; unit: string | null;
  created_by: string; created_at: number; finished_at: number | null; last_status_code: number | null; comment: string; requests: number;
};

export function sendRoutes(server: Server, ctx: Ctx): void {
  /** The answer for a send that refers to credentials nobody registered, or null when all exist. */
  async function unknownCredentials(spec: Spec): Promise<Response | null> {
    const all = targets(spec);
    const parts: [string, Pick<Target, "headers" | "body"> | null | undefined][] = [
      ...all.map((one, place): [string, Target] => [spec.more?.length ? `requests.${place}.` : "", one]),
      ["condition.", spec.condition],
    ];
    for (const [prefix, part] of parts) {
      if (!part) continue;
      const absent = await missing(ctx, placeholders([...Object.values(part.headers), part.body]));
      if (absent.length === 0) continue;
      const names = absent.map((name) => `{{${name}}}`).join(", ");
      const inHeaders = placeholders(Object.values(part.headers)).some((name) => absent.includes(name));
      return fail(400, "invalid_request", `Credencial não cadastrada: ${names}.`, { [`${prefix}${inHeaders ? "headers" : "body"}`]: `Não existe a credencial ${names}. Cadastre-a em Credenciais antes.` });
    }
    return null;
  }

  /** The send of a route, with its database, or the answer to give instead. */
  async function find(id: string) {
    if (!ID.test(id)) return notFound();
    const db = await sendDb(ctx, id);
    const state = await loadState(db);
    return state ? { db, state } : notFound();
  }

  server.route("POST", "/sends", guarded(ctx, "edit", async (request, user: User) => {
    const body = await readBody(request);
    if (!body) return fail(400, "invalid_request", "O corpo deve ser um objeto JSON.");
    const checked = checkSpec(body);
    const fields = "fields" in checked ? checked.fields : {};
    const id = typeof body.id === "string" && ID.test(body.id) ? body.id : null;
    if (id === null) fields.id = "Use letras minúsculas, números, - e _, até 128 caracteres.";
    if (id === null || "fields" in checked) return fail(400, "invalid_request", "Há campos inválidos.", fields);

    const { spec } = checked;
    const refused = await unknownCredentials(spec);
    if (refused) return refused;

    const now = Date.now();
    const state: State = {
      id, spec, anchor: spec.time === null ? now : spec.time * 1000, status: "agendado", run: 0, attempt: 0, runs_done: 0, next_run: null,
      created_by: user.email, created_at: now, finished_at: null, last_status_code: null, rev: 0, stale: false,
    };
    schedule(state, now, 0, LATE_START_MS);
    if (state.status !== "agendado") {
      return fail(400, "invalid_request", "A recorrência já terminou antes de começar.", { "recurrence.end_time": "O fim já passou: nenhum disparo seria feito." });
    }

    // The index's unique id is what makes a repeated id a 409, also when two requests race.
    if (!(await insertIndex(ctx, state))) return fail(409, "conflict", `Já existe um disparo com o id "${state.id}".`, { id: "Este id já existe." });
    const db = await sendDb(ctx, state.id);
    try {
      await save(ctx, db, state);
      await arm(ctx, state);
    } catch (error) {
      await erase(ctx, db, state.id).catch(() => {});
      await ctx.alarm.cancel(state.id).catch(() => {});
      throw error;
    }
    return json(view(state), 201);
  }));

  server.route("GET", "/sends", guarded(ctx, "read", async (request) => {
    const url = new URL(request.url);
    const limit = pageSize(url);
    if (limit === null) return BAD_LIMIT();
    const where: string[] = [];
    const params: SqlParam[] = [];

    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 200);
    if (q.length >= 3) {
      where.push("n IN (SELECT rowid FROM sends_search WHERE sends_search MATCH ?)");
      params.push(`"${q.replaceAll('"', '""')}"`);
    } else if (q !== "") {
      // Too short for the three-letter index: ids that start with it.
      where.push("id >= ? AND id < ?");
      params.push(q, `${q}\uffff`);
    }
    const status = url.searchParams.get("status") ?? "";
    if (status !== "") {
      if (!(STATUSES as string[]).includes(status)) return fail(400, "invalid_request", "status inválido.", { status: `Use ${STATUSES.join(", ")}.` });
      where.push("status = ?");
      params.push(status);
    }
    const recurring = url.searchParams.get("recurring") ?? "";
    if (recurring !== "") {
      if (recurring !== "true" && recurring !== "false") return fail(400, "invalid_request", "recurring inválido.", { recurring: "Use true ou false." });
      where.push("recurring = ?");
      params.push(recurring === "true");
    }
    const cursor = url.searchParams.get("cursor") ?? "";
    if (cursor !== "") {
      const at = decode(cursor);
      if (!at || typeof at[0] !== "number" || typeof at[1] !== "string") return BAD_CURSOR();
      where.push("(created_at, id) < (?, ?)");
      params.push(at[0], at[1]);
    }

    // One row more than asked tells whether there is a next page, without counting anything.
    const rows = await ctx.index.query<IndexRow>(
      `SELECT id, url, method, status, next_run, recurring, every, unit, created_by, created_at, finished_at, last_status_code, comment, requests
       FROM sends ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
      ...params, limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return json({
      sends: page.map((row) => ({
        id: row.id, url: row.url, method: row.method, status: row.status, next_run: seconds(row.next_run),
        recurrence: row.recurring ? { every: row.every, unit: row.unit } : null,
        created_by: row.created_by, created_at: seconds(row.created_at), finished_at: seconds(row.finished_at), last_status_code: row.last_status_code, comment: row.comment, request_count: row.requests,
      })),
      next_cursor: rows.length > limit && last ? encode([last.created_at, last.id]) : null,
    });
  }));

  server.route("GET", "/sends/:id", guarded(ctx, "read", async (_request, _user, { id }) => {
    const found = await find(id);
    return found instanceof Response ? found : json(view(found.state));
  }));

  server.route("PATCH", "/sends/:id", guarded(ctx, "edit", async (request, _user, { id }) => {
    const found = await find(id);
    if (found instanceof Response) return found;
    const { db, state } = found;
    if (state.status !== "agendado" && state.status !== "pausado") {
      return fail(409, "invalid_state", `Um disparo ${state.status} não pode ser editado: só agendado ou pausado.`);
    }
    const body = await readBody(request);
    if (!body) return fail(400, "invalid_request", "O corpo deve ser um objeto JSON.");
    if (body.id !== undefined && body.id !== id) return fail(400, "invalid_request", "O id não pode ser alterado.", { id: "O id não pode ser alterado." });

    const noValue = (field: string, name: string) => fail(400, "invalid_request", "Há campos inválidos.", { [field]: `O header "${name.slice(0, 40)}" não tem valor guardado: informe o valor.` });
    // The requests are edited the way they were registered: a send with one, by `url`, `method`, `headers` and `body`;
    // one with several, by `requests`, which replaces the list whole. `requests` null goes back to one request, the first.
    const listed = Array.isArray(body.requests);
    const several = Boolean(state.spec.more?.length);
    if (several && !("requests" in body)) {
      const loose = TARGET_FIELDS.filter((key) => key in body);
      if (loose.length > 0) {
        return fail(400, "invalid_request", "Há campos inválidos.", Object.fromEntries(loose.map((key) => [key, "Este disparo tem várias requisições: edite a lista em requests, ou mande requests: null para ficar só com uma."])));
      }
    }
    let headers = body.headers;
    if (isObject(headers) && !listed) {
      const kept = unmask(headers, state.spec.headers);
      if ("unknown" in kept) return noValue("headers", kept.unknown);
      headers = kept.headers;
    }
    let requests = body.requests;
    if (Array.isArray(requests)) {
      const kept = unmaskAll(requests, targets(state.spec));
      if ("unknown" in kept) return noValue(kept.field, kept.unknown);
      requests = kept.requests;
    }
    // The condition is replaced whole, like the headers; only its header values can be kept by the mask.
    let condition = body.condition;
    if (isObject(condition) && isObject(condition.headers)) {
      const kept = unmask(condition.headers, state.spec.condition?.headers ?? {});
      if ("unknown" in kept) return noValue("condition.headers", kept.unknown);
      condition = { ...condition, headers: kept.headers };
    }
    const { more: _more, ...one } = state.spec;
    const current: Record<string, unknown> = { ...one, time: seconds(state.anchor) };
    // What the send has of one shape does not go on to the other: a list sent replaces the single request, and the other way around.
    if (listed || (several && !("requests" in body))) {
      for (const key of TARGET_FIELDS) delete current[key];
      if (!listed) current.requests = targets(state.spec);
    }
    const checked = checkSpec({ ...current, ...body, ...(headers === undefined ? {} : { headers }), ...(requests === undefined ? {} : { requests }), ...(condition === undefined ? {} : { condition }), id: undefined });
    if ("fields" in checked) return fail(400, "invalid_request", "Há campos inválidos.", checked.fields);

    const spec: Spec = checked.spec;
    const refused = await unknownCredentials(spec);
    if (refused) return refused;
    const now = Date.now();
    // A new time or recurrence starts the schedule over; anything else keeps the run it was waiting for.
    const rescheduled = "time" in body || "recurrence" in body;
    // Another condition has another answer: what was seen of the old one is not compared with it.
    if (JSON.stringify(spec.condition ?? null) !== JSON.stringify(state.spec.condition ?? null)) state.seen = null;
    state.passed = null;
    state.values = null;
    state.done = null; // the requests may be others: a retry makes them all
    state.spec = spec;
    state.rev++;
    if (rescheduled) {
      state.anchor = spec.time === null ? now : spec.time * 1000;
      state.runs_done = 0;
      if (state.status === "agendado") {
        schedule(state, now, 0, LATE_START_MS);
        if (state.status !== "agendado") {
          return fail(400, "invalid_request", "A recorrência já terminou antes de começar.", { "recurrence.end_time": "O fim já passou: nenhum disparo seria feito." });
        }
      }
    }
    await save(ctx, db, state);
    await arm(ctx, state);
    return json(view(state));
  }));

  server.route("DELETE", "/sends/:id", guarded(ctx, "edit", async (_request, _user, { id }) => {
    if (!ID.test(id)) return notFound();
    const db = await sendDb(ctx, id);
    const state = await loadState(db);
    // A row can be left in the index without its send if a registration stopped halfway: deleting clears it too.
    const [listed] = state ? [true] : await ctx.index.query("SELECT 1 FROM sends WHERE id = ?", id);
    if (!listed) return notFound();
    await ctx.alarm.cancel(id);
    await erase(ctx, db, id);
    return empty();
  }));

  server.route("POST", "/sends/:id/pause", guarded(ctx, "edit", async (_request, _user, { id }) => {
    const found = await find(id);
    if (found instanceof Response) return found;
    const { db, state } = found;
    if (state.status === "pausado") return json(view(state));
    if (FINAL.includes(state.status)) return fail(409, "invalid_state", `Um disparo ${state.status} não pode ser pausado.`);
    state.status = "pausado";
    state.next_run = null;
    state.attempt = 0;
    state.done = null;
    state.rev++;
    await save(ctx, db, state);
    await arm(ctx, state);
    return json(view(state));
  }));

  server.route("POST", "/sends/:id/resume", guarded(ctx, "edit", async (_request, _user, { id }) => {
    const found = await find(id);
    if (found instanceof Response) return found;
    const { db, state } = found;
    if (state.status !== "pausado") return fail(409, "invalid_state", `Só um disparo pausado pode ser retomado: este está ${state.status}.`);
    // The next time on its grid that is still ahead. What was missed while paused is not made up.
    schedule(state, Date.now());
    state.rev++;
    await save(ctx, db, state);
    await arm(ctx, state);
    return json(view(state));
  }));

  server.route("GET", "/sends/:id/executions", guarded(ctx, "read", async (request, _user, { id }) => {
    const url = new URL(request.url);
    const limit = pageSize(url);
    if (limit === null) return BAD_LIMIT();
    const cursor = url.searchParams.get("cursor") ?? "";
    const before = cursor === "" ? null : decode(cursor);
    if (cursor !== "" && (!before || typeof before[0] !== "number")) return BAD_CURSOR();
    const found = await find(id);
    if (found instanceof Response) return found;

    type Row = { seq: number; run: number; request: number; attempt: number; scheduled_at: number; started_at: number; duration_ms: number; status_code: number | null; error: string | null; response_body: string | null; skipped: number; condition_status_code: number | null; condition: string | null };
    const rows = await found.db.query<Row>(
      `SELECT seq, run, request, attempt, scheduled_at, started_at, duration_ms, status_code, error, response_body, skipped, condition_status_code, condition
       FROM executions WHERE started_at >= ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
      Date.now() - RETENTION_MS, before ? (before[0] as number) : Number.MAX_SAFE_INTEGER, limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return json({
      executions: page.map(({ seq: _seq, ...row }) => ({ send_id: id, ...row, skipped: Boolean(row.skipped), scheduled_at: seconds(row.scheduled_at), started_at: seconds(row.started_at) })),
      next_cursor: rows.length > limit && last ? encode([last.seq]) : null,
    });
  }));
}
