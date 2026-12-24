import { fillIn } from "./credentials.ts";
import type { Ctx } from "./http.ts";
import { seconds } from "./http.ts";
import { sha256 } from "./ids.ts";
import { erase, FINAL, loadState, record, RETENTION_MS, save, sendDb, type State } from "./store.ts";
import type { Match, Unit } from "./validate.ts";

// What happens when a send wakes: deliver, and decide when it wakes next.
//
// Each send has one alarm (deps.alarms), keyed by its id. The alarm is the
// next thing the send has to do: an attempt of a run, or, once it is over,
// its own deletion 30 days later.
//
// A run is one scheduled delivery; an attempt is one request of it. Run N of
// a recurring send happens at `anchor + N × interval`, whatever happened
// before: a slow or retried run never moves the ones after it.
//
// A send with a condition asks it first, once per run: another request, whose
// answer says whether this run goes out. A run held back makes no request to
// the destination, is kept in the history as skipped and does not count as a
// run made. The check is not retried: the next run asks again. What the check
// answered can go on in the delivery, as `{{condition}}`: it is how one step
// hands its result to the next.
//
// The handler can run more than once for the same ring (see deps/alarms.ts),
// so a delivery may be repeated: every request carries the headers
// X-Edge-Send-Id, X-Edge-Send-Run and X-Edge-Send-Attempt for the destination
// to tell a repeat from a new one.

const UNIT_MS: Record<Unit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };
const RESPONSE_LIMIT = 4096;
/** How much of a condition's answer is read, to compare or to look into. */
const CHECK_LIMIT = 1024 * 1024;
/** How much of a condition's answer `{{condition}}` carries into the delivery. */
const VALUE_LIMIT = 8 * 1024;
const VALUE = /\{\{condition\}\}/g;
const FAILURE_HOOK_TIMEOUT_MS = 10_000;
/** A run of a recurring send that is late by less than this is still made; later than that, it is skipped. */
export const LATE_START_MS = 60_000;

const interval = (state: State): number => (state.spec.recurrence ? state.spec.recurrence.every * UNIT_MS[state.spec.recurrence.unit] : 0);

/** When run `run` is due. A send that does not repeat has only run 0. */
export const slot = (state: State, run: number): number => state.anchor + run * interval(state);

function finish(state: State, status: "concluido" | "falho", now: number): void {
  state.status = status;
  state.finished_at = now;
  state.next_run = null;
  state.attempt = 0;
}

/**
 * Puts the send on its schedule, as seen from `now`: the next run to wait for,
 * or `concluido` when the recurrence has nothing left.
 * - a send that does not repeat runs at its time, or right away if that passed;
 * - a recurring one takes the first run that is not in the past, never below
 *   `from`. Runs missed before `now` are skipped, except one missed by less than `late`.
 */
export function schedule(state: State, now: number, from = 0, late = 0): void {
  const recurrence = state.spec.recurrence;
  state.attempt = 0;
  state.finished_at = null;
  if (!recurrence) {
    state.run = 0;
    state.status = "agendado";
    state.next_run = Math.max(state.anchor, now);
    return;
  }
  const run = Math.max(from, Math.ceil((now - late - state.anchor) / interval(state)), 0);
  const due = slot(state, run);
  const ended = (recurrence.max_runs !== null && state.runs_done >= recurrence.max_runs) || (recurrence.end_time !== null && due > recurrence.end_time * 1000);
  if (ended) return finish(state, "concluido", now);
  state.run = run;
  state.status = "agendado";
  state.next_run = Math.max(due, now);
}

/** Sets the alarm for what the send has to do next: deliver, or delete itself once its 30 days are over. */
export async function arm(ctx: Ctx, state: State): Promise<void> {
  if (state.next_run !== null) await ctx.alarm.set(state.id, state.next_run);
  else if (state.finished_at !== null) await ctx.alarm.set(state.id, state.finished_at + RETENTION_MS);
  else await ctx.alarm.cancel(state.id);
}

type Outcome = { status_code: number | null; error: string | null; response_body: string | null };

/** The first `limit` bytes of the answer. */
async function firstBytes(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all.slice(0, limit);
}

/** The first 4 KB of the answer, as text. */
const head = async (response: Response): Promise<string> => new TextDecoder().decode(await firstBytes(response, RESPONSE_LIMIT));

/** Runs `work`, giving up after `ms`. `work` receives the signal that tells it to stop. */
async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timeout"));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** One request to the destination. Never throws: a failure is an outcome. */
async function deliver(ctx: Ctx, state: State, attempt: number, value: string | null): Promise<Outcome> {
  const { spec } = state;
  // Credentials are read now, not when the send was registered: a token replaced since then is the one that goes.
  const filled = await fillIn(ctx, spec.headers, spec.body).catch((error: unknown) => ({ failed: error }));
  if ("failed" in filled) return { status_code: null, error: "Não foi possível ler as credenciais.", response_body: null };
  if ("missing" in filled) {
    return { status_code: null, error: `Credencial não cadastrada: ${filled.missing.join(", ")}. A requisição não foi feita.`, response_body: null };
  }
  // After the credentials, never before: an answer that says "{{TOKEN}}" must not get a credential's value.
  const line = (value ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim(); // a header is one line
  const body = value === null || filled.body === null ? filled.body : filled.body.replace(VALUE, () => value);
  const headers = new Headers();
  for (const [name, text] of Object.entries(filled.headers)) headers.set(name, value === null ? text : text.replace(VALUE, () => line));
  headers.set("X-Edge-Send-Id", state.id);
  headers.set("X-Edge-Send-Run", String(state.run));
  headers.set("X-Edge-Send-Attempt", String(attempt));
  try {
    return await within(spec.timeout * 1000, async (signal) => {
      // A redirect is not followed: it could lead where a send is not allowed to go. It counts as a failure.
      const response = await ctx.http.fetch(spec.url, { method: spec.method, headers, body: body ?? undefined, redirect: "manual", signal });
      return { status_code: response.status, error: null, response_body: await head(response) };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status_code: null, error: message === "timeout" ? `Sem resposta em ${spec.timeout} s.` : message.slice(0, 500), response_body: null };
  }
}

/**
 * What came of a condition. `seen` is the answer to compare the next one with
 * (`change` only); `value` is what was looked at, for `{{condition}}`.
 */
type Check = { met: boolean; status_code: number | null; note: string; seen?: string; value?: string };

/** The field at `path` of a JSON text, as text: a string as it is, anything else as JSON. Or why it could not be read. */
function field(text: string, path: string): { value: string } | { note: string } {
  let at: unknown;
  try {
    at = JSON.parse(text);
  } catch {
    return { note: `A resposta não é um JSON: o campo ${path} não pôde ser lido.` };
  }
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null || !Object.hasOwn(at, part)) return { note: `A resposta não tem o campo ${path}.` };
    at = (at as Record<string, unknown>)[part];
  }
  return { value: typeof at === "string" ? at : JSON.stringify(at) };
}

/** Whether `text` compares with `expect` the way `match` says, and how to say it. */
function compare(text: string, expect: string, match: Match, subject: string): { met: boolean; note: string } {
  const [a, b] = [text.trim(), expect.trim()];
  if (match === "greater" || match === "less") {
    if (a === "" || !Number.isFinite(Number(a))) return { met: false, note: `${subject} não é um número.` };
    const met = match === "greater" ? Number(a) > Number(b) : Number(a) < Number(b);
    return { met, note: `${subject} ${met ? "" : "não "}é ${match === "greater" ? "maior" : "menor"} que ${b}.` };
  }
  const holds = match === "equals" || match === "not_equals" ? a === b : text.includes(expect);
  const [yes, no] = match === "equals" || match === "not_equals" ? ["é o texto esperado", "não é o texto esperado"] : ["contém o texto esperado", "não contém o texto esperado"];
  return { met: holds === (match === "equals" || match === "contains"), note: `${subject} ${holds ? yes : no}.` };
}

/** Asks the condition of the send. Never throws: a check that could not be made is a condition not met. */
async function check(ctx: Ctx, state: State): Promise<Check> {
  const condition = state.spec.condition!;
  const unmet = (note: string, status_code: number | null = null): Check => ({ met: false, status_code, note });
  const filled = await fillIn(ctx, condition.headers, condition.body).catch((error: unknown) => ({ failed: error }));
  if ("failed" in filled) return unmet("Não foi possível ler as credenciais da condição.");
  if ("missing" in filled) return unmet(`Credencial não cadastrada: ${filled.missing.join(", ")}. A consulta da condição não foi feita.`);
  const headers = new Headers(filled.headers);
  headers.set("X-Edge-Send-Id", state.id);
  headers.set("X-Edge-Send-Run", String(state.run));

  let status: number;
  let answer: Uint8Array<ArrayBuffer>;
  try {
    [status, answer] = await within(state.spec.timeout * 1000, async (signal) => {
      const response = await ctx.http.fetch(condition.url, { method: condition.method, headers, body: filled.body ?? undefined, redirect: "manual", signal });
      return [response.status, await firstBytes(response, CHECK_LIMIT)] as const;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return unmet(`A consulta da condição falhou: ${message === "timeout" ? `sem resposta em ${state.spec.timeout} s` : message.slice(0, 300)}.`);
  }

  const whole = new TextDecoder().decode(answer);
  if (condition.when === "status") {
    const met = status === condition.status;
    return { met, status_code: status, value: whole, note: met ? `A consulta respondeu ${status}.` : `A consulta respondeu ${status}, e não ${condition.status}.` };
  }
  // An error of the consulted address is not an answer to compare: it would look like a change, twice.
  if (status < 200 || status > 299) return unmet(`A consulta respondeu ${status}: só uma resposta 2xx é avaliada.`, status);
  const path = condition.path ?? null;
  const looked = path === null ? { value: whole } : field(whole, path);
  if ("note" in looked) return unmet(looked.note, status);
  const value = looked.value;
  if (condition.when === "body") {
    return { ...compare(value, condition.expect ?? "", condition.match ?? "equals", path === null ? "A resposta" : `O campo ${path}`), status_code: status, value };
  }
  // With a path, only the field is compared: what else the answer carries (a date, a counter) is not a change.
  const seen = `${status}:${await sha256(path === null ? answer : value)}`;
  if (!state.seen) return { met: false, status_code: status, seen, note: "Primeira resposta guardada: o disparo sai quando ela mudar." };
  const met = seen !== state.seen;
  return { met, status_code: status, seen, value, note: met ? "A resposta mudou." : "A resposta não mudou." };
}

/** Tells `on_failure_url` that a run used up its attempts. Best effort: its own failure is only logged. */
async function reportFailure(ctx: Ctx, state: State, attempts: number, lastStatus: number | null, failedAt: number): Promise<void> {
  const url = state.spec.on_failure_url;
  if (!url) return;
  try {
    await within(FAILURE_HOOK_TIMEOUT_MS, async (signal) => {
      const response = await ctx.http.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Edge-Send-Id": state.id, "X-Edge-Send-Run": String(state.run) },
        body: JSON.stringify({ id: state.id, attempts, last_status_code: lastStatus, failed_at: seconds(failedAt) }),
        redirect: "manual",
        signal,
      });
      await response.body?.cancel();
    });
  } catch (error) {
    console.error(`on_failure_url of "${state.id}" could not be called:`, error);
  }
}

/** The alarm of send `id` rang. `time` is when it was set for. */
export async function wake(ctx: Ctx, id: string, time: Date): Promise<void> {
  const db = await sendDb(ctx, id);
  const state = await loadState(db);
  if (!state) return; // deleted meanwhile
  // The alarm's own time when it is ahead of the clock, which is how tests travel in time.
  const now = Math.max(time.getTime(), Date.now());

  if (FINAL.includes(state.status)) {
    if (now < (state.finished_at ?? now) + RETENTION_MS) return arm(ctx, state);
    try {
      await erase(ctx, db, id);
    } catch (error) {
      console.error(`Could not delete the finished send "${id}", trying again in an hour:`, error);
      await ctx.alarm.set(id, now + 3_600_000);
    }
    return;
  }
  if (state.status === "pausado") {
    if (state.stale) await save(ctx, db, state);
    return;
  }
  // Woken before its time: an earlier ring did its work and stopped before setting this alarm.
  if (state.status === "agendado" && state.next_run !== null && state.next_run > now) return arm(ctx, state);

  const rev = state.rev;
  const attempt = state.attempt + 1;
  state.status = "executando";
  await save(ctx, db, state);

  const began = Date.now();
  // The condition is asked once per run, before its first attempt: a retry is of the delivery.
  let checked: Check | null = null;
  if (state.spec.condition && state.attempt === 0 && state.passed !== state.run) {
    checked = await check(ctx, state);
    const current = await loadState(db);
    if (!current || current.rev !== rev) return; // deleted or paused while the check was out: nothing goes, nothing is kept
    if (checked.seen !== undefined) current.seen = checked.seen;
    if (!checked.met) {
      const duration = Date.now() - began;
      await record(db, {
        run: state.run, attempt: 0, scheduled_at: slot(state, state.run), started_at: now, duration_ms: duration, status_code: null, error: null, response_body: null,
        skipped: true, condition_status_code: checked.status_code, condition: checked.note,
      });
      // Not a run made: it does not count for `max_runs`. A send that does not repeat had its one chance.
      if (current.spec.recurrence) schedule(current, now + duration, current.run + 1, LATE_START_MS);
      else finish(current, "concluido", now + duration);
      await save(ctx, db, current);
      return arm(ctx, current);
    }
    // Kept before delivering: if this ring is repeated, the run goes out without asking again.
    current.passed = current.run;
    current.value = state.value = (checked.value ?? "").slice(0, VALUE_LIMIT);
    current.status = "executando";
    await save(ctx, db, current);
  }

  const started = Date.now();
  const outcome = await deliver(ctx, state, attempt, state.spec.condition ? (state.value ?? null) : null);
  const duration = Date.now() - started;
  const end = now + (Date.now() - began);

  const current = await loadState(db);
  if (!current) return; // deleted while the request was out
  await record(db, { run: state.run, attempt, scheduled_at: slot(state, state.run), started_at: now, duration_ms: duration, ...outcome,
    skipped: false, condition_status_code: checked?.status_code ?? null, condition: checked?.note ?? null,
  });
  current.last_status_code = outcome.status_code;
  if (current.rev !== rev) {
    // Paused through the API while the request was out: the result is kept, the schedule is theirs.
    await save(ctx, db, current);
    return;
  }

  const ok = outcome.status_code !== null && outcome.status_code >= 200 && outcome.status_code <= 299;
  const { retry, recurrence } = current.spec;
  if (!ok && attempt < retry.max_trys) {
    const retryAt = end + retry.delay * 1000 * (retry.backoff === "exponential" ? 2 ** (attempt - 1) : 1);
    // A retry that would land on the next run's time is not made: this run ends as failed and the next one is on time.
    if (!recurrence || retryAt < slot(current, current.run + 1)) {
      current.attempt = attempt;
      current.status = "agendado";
      current.next_run = retryAt;
      await save(ctx, db, current);
      return arm(ctx, current);
    }
  }
  if (!ok) await reportFailure(ctx, current, attempt, outcome.status_code, end);

  current.runs_done++;
  current.passed = null;
  current.value = null;
  // A next run whose time passed while this one was out is still made, if it is late by less than a minute.
  if (recurrence) schedule(current, end, current.run + 1, LATE_START_MS);
  else finish(current, ok ? "concluido" : "falho", end);
  await save(ctx, db, current);
  await arm(ctx, current);
}
