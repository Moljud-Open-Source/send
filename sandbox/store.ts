import type { Database, Databases, SqlParam } from "../deps/databases.ts";
import type { Ctx } from "./http.ts";
import { seconds } from "./http.ts";
import { sha256 } from "./ids.ts";
import { MASK, targets, type Condition, type Is, type Spec } from "./validate.ts";

// Where a send lives.
//
// - Its own database, one per send: the source of truth. It holds the whole
//   send (headers and body included), its state and its history. Nothing in
//   it is shared, so a million sends are a million small databases.
// - The index, one database for all: one row per send with what the list
//   shows and filters by. It never holds headers or body. `sends_search` is
//   the search by a piece of the id, of the address or of the comment. Of a
//   send with several requests it holds the first address, and how many they are.
//
// The send's own database is written first. If the index cannot be written,
// the send is marked `stale` and the index is brought up to date the next
// time the send wakes.

export type Status = "agendado" | "executando" | "concluido" | "falho" | "pausado";
export const STATUSES: Status[] = ["agendado", "executando", "concluido", "falho", "pausado"];
/** A send in one of these is over: it is deleted 30 days after it finished. */
export const FINAL: Status[] = ["concluido", "falho"];

/** History and finished sends are kept for 30 days. */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Everything about one send. Times here are milliseconds. */
export type State = {
  id: string;
  spec: Spec;
  /** The time of run 0. Run N happens at `anchor + N × interval`. */
  anchor: number;
  status: Status;
  /** The run being waited for or executed, counted from 0. */
  run: number;
  /** Attempts already made in this run. */
  attempt: number;
  /** Runs that ended, whatever the result. Compared with `recurrence.max_runs`. */
  runs_done: number;
  /** When it wakes next to deliver, or null when nothing is scheduled. */
  next_run: number | null;
  created_by: string;
  created_at: number;
  finished_at: number | null;
  last_status_code: number | null;
  /** `changed` comparisons: the hash of the last value that counted, by the piece compared ("body.sha", "header.etag"), to compare the next one with. Absent or null: none seen yet. */
  seen?: Record<string, string> | null;
  /** The run whose condition was already met, so a retry or a repeated ring does not ask again. */
  passed?: number | null;
  /** What the condition of the `passed` run answered: what each `{{condition.…}}` becomes in its delivery and in its retries, by what comes after `condition.`. */
  values?: Record<string, string> | null;
  /** Which requests of the current run were already answered with success, by their place in the send: a retry is only of the others. Absent or null: none yet. */
  done?: number[] | null;
  /** Grows with every change made through the API, so a delivery in flight notices it. */
  rev: number;
  /** The index does not yet show this state. */
  stale: boolean;
};

export type Execution = {
  run: number;
  /** Which request of the send this attempt was of, by its place, from 0. */
  request: number;
  attempt: number;
  scheduled_at: number;
  started_at: number;
  duration_ms: number;
  status_code: number | null;
  error: string | null;
  response_body: string | null;
  /** The condition was not met: no request was made to the destination (`attempt` is 0). */
  skipped: boolean;
  /** What the condition's request answered, when one was made in this attempt. */
  condition_status_code: number | null;
  /** What came of the condition, in words. Null when none was checked in this attempt. */
  condition: string | null;
};

const INDEX_MIGRATIONS = [
  `CREATE TABLE sends (
    n INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL,
    next_run INTEGER,
    recurring INTEGER NOT NULL,
    every INTEGER,
    unit TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    last_status_code INTEGER
  )`,
  "CREATE INDEX sends_created ON sends (created_at, id)",
  "CREATE INDEX sends_status ON sends (status, created_at, id)",
  "CREATE INDEX sends_recurring ON sends (recurring, created_at, id)",
  // Three-letter pieces of the id and the address: finds "envio" inside "app-de-envio.com.br" without reading every row.
  "CREATE VIRTUAL TABLE sends_search USING fts5 (id, url, tokenize = 'trigram')",
  "CREATE TRIGGER sends_search_insert AFTER INSERT ON sends BEGIN INSERT INTO sends_search (rowid, id, url) VALUES (new.n, new.id, new.url); END",
  "CREATE TRIGGER sends_search_delete AFTER DELETE ON sends BEGIN DELETE FROM sends_search WHERE rowid = old.n; END",
  "CREATE TRIGGER sends_search_update AFTER UPDATE OF url ON sends BEGIN UPDATE sends_search SET url = new.url WHERE rowid = new.n; END",
  // The comment: what the send is. Shown in the list and found by the search, so the search table is rebuilt with it.
  "ALTER TABLE sends ADD COLUMN comment TEXT NOT NULL DEFAULT ''",
  "DROP TRIGGER sends_search_insert",
  "DROP TRIGGER sends_search_delete",
  "DROP TRIGGER sends_search_update",
  "DROP TABLE sends_search",
  "CREATE VIRTUAL TABLE sends_search USING fts5 (id, url, comment, tokenize = 'trigram')",
  "INSERT INTO sends_search (rowid, id, url, comment) SELECT n, id, url, comment FROM sends",
  "CREATE TRIGGER sends_search_insert AFTER INSERT ON sends BEGIN INSERT INTO sends_search (rowid, id, url, comment) VALUES (new.n, new.id, new.url, new.comment); END",
  "CREATE TRIGGER sends_search_delete AFTER DELETE ON sends BEGIN DELETE FROM sends_search WHERE rowid = old.n; END",
  "CREATE TRIGGER sends_search_update AFTER UPDATE OF url, comment ON sends BEGIN UPDATE sends_search SET url = new.url, comment = new.comment WHERE rowid = new.n; END",
  // How many requests the send makes in each run. `url` and `method` are of the first.
  "ALTER TABLE sends ADD COLUMN requests INTEGER NOT NULL DEFAULT 1",
];

const SEND_MIGRATIONS = [
  "CREATE TABLE send (one INTEGER PRIMARY KEY CHECK (one = 1), data TEXT NOT NULL)",
  `CREATE TABLE executions (
    seq INTEGER PRIMARY KEY,
    run INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    scheduled_at INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    status_code INTEGER,
    error TEXT,
    response_body TEXT
  )`,
  "CREATE INDEX executions_started ON executions (started_at)",
  // The condition of a send: what its check answered, and the runs it held back.
  "ALTER TABLE executions ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE executions ADD COLUMN condition_status_code INTEGER",
  "ALTER TABLE executions ADD COLUMN condition TEXT",
  // A send with several requests: which of them each attempt was of.
  "ALTER TABLE executions ADD COLUMN request INTEGER NOT NULL DEFAULT 0",
];

export function openIndex(databases: Databases): Database {
  return databases.open("index", INDEX_MIGRATIONS);
}

/** The database of one send. Its name is a hash because an id may be longer than a database name. */
export async function sendDb(ctx: Ctx, id: string): Promise<Database> {
  return ctx.databases.open(`send-${await sha256(id)}`, SEND_MIGRATIONS);
}

/** A condition as it was first written: one rule, said by `when` ("change", "status" or "body") and the fields of each. */
type FirstCondition = Pick<Condition, "url" | "method" | "headers" | "body"> & { when: string; status?: number | null; expect?: string | null; match?: string | null; path?: string | null };
const FIRST_IS: Record<string, Is> = { equals: "equal", not_equals: "not_equal", contains: "contains", not_contains: "not_contains", greater: "above", less: "below" };

/**
 * A send whose condition was written in that first shape, with the same condition as the answer it expects.
 * `{{condition}}` in its delivery was what the rule looked at: it becomes that piece's name. What it had
 * seen of the answer is dropped: the next one sets what `changed` compares with.
 */
export function renewed(state: State): State {
  const old = state.spec.condition as unknown as FirstCondition | null | undefined;
  if (!old || typeof old.when !== "string") return state;
  const field = old.path ?? null;
  const expect: Condition["expect"] = { status: null, headers: [], body: [] };
  if (old.when === "status") expect.status = { min: old.status ?? 200, max: old.status ?? 200 };
  else if (old.when === "change") expect.body = [{ field, is: "changed", value: null }];
  else {
    // Only a 2xx answer had its body compared.
    expect.status = { min: 200, max: 299 };
    expect.body = [{ field, is: FIRST_IS[old.match ?? "equals"] ?? "equal", value: old.expect ?? "" }];
  }
  const piece = `{{condition.${field === null || old.when === "status" ? "body" : `body.${field}`}}}`;
  const named = (text: string) => text.replaceAll("{{condition}}", piece);
  const { spec } = state; // a send from that time has one request
  return {
    ...state,
    spec: {
      ...spec,
      headers: Object.fromEntries(Object.entries(spec.headers).map(([name, text]) => [name, named(text)])),
      body: spec.body === null ? null : named(spec.body),
      condition: { url: old.url, method: old.method, headers: old.headers, body: old.body, on: "match", expect },
    },
    seen: null,
    values: null,
  };
}

export async function loadState(db: Database): Promise<State | null> {
  const [row] = await db.query<{ data: string }>("SELECT data FROM send WHERE one = 1");
  return row ? renewed(JSON.parse(row.data) as State) : null;
}

/** The index row of a state, in the order of the columns after `id`. */
const indexValues = (state: State) =>
  [
    state.spec.url, state.spec.method, state.status, state.next_run, state.spec.recurrence !== null,
    state.spec.recurrence?.every ?? null, state.spec.recurrence?.unit ?? null, state.finished_at, state.last_status_code,
    state.spec.comment ?? "", 1 + (state.spec.more?.length ?? 0),
  ] as const;

/** Adds the send to the index. False when the id is already there. */
export async function insertIndex(ctx: Ctx, state: State): Promise<boolean> {
  const rows = await ctx.index.query(
    `INSERT OR IGNORE INTO sends (id, url, method, status, next_run, recurring, every, unit, finished_at, last_status_code, comment, requests, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    state.id, ...indexValues(state), state.created_by, state.created_at,
  );
  return rows.length > 0;
}

/** Saves the state in the send's own database, then shows it in the index. An index that fails is caught up later. */
export async function save(ctx: Ctx, db: Database, state: State): Promise<void> {
  const write = () => db.query("INSERT OR REPLACE INTO send (one, data) VALUES (1, ?)", JSON.stringify(state));
  await write();
  try {
    await ctx.index.query(
      "UPDATE sends SET url = ?, method = ?, status = ?, next_run = ?, recurring = ?, every = ?, unit = ?, finished_at = ?, last_status_code = ?, comment = ?, requests = ? WHERE id = ?",
      ...indexValues(state), state.id,
    );
    if (!state.stale) return;
    state.stale = false;
  } catch (error) {
    console.error(`Could not update the index for "${state.id}":`, error);
    if (state.stale) return;
    state.stale = true;
  }
  await write();
}

/** Records the attempts made together, one per request, and drops the ones older than 30 days. */
export async function record(db: Database, ...executions: Execution[]): Promise<void> {
  const [first] = executions;
  if (!first) return;
  await db.batch([
    ...executions.map((execution): [string, ...SqlParam[]] => [
      `INSERT INTO executions (run, request, attempt, scheduled_at, started_at, duration_ms, status_code, error, response_body, skipped, condition_status_code, condition)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      execution.run, execution.request, execution.attempt, execution.scheduled_at, execution.started_at, execution.duration_ms,
      execution.status_code, execution.error, execution.response_body, execution.skipped, execution.condition_status_code, execution.condition,
    ]),
    ["DELETE FROM executions WHERE started_at < ?", first.started_at - RETENTION_MS],
  ]);
}

/** Erases a send everywhere. The index goes first: if it fails, the send is still whole. */
export async function erase(ctx: Ctx, db: Database, id: string): Promise<void> {
  await ctx.index.query("DELETE FROM sends WHERE id = ?", id);
  await db.destroy();
}

const masked = (headers: Record<string, string>) => Object.fromEntries(Object.keys(headers).map((name) => [name, MASK]));

/**
 * A send as the API shows it. Header values are never shown. `url`, `method`, `headers` and
 * `body` are always there, for whoever reads only them: of a send with several requests,
 * they are the first, and `requests` has them all.
 */
export function view(state: State) {
  const condition = state.spec.condition ?? null;
  return {
    id: state.id,
    url: state.spec.url,
    method: state.spec.method,
    headers: masked(state.spec.headers),
    body: state.spec.body,
    requests: state.spec.more?.length ? targets(state.spec).map((one) => ({ ...one, headers: masked(one.headers) })) : null,
    time: seconds(state.anchor),
    recurrence: state.spec.recurrence,
    timeout: state.spec.timeout,
    retry: state.spec.retry,
    on_failure_url: state.spec.on_failure_url,
    comment: state.spec.comment ?? "",
    condition: condition?.expect ? { ...condition, headers: masked(condition.headers) } : null,
    status: state.status,
    next_run: seconds(state.next_run),
    run: state.run,
    attempt: state.attempt,
    runs_done: state.runs_done,
    created_by: state.created_by,
    created_at: seconds(state.created_at),
    finished_at: seconds(state.finished_at),
    last_status_code: state.last_status_code,
  };
}
