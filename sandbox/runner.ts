import { fillIn } from "./credentials.ts";
import type { Ctx } from "./http.ts";
import { seconds } from "./http.ts";
import { erase, FINAL, loadState, record, RETENTION_MS, save, sendDb, type State } from "./store.ts";
import type { Unit } from "./validate.ts";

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
// The handler can run more than once for the same ring (see deps/alarms.ts),
// so a delivery may be repeated: every request carries the headers
// X-Edge-Send-Id, X-Edge-Send-Run and X-Edge-Send-Attempt for the destination
// to tell a repeat from a new one.

const UNIT_MS: Record<Unit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };
const RESPONSE_LIMIT = 4096;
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

/** The first 4 KB of the answer, as text. */
async function head(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size < RESPONSE_LIMIT) {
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
  return new TextDecoder().decode(all.subarray(0, RESPONSE_LIMIT));
}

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
async function deliver(ctx: Ctx, state: State, attempt: number): Promise<Outcome> {
  const { spec } = state;
  // Credentials are read now, not when the send was registered: a token replaced since then is the one that goes.
  const filled = await fillIn(ctx, spec.headers, spec.body).catch((error: unknown) => ({ failed: error }));
  if ("failed" in filled) return { status_code: null, error: "Não foi possível ler as credenciais.", response_body: null };
  if ("missing" in filled) {
    return { status_code: null, error: `Credencial não cadastrada: ${filled.missing.join(", ")}. A requisição não foi feita.`, response_body: null };
  }
  const headers = new Headers(filled.headers);
  headers.set("X-Edge-Send-Id", state.id);
  headers.set("X-Edge-Send-Run", String(state.run));
  headers.set("X-Edge-Send-Attempt", String(attempt));
  try {
    return await within(spec.timeout * 1000, async (signal) => {
      // A redirect is not followed: it could lead where a send is not allowed to go. It counts as a failure.
      const response = await ctx.http.fetch(spec.url, { method: spec.method, headers, body: filled.body ?? undefined, redirect: "manual", signal });
      return { status_code: response.status, error: null, response_body: await head(response) };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status_code: null, error: message === "timeout" ? `Sem resposta em ${spec.timeout} s.` : message.slice(0, 500), response_body: null };
  }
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

  const started = Date.now();
  const outcome = await deliver(ctx, state, attempt);
  const duration = Date.now() - started;
  const end = now + duration;

  const current = await loadState(db);
  if (!current) return; // deleted while the request was out
  await record(db, { run: state.run, attempt, scheduled_at: slot(state, state.run), started_at: now, duration_ms: duration, ...outcome });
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
  // A next run whose time passed while this one was out is still made, if it is late by less than a minute.
  if (recurrence) schedule(current, end, current.run + 1, LATE_START_MS);
  else finish(current, ok ? "concluido" : "falho", end);
  await save(ctx, db, current);
  await arm(ctx, current);
}
