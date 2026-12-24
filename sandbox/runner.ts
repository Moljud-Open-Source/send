import { fillIn } from "./credentials.ts";
import type { Ctx } from "./http.ts";
import { seconds } from "./http.ts";
import { sha256 } from "./ids.ts";
import { erase, FINAL, loadState, record, RETENTION_MS, save, sendDb, type State } from "./store.ts";
import { NUMERIC, pieceOf, type Is, type Piece, type Rule, type Spec, type Unit } from "./validate.ts";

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
// run made. The check is not retried: the next run asks again.
//
// A condition is a list of rules, each a sentence about one piece of the
// answer: "status is at_least 500", "body.state is equal done", "header.etag
// is changed". The same names carry pieces of the answer into the delivery,
// as `{{condition.status}}` or `{{condition.body.state}}`: it is how one step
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
/** How much of a condition's answer one `{{condition.…}}` carries into the delivery, and all of them together. */
const VALUE_LIMIT = 8 * 1024;
const VALUES_LIMIT = 64 * 1024;
/** `{{condition.status}}`, `{{condition.body}}`, `{{condition.body.path.to.field}}`, `{{condition.header.name}}`: after the dot, what a rule calls `what`. */
const VALUE = /\{\{condition\.([^{}\s]{1,220})\}\}/g;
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
async function deliver(ctx: Ctx, state: State, attempt: number, values: Record<string, string> | null): Promise<Outcome> {
  const { spec } = state;
  // Credentials are read now, not when the send was registered: a token replaced since then is the one that goes.
  const filled = await fillIn(ctx, spec.headers, spec.body).catch((error: unknown) => ({ failed: error }));
  if ("failed" in filled) return { status_code: null, error: "Não foi possível ler as credenciais.", response_body: null };
  if ("missing" in filled) {
    return { status_code: null, error: `Credencial não cadastrada: ${filled.missing.join(", ")}. A requisição não foi feita.`, response_body: null };
  }
  // After the credentials, never before: an answer that says "{{TOKEN}}" must not get a credential's value.
  const hand = (text: string, oneLine: boolean) =>
    values === null ? text : text.replace(VALUE, (all: string, name: string) => !Object.hasOwn(values, name) ? all : (oneLine ? (values[name] ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim() : (values[name] ?? "")));
  const body = filled.body === null ? null : hand(filled.body, false);
  const headers = new Headers();
  for (const [name, text] of Object.entries(filled.headers)) headers.set(name, hand(text, true)); // a header is one line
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
 * What came of a condition. `seen` is what the `changed` rules compare the next
 * answer with, when it moved; `values` is what the delivery's `{{condition.…}}` become.
 */
type Check = { met: boolean; status_code: number | null; note: string; seen?: Record<string, string>; values: Record<string, string> };

/** What the consulted address answered, or why there is no answer. */
type Answer = { status: number; headers: Headers; text: string; json?: { value: unknown } | null } | { failed: string };
type Verdict = { met: boolean; note: string; seen?: [what: string, hash: string] };

/** How a piece is called in the history. */
function called(piece: Piece): string {
  if (piece.kind === "status") return "O status";
  if (piece.kind === "body") return "O corpo";
  return piece.kind === "field" ? `O campo ${piece.name}` : piece.kind === "header" ? `O header ${piece.name}` : "A resposta";
}

/**
 * A piece of the answer as text, or why it is not there. A field of the JSON body
 * that is a text goes as it is; any other value, as its JSON.
 */
function read(answer: Exclude<Answer, { failed: string }>, piece: Piece): { text: string } | { note: string; unreadable?: true } {
  if (piece.kind === "status") return { text: String(answer.status) };
  if (piece.kind === "header") {
    const text = answer.headers.get(piece.name);
    return text === null ? { note: `A resposta não tem o header ${piece.name}.` } : { text };
  }
  if (piece.kind !== "field") return { text: answer.text };
  if (answer.json === undefined) {
    try {
      answer.json = { value: JSON.parse(answer.text) };
    } catch {
      answer.json = null;
    }
  }
  if (answer.json === null) return { note: `O corpo não é um JSON: o campo ${piece.name} não pôde ser lido.`, unreadable: true };
  let at = answer.json.value;
  for (const part of piece.name.split(".")) {
    if (typeof at !== "object" || at === null || !Object.hasOwn(at, part)) return { note: `O corpo não tem o campo ${piece.name}.` };
    at = (at as Record<string, unknown>)[part];
  }
  return { text: typeof at === "string" ? at : JSON.stringify(at) };
}

/** What each comparison finds, said of the piece: when it holds, and when it does not. */
const FOUND: Record<Exclude<Is, "present" | "absent" | "changed">, [yes: string, no: string, flipped: boolean]> = {
  equal: ["é igual a", "não é igual a", false], not_equal: ["é igual a", "não é igual a", true],
  contains: ["contém", "não contém", false], not_contains: ["contém", "não contém", true],
  starts_with: ["começa com", "não começa com", false], ends_with: ["termina com", "não termina com", false],
  above: ["é maior que", "não é maior que", false], at_least: ["é maior ou igual a", "não é maior ou igual a", false],
  below: ["é menor que", "não é menor que", false], at_most: ["é menor ou igual a", "não é menor ou igual a", false],
};

/** Whether `text` compares with `value` the way `is` says, before `not_` turns it around. Null: it had to be a number and is not. */
function holds(text: string, value: string, is: keyof typeof FOUND): boolean | null {
  const [a, b] = [text.trim(), value.trim()];
  const number = (of: string) => (of === "" ? NaN : Number(of));
  if (NUMERIC.includes(is)) {
    if (!Number.isFinite(number(a))) return null;
    return is === "above" ? number(a) > number(b) : is === "at_least" ? number(a) >= number(b) : is === "below" ? number(a) < number(b) : number(a) <= number(b);
  }
  if (is === "contains" || is === "not_contains") return text.includes(value);
  if (is === "starts_with") return a.startsWith(b);
  if (is === "ends_with") return a.endsWith(b);
  // Two numbers are equal as numbers: 200 and "200", 1 and "1.0".
  return Number.isFinite(number(a)) && Number.isFinite(number(b)) ? number(a) === number(b) : a === b;
}

/** One rule, asked of the answer. `seen` is what the `changed` rules saw before, by `what`. */
async function judge(rule: Rule, answer: Answer, seen: Record<string, string>): Promise<Verdict> {
  const piece = pieceOf(rule.what)!;
  // Without an answer there is nothing to look at: only "answer is absent" is met.
  if ("failed" in answer) return { met: piece.kind === "answer" && rule.is === "absent", note: `A consulta não teve resposta: ${answer.failed}.` };
  if (piece.kind === "answer") return { met: rule.is === "present", note: `A consulta teve resposta (status ${answer.status}).` };

  const name = called(piece);
  const got = read(answer, piece);
  if (rule.is === "present" || rule.is === "absent") {
    // A field that is not there is what `absent` asks for; a body that is not JSON answers neither.
    if ("note" in got && got.unreadable) return { met: false, note: got.note };
    const there = "text" in got && (piece.kind !== "body" || got.text !== "");
    const note = "note" in got ? got.note : piece.kind === "body" ? `O corpo ${there ? "não " : ""}está vazio.` : `A resposta tem o ${piece.kind === "field" ? "campo" : "header"} ${"name" in piece ? piece.name : ""}.`;
    return { met: there === (rule.is === "present"), note };
  }
  if ("note" in got) return { met: false, note: got.note };

  if (rule.is === "changed") {
    // An error page is not a new value: it would look like a change, twice. The status itself may change to anything.
    if (piece.kind !== "status" && (answer.status < 200 || answer.status > 299)) return { met: false, note: `A consulta respondeu ${answer.status}: uma mudança só é vista em resposta 2xx.` };
    const hash = await sha256(got.text);
    if (!Object.hasOwn(seen, rule.what)) return { met: false, seen: [rule.what, hash], note: `${name}: primeiro valor guardado. A regra é atendida quando ele mudar.` };
    const met = hash !== seen[rule.what];
    return { met, seen: [rule.what, hash], note: `${name} ${met ? "" : "não "}mudou.` };
  }

  const [yes, no, flipped] = FOUND[rule.is];
  const found = holds(got.text, rule.value ?? "", rule.is);
  if (found === null) return { met: false, note: `${name} não é um número.` };
  const subject = piece.kind === "status" ? `O status (${answer.status})` : name;
  return { met: found !== flipped, note: `${subject} ${found ? yes : no} ${(rule.value ?? "").trim().slice(0, 80)}.` };
}

/** What each `{{condition.…}}` of the send becomes. A piece that cannot be read (no answer, not JSON, not there) goes as nothing. */
function handOff(spec: Spec, answer: Answer): Record<string, string> {
  const values: Record<string, string> = {};
  let room = VALUES_LIMIT;
  for (const text of [...Object.values(spec.headers), spec.body ?? ""]) {
    for (const [, name] of text.matchAll(VALUE)) {
      const piece = pieceOf(name);
      // What names no piece, such as `{{condition.x}}`, is text like any other: it goes as written.
      if (name === undefined || !piece || piece.kind === "answer" || Object.hasOwn(values, name)) continue;
      const got = "failed" in answer ? null : read(answer, piece);
      values[name] = (got && "text" in got ? got.text : "").slice(0, Math.min(VALUE_LIMIT, room));
      room -= values[name]!.length;
    }
  }
  return values;
}

/** Asks the condition of the send. Never throws: a check that could not be made is a condition not met. */
async function check(ctx: Ctx, state: State): Promise<Check> {
  const condition = state.spec.condition!;
  const unmet = (note: string): Check => ({ met: false, status_code: null, note, values: {} });
  const filled = await fillIn(ctx, condition.headers, condition.body).catch((error: unknown) => ({ failed: error }));
  if ("failed" in filled) return unmet("Não foi possível ler as credenciais da condição.");
  if ("missing" in filled) return unmet(`Credencial não cadastrada: ${filled.missing.join(", ")}. A consulta da condição não foi feita.`);
  const headers = new Headers(filled.headers);
  headers.set("X-Edge-Send-Id", state.id);
  headers.set("X-Edge-Send-Run", String(state.run));

  let answer: Answer;
  try {
    answer = await within(state.spec.timeout * 1000, async (signal) => {
      const response = await ctx.http.fetch(condition.url, { method: condition.method, headers, body: filled.body ?? undefined, redirect: "manual", signal });
      return { status: response.status, headers: response.headers, text: new TextDecoder().decode(await firstBytes(response, CHECK_LIMIT)) };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    answer = { failed: message === "timeout" ? `sem resposta em ${state.spec.timeout} s` : message.slice(0, 300) };
  }

  const { rules } = condition;
  const before = state.seen ?? {};
  const verdicts: Verdict[] = [];
  for (const rule of rules) verdicts.push(await judge(rule, answer, before));

  const first = (met: boolean) => verdicts.findIndex((verdict) => verdict.met === met);
  let met: boolean;
  let note: string;
  if (rules.length === 1) ({ met, note } = verdicts[0]!);
  else if (condition.match === "all") {
    met = first(false) === -1;
    note = met ? `As ${rules.length} regras foram atendidas.` : `Regra ${first(false) + 1} de ${rules.length} não atendida: ${verdicts[first(false)]!.note}`;
  } else {
    met = first(true) !== -1;
    note = met ? `Regra ${first(true) + 1} de ${rules.length} atendida: ${verdicts[first(true)]!.note}` : `Nenhuma das ${rules.length} regras foi atendida. ${verdicts.map((verdict) => verdict.note).join(" ")}`.slice(0, 600);
  }

  // A change counts as seen when the send goes out for it, or when it is the first value. Held back by
  // another rule, it is still a change the next time: "the commit changed and the tests passed" waits for both.
  let seen: Record<string, string> | undefined;
  for (const verdict of verdicts) {
    if (verdict.seen && (met || !Object.hasOwn(before, verdict.seen[0]))) (seen ??= { ...before })[verdict.seen[0]] = verdict.seen[1];
  }
  return { met, status_code: "failed" in answer ? null : answer.status, note, values: met ? handOff(state.spec, answer) : {}, ...(seen ? { seen } : {}) };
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
    current.values = state.values = checked.values;
    current.status = "executando";
    await save(ctx, db, current);
  }

  const started = Date.now();
  // In a send without a condition `{{condition.…}}` is text like any other.
  const outcome = await deliver(ctx, state, attempt, state.spec.condition ? (state.values ?? {}) : null);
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
  current.values = null;
  // A next run whose time passed while this one was out is still made, if it is late by less than a minute.
  if (recurrence) schedule(current, end, current.run + 1, LATE_START_MS);
  else finish(current, ok ? "concluido" : "falho", end);
  await save(ctx, db, current);
  await arm(ctx, current);
}
