import type { App, Tests } from "../deps/testing.ts";
import { canOf, SCHEMA } from "./chancela.ts";
import { renewed, type State } from "./store.ts";
import { checkSpec, publicHttps } from "./validate.ts";

// Nothing here reaches the network. Every test answers the app's outbound calls with
// two stand-ins: Chancela (who is who) and the destination of the sends. Alarms ring
// only when a test says so (`app.runAlarms`), at the time the test chooses.
// All addresses, keys and tokens are made up.

const CHANCELA = "https://chancela.exemplo.com";
const KEY = "chk_madeupmadeupmadeupmadeupmadeupmadeupmade";
const secrets = { CHANCELA_URL: `${CHANCELA}/`, CHANCELA_API_KEY: KEY };
const ANA = "cht_ana0000000000000000000000000000"; // administrator of Chancela
const BIA = "cht_bia0000000000000000000000000000"; // readAll
const CAIO = "cht_caio000000000000000000000000000"; // writeAll (a service account)
const DAVI = "cht_davi000000000000000000000000000"; // signed in, no permission
const ROOT = "cht_root000000000000000000000000000"; // root of Chancela
const ODD = "cht_odd0000000000000000000000000000"; // values that look like a permission and are not
const COOKIE = "session-token-for-ana-0000000";
const USERS: Record<string, { email: string; admin: boolean; root: boolean; props: Json }> = {
  [ANA]: { email: "ana@exemplo.com", admin: true, root: false, props: {} },
  [BIA]: { email: "bia@exemplo.com", admin: false, root: false, props: { readAll: true, writeAll: false } },
  [CAIO]: { email: "servico@exemplo.com", admin: false, root: false, props: { readAll: false, writeAll: true } },
  [DAVI]: { email: "davi@exemplo.com", admin: false, root: false, props: { readAll: false, writeAll: false } },
  [ROOT]: { email: "root@exemplo.com", admin: false, root: true, props: {} },
  [ODD]: { email: "eva@exemplo.com", admin: false, root: false, props: { role: "administrador", readAll: "true", writeAll: 1, "edge-send.editAll": true } },
};
const DEST = "https://app-de-envio.com.br/send/";
const HOOK = "https://app-de-envio.com.br/falhas/";
const CHECK = "https://repositorio.exemplo.com/versao";
// The destinations of a send with several requests.
const BUILD = "https://ci.exemplo.com/build";
const DEPLOY = "https://ci.exemplo.com/deploy";
const DOCS = "https://docs.exemplo.com/publicar";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

type Json = Record<string, any>;
type Hit = { url: string; method: string; headers: Record<string, string>; body: string };
type World = { hits: Hit[]; hooks: Json[]; answers: number[]; answersOf: Record<string, number[]>; checks: Hit[]; checkAnswers: [number, string][]; chancelaCalls: number; chancelaDown: boolean; schemas: Json[]; schemaDown: boolean };

const newWorld = (): World => ({ hits: [], hooks: [], answers: [], answersOf: {}, checks: [], checkAnswers: [], chancelaCalls: 0, chancelaDown: false, schemas: [], schemaDown: false });

/** Answers every outbound call of the app. The destination answers 200 unless `answers` says otherwise, one entry per request, or `answersOf` does for its address. */
function outside(world: World) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    if (url.origin === CHANCELA) {
      world.chancelaCalls++;
      if (request.headers.get("Authorization") !== `Bearer ${KEY}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
      if (world.chancelaDown) return new Response("bad gateway", { status: 502 });
      if (request.method === "PUT" && url.pathname === "/api/v1/schema") {
        world.schemas.push(JSON.parse(body) as Json);
        return world.schemaDown ? Response.json({ error: { code: "invalid_schema" } }, { status: 422 }) : Response.json({ schema: JSON.parse(body) as Json, version: 1 });
      }
      const token = (JSON.parse(body) as Json).token as string | null;
      if (url.pathname === "/api/v1/tokens/resolve") {
        const user = USERS[token ?? ""];
        return Response.json(user ? { valid: true, ...user } : { valid: false });
      }
      if (url.pathname === "/api/v1/sessions/resolve") {
        const login = `${CHANCELA}/auth/app/start?app=app_send`;
        return Response.json(token === COOKIE ? { valid: true, ...USERS[ANA], next: null } : { valid: false, next: login, login_url: login });
      }
      return Response.json({ error: { code: "not_found" } }, { status: 404 });
    }
    if (request.url === HOOK) {
      world.hooks.push(JSON.parse(body) as Json);
      return new Response(null, { status: 204 });
    }
    // The address a condition asks: answers what the test queued, and the last of it from then on. Status 0 answers too late for a send with a timeout of 1 second.
    if (request.url === CHECK) {
      world.checks.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers), body });
      const [status, text] = world.checkAnswers.length > 1 ? world.checkAnswers.shift()! : (world.checkAnswers[0] ?? [200, ""]);
      if (status === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
      return new Response(text, { status: status || 200 });
    }
    world.hits.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers), body });
    const answer = world.answersOf[request.url]?.shift() ?? world.answers.shift() ?? 200;
    return new Response(`answer ${answer}`, { status: answer });
  };
}

export default function ({ test, assert }: Tests) {
  /** A test with the two stand-ins. */
  const scene = (name: string, run: (app: App, world: World) => Promise<void>) => {
    const world = newWorld();
    test(name, { secrets, http: outside(world) }, (app) => run(app, world));
  };
  const call = async (app: App, method: string, path: string, body?: unknown, token: string | null = ANA) => {
    const response = await app.fetch(path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (response.status === 204 ? null : await response.json().catch(() => null)) as Json };
  };
  const create = (app: App, send: Json, token = ANA) => call(app, "POST", "/sends", { url: DEST, ...send }, token);
  const get = async (app: App, id: string) => (await call(app, "GET", `/sends/${id}`)).data;
  const executions = async (app: App, id: string) => ((await call(app, "GET", `/sends/${id}/executions`)).data.executions as Json[]).reverse();
  const ids = (list: Json) => (list.sends as Json[]).map((send) => send.id);
  /** A whole second a little ahead of the clock, as the API's Unix time. */
  const soon = (ms = HOUR) => Math.floor((Date.now() + ms) / 1000);

  // First on purpose: the schema is sent once per instance of the server, and the instance is this whole file.
  scene("the app sends its own schema before its first question, and a failure there does not stop the sign-in", async (app, world) => {
    world.schemaDown = true;
    assert.equal((await call(app, "GET", "/me")).status, 200, "signs in although the schema was refused");
    assert.equal((await call(app, "GET", "/me")).status, 200);
    assert.equal(world.schemas.length, 2, "a refused schema is tried again");
    world.schemaDown = false;
    assert.equal((await call(app, "GET", "/me")).status, 200);
    assert.equal((await call(app, "GET", "/me")).status, 200);
    assert.equal(world.schemas.length, 3, "an accepted one is not sent again");
    assert.equal(world.schemas[2], JSON.parse(JSON.stringify(SCHEMA)));
    assert.equal(Object.keys(world.schemas[2]!.properties as Json), ["readAll", "writeAll"]);
  });

  test("the contract: defaults, limits and which addresses a send may call", () => {
    const ok = checkSpec({ url: DEST });
    assert("spec" in ok);
    if ("spec" in ok) {
      assert.equal(ok.spec, { url: DEST, method: "POST", headers: {}, body: null, more: null, time: null, recurrence: null, timeout: 30, retry: { max_trys: 1, delay: 30, backoff: "fixed" }, on_failure_url: null, comment: "", condition: null });
    }
    for (const url of ["http://exemplo.com/", "https://localhost/", "https://127.0.0.1/", "https://10.0.0.8/x", "https://192.168.1.1/", "https://172.20.0.1/", "https://169.254.169.254/latest", "https://[::1]/", "https://[fd00::1]/", "https://intranet/", "https://api.internal/", "https://user:pass@exemplo.com/", "ftp://exemplo.com", "exemplo.com", "https://0x7f.1/"]) {
      assert.equal(publicHttps(url), null, `refuses ${url}`);
    }
    assert.equal(publicHttps("https://8.8.8.8/x"), "https://8.8.8.8/x");
    assert.equal(publicHttps("https://[2606:4700::1111]/"), "https://[2606:4700::1111]/");

    const bad = checkSpec({
      url: "https://localhost/", method: "TRACE", headers: { "X-Edge-Send-Id": "x", "bad name": "y" }, body: "x".repeat(64 * 1024 + 1), time: 1798761600000,
      recurrence: { every: 0, unit: "months" }, timeout: 0, retry: { max_trys: 0, delay: 0, backoff: "linear" }, on_failure_url: "http://x.com", extra: 1,
    });
    assert.equal("fields" in bad ? Object.keys(bad.fields).sort() : [], ["body", "extra", "headers", "method", "on_failure_url", "recurrence.every", "recurrence.unit", "retry.backoff", "retry.delay", "retry.max_trys", "time", "timeout", "url"]);
    assert("fields" in checkSpec({ url: DEST, method: "GET", body: "x" }), "a GET takes no body");
  });

  test("only Chancela's administrators, its root and the two props give access, and only the boolean true grants", () => {
    const all = { edit: true }, reading = { edit: false };
    for (const props of [{}, { readAll: false, writeAll: false }]) {
      assert.equal([canOf({ admin: true, root: false, props }), canOf({ admin: false, root: true, props })], [all, all], "administrator or root: everything, whatever the props");
    }
    const props = (value: unknown) => canOf({ admin: false, root: false, props: value });
    assert.equal(props({ writeAll: true }), all);
    assert.equal(props({ writeAll: true, readAll: false }), all, "writeAll includes reading");
    assert.equal(props({ readAll: true }), reading);
    for (const none of [
      {}, null, "writeAll", ["writeAll"], { readAll: false }, { readAll: "true" }, { writeAll: "true" }, { writeAll: 1 }, { readAll: null }, { readall: true }, { "edge-send.writeAll": true }, { "edge-send": { writeAll: true } },
      { role: "administrador" }, { role: "admin", "edge-send.readAll": true, "edge-send.editAll": true }, { admin: true }, { root: true },
    ]) assert.equal(props(none), null, JSON.stringify(none));
    for (const answer of [null, {}, "admin", { admin: "true" }, { root: 1 }, { admin: 1, root: "true", props: {} }]) assert.equal(canOf(answer), null, JSON.stringify(answer));
  });

  scene("every route asks Chancela who is calling", async (app, world) => {
    assert.equal((await call(app, "GET", "/sends", undefined, null)).status, 401);
    assert.equal((await call(app, "GET", "/sends", undefined, "cht_unknown0000000000000000000000")).status, 401);
    assert.equal((await call(app, "GET", "/sends", undefined, "not-a-token")).status, 401);
    assert.equal((await call(app, "GET", "/sends", undefined, DAVI)).data.error.code, "no_access");
    assert.equal((await call(app, "GET", "/sends", undefined, BIA)).status, 200);
    assert.equal((await create(app, { id: "a" }, BIA)).data.error.code, "forbidden");
    for (const [method, path] of [["PATCH", "/sends/a"], ["DELETE", "/sends/a"], ["POST", "/sends/a/pause"], ["POST", "/sends/a/resume"]]) {
      assert.equal((await call(app, method!, path!, method === "PATCH" ? {} : undefined, BIA)).status, 403, `${method} ${path} needs edit`);
    }
    const made = await create(app, { id: "a" }, CAIO);
    assert.equal([made.status, made.data.created_by], [201, "servico@exemplo.com"]);
    assert.equal((await call(app, "GET", "/me", undefined, BIA)).data, { email: "bia@exemplo.com", admin: false, username: "bia", can: { edit: false } });

    assert.equal((await call(app, "GET", "/me")).data, { email: "ana@exemplo.com", admin: true, username: "ana", can: { edit: true } });
    assert.equal((await call(app, "GET", "/me", undefined, ROOT)).data, { email: "root@exemplo.com", admin: true, username: "root", can: { edit: true } });
    for (const [id, token] of [["b", ANA], ["c", ROOT]] as const) assert.equal((await create(app, { id }, token)).status, 201);
    for (const token of [DAVI, ODD]) {
      for (const [method, path] of [["GET", "/me"], ["GET", "/sends"], ["GET", "/sends/a"], ["GET", "/sends/a/executions"], ["POST", "/sends"], ["PATCH", "/sends/a"], ["DELETE", "/sends/a"]] as const) {
        const denied = await call(app, method, path, method === "POST" ? { url: DEST } : method === "PATCH" ? {} : undefined, token);
        assert.equal([denied.status, denied.data.error.code], [403, "no_access"], `${method} ${path}`);
        assert(/readAll.*writeAll.*administrador do Chancela/.test(denied.data.error.message), "says what is missing and who grants it");
      }
    }
    assert((await create(app, { id: "x" }, BIA)).data.error.message.includes("writeAll"));

    // The panel: the cookie from Chancela's sign-in opens the same routes, but a change must come from the app's own page.
    const cookie = { Cookie: `chancela_app_session=${COOKIE}` };
    assert.equal((await app.fetch("/sends", { headers: cookie })).status, 200);
    assert.equal((await app.fetch("/sends/a/pause", { method: "POST", headers: { ...cookie, Origin: "https://evil.example" } })).status, 403);
    assert.equal((await app.fetch("/sends/a/pause", { method: "POST", headers: cookie })).status, 200);
    for (const Authorization of ["Basic YTpi", "Bearer cht_unknown0000000000000000000000", "Bearer x"]) {
      assert.equal((await app.fetch("/sends", { headers: { ...cookie, Authorization } })).status, 401, "a bad Authorization is never saved by a good cookie");
    }

    // Chancela out of reach: 503, never "not signed in" nor "no permission".
    world.chancelaDown = true;
    assert.equal([(await call(app, "GET", "/sends")).status, (await call(app, "GET", "/sends")).data.error.code], [503, "chancela_unavailable"]);
    assert.equal((await app.fetch("/sends", { headers: cookie })).status, 503);
    assert.equal((await app.fetch("/", { headers: cookie })).status, 503);
    world.chancelaDown = false;
    assert(world.chancelaCalls >= 10, "no answer from Chancela is reused");
  });

  test("without the secrets the API says it is not configured", async (app) => {
    const response = await app.fetch("/sends", { headers: { Authorization: `Bearer ${ANA}` } });
    assert.equal([response.status, ((await response.json()) as Json).error.code], [503, "chancela_not_configured"]);
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    assert((await page.text()).includes("CHANCELA_API_KEY"));
  });

  scene("the front page signs in through Chancela and then serves the panel", async (app) => {
    const anonymous = await app.fetch("/");
    assert.equal(anonymous.status, 302);
    assert((anonymous.headers.get("Location") ?? "").startsWith(`${CHANCELA}/auth/app/start`));
    const panel = await app.fetch("/", { headers: { Cookie: `chancela_app_session=${COOKIE}` } });
    assert.equal(panel.status, 200);
    assert((await panel.text()).includes("/assets/app.js"));
    assert((panel.headers.get("Content-Security-Policy") ?? "").includes("default-src 'self'"));
  });

  scene("a send is registered once, delivered at its time and kept as history", async (app, world) => {
    const send = { id: "mensagem-caso-3", headers: { Authorization: "Bearer segredo-do-destino" }, body: '{"mensagem":"o seu processo teve um novo andamento"}', time: soon() };
    const made = await create(app, send);
    assert.equal(made.status, 201);
    assert.equal([made.data.status, made.data.next_run, made.data.method, made.data.headers], ["agendado", send.time, "POST", { Authorization: "********" }]);
    const again = await create(app, send);
    assert.equal([again.status, again.data.error.code], [409, "conflict"]);

    await app.runAlarms(send.time * 1000 - 1);
    assert.equal(world.hits.length, 0, "nothing is sent before its time");
    await app.runAlarms(send.time * 1000);
    assert.equal(world.hits.length, 1);
    const [hit] = world.hits;
    assert.equal([hit!.url, hit!.method, hit!.body, hit!.headers.authorization], [DEST, "POST", send.body, "Bearer segredo-do-destino"]);
    assert.equal([hit!.headers["x-edge-send-id"], hit!.headers["x-edge-send-run"], hit!.headers["x-edge-send-request"], hit!.headers["x-edge-send-attempt"]], [send.id, "0", "0", "1"]);
    assert.equal(made.data.requests, null, "a send with one request has no list");

    const after = await get(app, send.id);
    assert.equal([after.status, after.next_run, after.last_status_code, after.finished_at], ["concluido", null, 200, send.time]);
    assert(!JSON.stringify(after).includes("segredo-do-destino"), "a header's value never comes back");
    const [row] = await executions(app, send.id);
    assert.equal(
      { ...row, duration_ms: 0 },
      { send_id: send.id, run: 0, request: 0, attempt: 1, scheduled_at: send.time, started_at: send.time, duration_ms: 0, status_code: 200, error: null, response_body: "answer 200", skipped: false, condition_status_code: null, condition: null },
    );
    const [listed] = (await call(app, "GET", "/sends")).data.sends as Json[];
    assert.equal([listed!.id, listed!.status, listed!.last_status_code, listed!.recurrence, "headers" in listed!], [send.id, "concluido", 200, null, false]);

    await app.runAlarms(send.time * 1000 + 365 * DAY);
    assert.equal(world.hits.length, 1, "a finished send is never sent again");
  });

  scene("a send without a time goes out right away", async (app, world) => {
    await create(app, { id: "agora", method: "GET" });
    await app.runAlarms(Date.now() + 1000);
    assert.equal([world.hits.length, world.hits[0]!.method], [1, "GET"]);
  });

  scene("a failure is tried again, waiting twice as long each time when the backoff is exponential", async (app, world) => {
    world.answers = [500, 404, 200];
    const time = soon();
    await create(app, { id: "teimoso", time, retry: { max_trys: 3, delay: 30, backoff: "exponential" }, on_failure_url: HOOK });
    await app.runAlarms(time * 1000);
    let send = await get(app, "teimoso");
    assert.equal([send.status, send.attempt, send.last_status_code], ["agendado", 1, 500]);
    assert(send.next_run >= time + 30 && send.next_run <= time + 32, "30 seconds after the first failure");
    await app.runAlarms(send.next_run * 1000 + 999);
    const second = (await get(app, "teimoso")).next_run as number;
    assert(second >= send.next_run + 60 && second <= send.next_run + 63, "then 60 seconds");
    await app.runAlarms(second * 1000 + 999);
    send = await get(app, "teimoso");
    assert.equal([send.status, send.last_status_code], ["concluido", 200]);
    assert.equal(world.hits.map((hit) => hit.headers["x-edge-send-attempt"]), ["1", "2", "3"]);
    const history = await executions(app, "teimoso");
    assert.equal(history.map((row) => [row.attempt, row.status_code, row.error]), [[1, 500, null], [2, 404, null], [3, 200, null]]);
    assert.equal(world.hooks, [], "the failure address is not called when a retry succeeds");
  });

  scene("when the attempts run out the send fails and the failure address is told once", async (app, world) => {
    world.answers = [503, 302];
    const time = soon();
    await create(app, { id: "falha", time, retry: { max_trys: 2, delay: 10 }, on_failure_url: HOOK });
    await app.runAlarms(time * 1000 + DAY);
    const send = await get(app, "falha");
    assert.equal([send.status, send.last_status_code, world.hits.length], ["falho", 302, 2], "a redirect is a failure too");
    assert.equal(world.hooks.length, 1);
    assert.equal([world.hooks[0]!.id, world.hooks[0]!.attempts, world.hooks[0]!.last_status_code, world.hooks[0]!.failed_at], ["falha", 2, 302, send.finished_at]);
  });

  scene("a recurring send repeats on its grid until it has made its runs", async (app, world) => {
    const time = soon();
    const made = await create(app, { id: "a-cada-2h", time, recurrence: { every: 2, unit: "hours", max_runs: 3 } });
    assert.equal(made.data.recurrence, { every: 2, unit: "hours", end_time: null, max_runs: 3 });
    await app.runAlarms(time * 1000);
    let send = await get(app, "a-cada-2h");
    assert.equal([send.status, send.run, send.next_run, send.runs_done], ["agendado", 1, time + 7200, 1]);
    await app.runAlarms(time * 1000 + 2 * HOUR - 1);
    assert.equal(world.hits.length, 1);
    await app.runAlarms(time * 1000 + 100 * HOUR);
    send = await get(app, "a-cada-2h");
    assert.equal([send.status, send.runs_done, send.finished_at >= time + 14400], ["concluido", 3, true]);
    assert.equal(world.hits.map((hit) => hit.headers["x-edge-send-run"]), ["0", "1", "2"]);
    assert.equal((await executions(app, "a-cada-2h")).map((row) => row.scheduled_at), [time, time + 7200, time + 14400]);
  });

  scene("a recurring send stops at its end time", async (app, world) => {
    const time = soon();
    await create(app, { id: "ate", time, recurrence: { every: 1, unit: "days", end_time: time + 2 * 86400 + 5 } });
    await app.runAlarms(time * 1000 + 30 * DAY);
    assert.equal([world.hits.length, (await get(app, "ate")).status], [3, "concluido"]);
    const late = await create(app, { id: "tarde", time: soon(-10 * DAY), recurrence: { every: 1, unit: "days", end_time: soon(-DAY) } });
    assert.equal([late.status, Object.keys(late.data.error.fields)], [400, ["recurrence.end_time"]]);
  });

  scene("a failed run of a recurring send does not stop it, and a retry never runs over the next run", async (app, world) => {
    world.answers = [500, 500, 200];
    const time = soon();
    await create(app, { id: "minuto", time, recurrence: { every: 1, unit: "minutes" }, retry: { max_trys: 5, delay: 45 }, on_failure_url: HOOK });
    await app.runAlarms(time * 1000 + 50_000); // run 0 fails at :00 and again at :45; the next retry would be at 1:30, after run 1
    let send = await get(app, "minuto");
    assert.equal([send.status, send.run, send.next_run, world.hooks.length], ["agendado", 1, time + 60, 1]);
    assert.equal(world.hooks[0]!.attempts, 2);
    await app.runAlarms(time * 1000 + 60_000);
    send = await get(app, "minuto");
    assert.equal([send.run, send.last_status_code], [2, 200]);
    assert.equal((await executions(app, "minuto")).map((row) => [row.run, row.attempt, row.status_code]), [[0, 1, 500], [0, 2, 500], [1, 1, 200]]);
  });

  scene("pausing stops the alarm, and resuming picks the next time on the grid without making up for the pause", async (app, world) => {
    const time = soon(-90 * MIN - 5000); // registered late: the grid started an hour and a half ago
    const made = await create(app, { id: "pausa", time, recurrence: { every: 1, unit: "hours" } });
    assert.equal([made.data.run, made.data.next_run], [2, time + 7200], "past runs are skipped");
    const paused = (await call(app, "POST", "/sends/pausa/pause")).data;
    assert.equal([paused.status, paused.next_run], ["pausado", null]);
    await app.runAlarms(Date.now() + 10 * DAY);
    assert.equal(world.hits.length, 0);
    assert.equal((await call(app, "POST", "/sends/pausa/pause")).status, 200, "pausing twice is the same as once");

    const resumed = (await call(app, "POST", "/sends/pausa/resume")).data;
    assert.equal([resumed.status, resumed.run, resumed.next_run], ["agendado", 2, time + 7200]);
    assert.equal((await call(app, "POST", "/sends/pausa/resume")).data.error.code, "invalid_state");
    await app.runAlarms((time + 7200) * 1000);
    assert.equal(world.hits.map((hit) => hit.headers["x-edge-send-run"]), ["2"]);

    // A paused send that does not repeat goes out when resumed, if its time has passed.
    await create(app, { id: "unico", time: soon(MIN) });
    await call(app, "POST", "/sends/unico/pause");
    await app.runAlarms(Date.now() + HOUR);
    assert.equal(world.hits.length, 1);
    assert.equal((await call(app, "POST", "/sends/unico/resume")).data.status, "agendado");
    await app.runAlarms(Date.now() + HOUR);
    assert.equal((await get(app, "unico")).status, "concluido");
  });

  scene("editing changes the request and its schedule, only while it waits", async (app, world) => {
    const time = soon();
    await create(app, { id: "edita", time, headers: { Authorization: "Bearer um", "X-Tenant": "a" }, body: "antes" });
    const other = "https://outro-destino.com.br/hook";
    const later = time + 3600;
    const patched = await call(app, "PATCH", "/sends/edita", { url: other, body: "depois", time: later, headers: { Authorization: "********", "X-Novo": "b" } });
    assert.equal([patched.status, patched.data.url, patched.data.next_run, Object.keys(patched.data.headers)], [200, other, later, ["Authorization", "X-Novo"]]);
    assert.equal((await call(app, "PATCH", "/sends/edita", { headers: { "X-Outro": "********" } })).status, 400, "a mask needs a stored value behind it");
    assert.equal((await call(app, "PATCH", "/sends/edita", { timeout: 9999 })).data.error.fields.timeout !== undefined, true);
    assert.equal((await call(app, "PATCH", "/sends/edita", { id: "outro" })).status, 400);
    assert.equal(ids((await call(app, "GET", "/sends?q=outro-destino")).data), ["edita"], "the search follows the new address");

    // The comment says what the id is: it is kept, edited alone, listed and found by the search.
    assert.equal((await create(app, { id: "comentado", time: soon(), comment: "  Fecha o caixa do dia  " })).data.comment, "Fecha o caixa do dia");
    assert.equal((await get(app, "edita")).comment, "", "a send without a comment has an empty one");
    assert.equal(ids((await call(app, "GET", "/sends?q=caixa")).data), ["comentado"]);
    assert.equal((await call(app, "PATCH", "/sends/comentado", { comment: "Confere o estoque" })).data.comment, "Confere o estoque");
    assert.equal(ids((await call(app, "GET", "/sends?q=estoque")).data), ["comentado"], "the search follows the new comment");
    assert.equal(ids((await call(app, "GET", "/sends?q=caixa")).data), []);
    assert.equal(((await call(app, "GET", "/sends?q=estoque")).data.sends as Json[])[0].comment, "Confere o estoque");
    assert.equal((await call(app, "PATCH", "/sends/comentado", { comment: "x".repeat(501) })).data.error.fields.comment !== undefined, true);
    assert.equal((await call(app, "PATCH", "/sends/comentado", { comment: 3 })).status, 400);
    await call(app, "DELETE", "/sends/comentado");

    await app.runAlarms(time * 1000 + 10);
    assert.equal(world.hits.length, 0, "the old time no longer counts");
    await app.runAlarms(later * 1000);
    const [hit] = world.hits;
    assert.equal([hit!.url, hit!.body, hit!.headers.authorization, hit!.headers["x-novo"], hit!.headers["x-tenant"]], [other, "depois", "Bearer um", "b", undefined]);
    assert.equal((await call(app, "PATCH", "/sends/edita", { body: "tarde demais" })).data.error.code, "invalid_state");
    assert.equal((await call(app, "PATCH", "/sends/nao-existe", {})).status, 404);
  });

  scene("deleting removes the send, its alarm and its history", async (app, world) => {
    const time = soon();
    await create(app, { id: "some", time, recurrence: { every: 1, unit: "hours" } });
    await app.runAlarms(time * 1000);
    assert.equal((await call(app, "DELETE", "/sends/some")).status, 204);
    assert.equal((await call(app, "GET", "/sends/some")).status, 404);
    assert.equal((await call(app, "GET", "/sends/some/executions")).status, 404);
    assert.equal((await call(app, "DELETE", "/sends/some")).status, 404);
    assert.equal((await call(app, "GET", "/sends")).data.sends, []);
    await app.runAlarms(time * 1000 + 10 * DAY);
    assert.equal(world.hits.length, 1);
    assert.equal((await create(app, { id: "some" })).status, 201, "the id is free again");
    assert.equal(await executions(app, "some"), [], "and starts with no history");
  });

  scene("a finished send deletes itself 30 days later; one that is waiting never does", async (app) => {
    const time = soon();
    await create(app, { id: "feito", time });
    await create(app, { id: "parado", time });
    await call(app, "POST", "/sends/parado/pause");
    await app.runAlarms(time * 1000);
    await app.runAlarms(time * 1000 + 30 * DAY - 1000);
    assert.equal((await get(app, "feito")).status, "concluido");
    await app.runAlarms(time * 1000 + 30 * DAY + 5000);
    assert.equal((await call(app, "GET", "/sends/feito")).status, 404);
    assert.equal(ids((await call(app, "GET", "/sends")).data), ["parado"]);
  });

  scene("the list searches by a piece of the id or the address, filters, and pages without counting", async (app) => {
    const time = soon();
    await create(app, { id: "cobranca-1", url: "https://app-de-envio.com.br/a", time });
    await create(app, { id: "cobranca-2", url: "https://faturas.exemplo.com/b", time, recurrence: { every: 1, unit: "weeks" } });
    await create(app, { id: "aviso_3", url: "https://faturas.exemplo.com/c", time });
    await create(app, { id: "ab", url: "https://outro.exemplo.org/d", time });
    await call(app, "POST", "/sends/aviso_3/pause");
    const list = async (query: string) => ids((await call(app, "GET", `/sends?${query}`)).data);

    assert.equal(await list(""), ["ab", "aviso_3", "cobranca-2", "cobranca-1"], "newest first");
    assert.equal(await list("q=envio"), ["cobranca-1"]);
    assert.equal(await list("q=FATURAS"), ["aviso_3", "cobranca-2"]);
    assert.equal(await list("q=branca-"), ["cobranca-2", "cobranca-1"]);
    assert.equal(await list("q=ab"), ["ab"], "two letters: ids that start with them");
    assert.equal(await list("q=a"), ["ab", "aviso_3"]);
    assert.equal(await list(`q=${encodeURIComponent('"x" OR id:*')}`), [], "the search text is never read as a query");
    assert.equal(await list("status=pausado"), ["aviso_3"]);
    assert.equal(await list("recurring=true"), ["cobranca-2"]);
    assert.equal(await list("recurring=false&status=agendado&q=exemplo"), ["ab"]);
    assert.equal((await call(app, "GET", "/sends?status=x")).status, 400);
    assert.equal((await call(app, "GET", "/sends?limit=0")).status, 400);
    assert.equal((await call(app, "GET", "/sends?cursor=x")).status, 400);

    const first = (await call(app, "GET", "/sends?limit=3")).data;
    assert.equal([ids(first), typeof first.next_cursor], [["ab", "aviso_3", "cobranca-2"], "string"]);
    const second = (await call(app, "GET", `/sends?limit=3&cursor=${first.next_cursor}`)).data;
    assert.equal([ids(second), second.next_cursor], [["cobranca-1"], null]);
  });

  scene("the history pages from the newest attempt back", async (app, world) => {
    world.answers = [500, 500, 500, 500];
    const time = soon();
    await create(app, { id: "longo", time, retry: { max_trys: 5, delay: 1 } });
    await app.runAlarms(time * 1000 + HOUR);
    const first = (await call(app, "GET", "/sends/longo/executions?limit=2")).data;
    assert.equal((first.executions as Json[]).map((row) => row.attempt), [5, 4]);
    const second = (await call(app, "GET", `/sends/longo/executions?limit=2&cursor=${first.next_cursor}`)).data;
    assert.equal((second.executions as Json[]).map((row) => row.attempt), [3, 2]);
    const third = (await call(app, "GET", `/sends/longo/executions?limit=2&cursor=${second.next_cursor}`)).data;
    assert.equal([(third.executions as Json[]).map((row) => row.attempt), third.next_cursor], [[1], null]);
  });

  scene("credentials are set once, never shown, and swapped into headers and body at each delivery", async (app, world) => {
    const put = (name: string, value: unknown, token = ANA) => call(app, "PUT", `/credentials/${name}`, { value }, token);
    const send = { id: "com-credencial", time: soon(), headers: { Authorization: "Bearer {{TOKEN_DO_APP}}", "X-Livre": "{{nao_e_credencial}}" }, body: '{"chave":"{{CHAVE_2}}","token":"{{TOKEN_DO_APP}}"}', recurrence: { every: 1, unit: "hours" } };
    const early = await create(app, send);
    assert.equal([early.status, Object.keys(early.data.error.fields)], [400, ["headers"]], "a send cannot refer to a credential that does not exist");

    assert.equal((await put("TOKEN_DO_APP", "segredo-1")).status, 200);
    assert.equal((await put("CHAVE_2", "k2")).status, 200);
    assert.equal((await put("minuscula", "x")).status, 400);
    assert.equal((await put("SEM_VALOR", "")).status, 400);
    assert.equal((await put("OUTRA", "x", BIA)).status, 403);
    const listed = (await call(app, "GET", "/credentials", undefined, BIA)).data.credentials as Json[];
    assert.equal(listed.map((row) => [row.name, row.updated_by, "value" in row]), [["CHAVE_2", "ana@exemplo.com", false], ["TOKEN_DO_APP", "ana@exemplo.com", false]]);

    assert.equal((await create(app, send)).status, 201);
    const shown = await get(app, send.id);
    assert.equal(shown.body, send.body, "the send keeps the name, not the value");
    await app.runAlarms(send.time * 1000);
    assert.equal([world.hits[0]!.headers.authorization, world.hits[0]!.headers["x-livre"], world.hits[0]!.body], ["Bearer segredo-1", "{{nao_e_credencial}}", '{"chave":"k2","token":"segredo-1"}']);

    await put("TOKEN_DO_APP", "segredo-2");
    await app.runAlarms(send.time * 1000 + HOUR);
    assert.equal(world.hits[1]!.headers.authorization, "Bearer segredo-2", "a replaced value reaches the next delivery");

    assert.equal((await call(app, "DELETE", "/credentials/CHAVE_2")).status, 204);
    assert.equal((await call(app, "DELETE", "/credentials/CHAVE_2")).status, 404);
    await app.runAlarms(send.time * 1000 + 2 * HOUR);
    const last = (await executions(app, send.id)).at(-1)!;
    assert.equal([world.hits.length, last.status_code, String(last.error).includes("CHAVE_2")], [2, null, true], "without the credential nothing is sent, and the history says why");
    assert.equal((await call(app, "PATCH", `/sends/${send.id}`, { body: "{{NAO_EXISTE}}" })).data.error.fields.body !== undefined, true);
    assert(!JSON.stringify([await get(app, send.id), await executions(app, send.id), (await call(app, "GET", "/credentials")).data]).includes("segredo"), "no route returns a value");
  });

  test("the contract of a condition: its request, and the answer it expects, part by part", () => {
    const of = (condition: unknown) => checkSpec({ url: DEST, condition });
    const spec = (condition: unknown) => {
      const checked = of(condition);
      return "spec" in checked ? checked.spec.condition : null;
    };
    const wrong = (condition: unknown) => {
      const checked = of(condition);
      return "fields" in checked ? Object.keys(checked.fields).sort() : [];
    };
    const base = { url: CHECK, method: "GET", headers: {}, body: null, on: "match" };
    assert.equal(spec({ url: CHECK, expect: { status: 200 } }), { ...base, expect: { status: { min: 200, max: 200 }, headers: [], body: [] } }, "one status is a range of one");
    assert.equal(
      spec({ url: CHECK, method: "post", body: "{}", on: "mismatch", expect: {
        status: { min: 200, max: 299 },
        headers: [{ name: "ETag", is: "present" }, { name: "X-Left", is: "above", value: 10 }],
        body: [{ field: "data.state", is: "equal", value: " done " }, { is: "contains", value: "ok" }, { field: "", is: "absent", value: "" }],
      } }),
      { ...base, method: "POST", body: "{}", on: "mismatch", expect: {
        status: { min: 200, max: 299 },
        headers: [{ is: "present", value: null, name: "etag" }, { is: "above", value: "10", name: "x-left" }],
        body: [{ is: "equal", value: " done ", field: "data.state" }, { is: "contains", value: "ok", field: null }, { is: "absent", value: null, field: null }],
      } },
    );
    assert.equal(spec({ url: CHECK, expect: { body: [{ field: "sha", is: "changed" }] } })?.expect, { status: null, headers: [], body: [{ is: "changed", value: null, field: "sha" }] });
    assert.equal(wrong({ on: "sometimes", url: "https://localhost/", headers: { Host: "x" }, extra: 1 }), ["condition.expect", "condition.extra", "condition.headers", "condition.on", "condition.url"]);
    assert.equal(wrong({ url: CHECK, expect: {} }), ["condition.expect"], "something must be expected");
    assert.equal(wrong({ url: CHECK, expect: { headers: [], body: [] } }), ["condition.expect"]);
    assert.equal(wrong({ url: CHECK, body: "x", expect: { status: 200 } }), ["condition.body"], "a GET takes no body");
    assert.equal(wrong("changed"), ["condition"]);
    for (const status of [99, 600, "200", { min: 300, max: 200 }, { min: 200 }, { min: 200, max: 299, step: 1 }]) assert.equal(wrong({ url: CHECK, expect: { status } }), ["condition.expect.status"], JSON.stringify(status));
    assert.equal(wrong({ url: CHECK, expect: { other: 1, headers: { etag: "x" }, body: Array.from({ length: 11 }, () => ({ is: "present" })) } }), ["condition.expect.body", "condition.expect.headers", "condition.expect.other"]);
    assert.equal(wrong({ url: CHECK, expect: {
      headers: [{ name: "e tag", is: "present" }, { is: "present" }, "etag", { name: "etag", is: "equal" }],
      body: [{ field: "a..b", is: "changed" }, { is: "above", value: "dez" }, { is: "like", value: "x" }, { is: "changed", value: "x", path: "a" }],
    } }), [
      "condition.expect.body.0.field", "condition.expect.body.1.value", "condition.expect.body.2.is", "condition.expect.body.3.path", "condition.expect.body.3.value",
      "condition.expect.headers.0.name", "condition.expect.headers.1.name", "condition.expect.headers.2", "condition.expect.headers.3.value",
    ], "each comparison says where it is wrong");
    assert.equal(wrong({ url: CHECK, on: "mismatch", expect: { status: 200, headers: [{ name: "etag", is: "changed" }] } }), ["condition.expect.headers.0.is"], "an alert does not wait for a change");

    // A send stored when a condition was one rule said by `when` is read as the answer it expects, and passes today's contract.
    const first = (condition: Json, body: string) => {
      const state = renewed({ spec: { url: DEST, headers: { "X-V": "v={{condition}}" }, body, condition: { url: CHECK, method: "GET", headers: {}, body: null, status: null, expect: null, match: null, path: null, ...condition } }, seen: "200:abc", value: "x" } as unknown as State);
      assert.equal(spec(state.spec.condition), state.spec.condition, JSON.stringify(condition));
      return [state.spec.condition!.expect, state.spec.headers["X-V"], state.spec.body, state.seen];
    };
    assert.equal(first({ when: "change", path: "sha" }, "{{condition}}"), [{ status: null, headers: [], body: [{ field: "sha", is: "changed", value: null }] }, "v={{condition.body.sha}}", "{{condition.body.sha}}", null]);
    assert.equal(first({ when: "status", status: 204 }, "{{TOKEN}}"), [{ status: { min: 204, max: 204 }, headers: [], body: [] }, "v={{condition.body}}", "{{TOKEN}}", null]);
    assert.equal(first({ when: "body", expect: "10", match: "greater", path: "n" }, "n"), [{ status: { min: 200, max: 299 }, headers: [], body: [{ field: "n", is: "above", value: "10" }] }, "v={{condition.body.n}}", "n", null]);
    assert.equal(first({ when: "body", expect: "pronto", match: "equals" }, "{{condition}}"), [{ status: { min: 200, max: 299 }, headers: [], body: [{ field: null, is: "equal", value: "pronto" }] }, "v={{condition.body}}", "{{condition.body}}", null]);
  });

  scene("the expected answer can look at one field of a JSON body, and the delivery takes pieces of the answer", async (app, world) => {
    const time = soon();
    await call(app, "PUT", "/credentials/TOKEN_DO_PASSO", { value: "segredo-do-passo" });
    const every = { every: 1, unit: "hours" };
    const one = (field: string | null, is: string, value?: string) => ({ url: CHECK, expect: { body: [{ field, is, value }] } });
    world.checkAnswers = [[200, '{"job":{"state":"running","done":3},"at":1}'], [200, "não é json"], [200, '{"job":{"state":"done {{TOKEN_DO_PASSO}}\\n","done":12},"at":2}']];

    assert.equal((await create(app, {
      id: "campo", time, recurrence: { ...every, max_runs: 1 }, retry: { max_trys: 2, delay: 60 }, headers: { "X-State": "{{condition.body.job.state}}" },
      body: '{"state":"{{condition.body.job.state}}","k":"{{TOKEN_DO_PASSO}}","s":{{condition.status}},"x":"{{condition.nada}}"}', condition: one("job.state", "not_equal", "running"),
    })).status, 201);
    world.answers = [200, 500, 200];
    await app.runAlarms(time * 1000);
    await app.runAlarms(time * 1000 + HOUR);
    assert.equal([world.checks.length, world.hits.length], [2, 0]);
    await app.runAlarms(time * 1000 + 3 * HOUR);
    assert.equal(world.hits.map((hit) => [hit.headers["x-state"], hit.body]), [
      ["done {{TOKEN_DO_PASSO}}", '{"state":"done {{TOKEN_DO_PASSO}}\n","k":"segredo-do-passo","s":200,"x":"{{condition.nada}}"}'],
    ], "the answer goes into the delivery as it came: a credential's name in it is not swapped, and what names no piece stays as written");
    assert.equal((await executions(app, "campo")).map((row) => row.condition), ["O campo job.state é igual a running.", "O corpo não é um JSON: o campo job.state não pôde ser lido.", "A resposta é a esperada."]);

    // From here on the address gives its last answer. A retry carries the same value without asking again.
    for (const [id, condition] of Object.entries({
      maior: one("job.done", "above", "10"), menor: one("job.done", "below", "10"), "nao-numero": one("job.state", "above", "10"),
      "sem-campo": one("job.missing", "equal", "x"), "nao-contem": one(null, "not_contains", "running"),
    })) assert.equal((await create(app, { id, time, body: "{{condition.body.job.done}}", retry: { max_trys: 2, delay: 60 }, condition })).status, 201, id);
    world.hits.length = 0;
    world.checks.length = 0;
    world.answers = [500, 500];
    await app.runAlarms(time * 1000 + 4 * HOUR);
    assert.equal(world.hits.map((hit) => [hit.headers["x-edge-send-id"], hit.headers["x-edge-send-attempt"], hit.body]).sort(), [["maior", "1", "12"], ["maior", "2", "12"], ["nao-contem", "1", "12"], ["nao-contem", "2", "12"]]);
    assert.equal(world.checks.length, 5, "one question per send, none for the retries");
    assert.equal([(await executions(app, "menor"))[0]!.condition, (await executions(app, "nao-numero"))[0]!.condition, (await executions(app, "sem-campo"))[0]!.condition, (await executions(app, "maior"))[0]!.condition],
      ["O campo job.done não é menor que 10.", "O campo job.state não é um número.", "O corpo não tem o campo job.missing.", "A resposta é a esperada."]);

    // `changed` on a field: only the field counts, not what else the answer carries.
    world.checkAnswers = [[200, '{"sha":"a","at":1}'], [200, '{"sha":"a","at":2}'], [200, '{"sha":"b","at":3}']];
    const later = soon(DAY);
    assert.equal((await create(app, { id: "so-o-campo", time: later, recurrence: every, body: "sha={{condition.body.sha}}", condition: one("sha", "changed") })).status, 201);
    world.hits.length = 0;
    await app.runAlarms(later * 1000 + 2 * HOUR);
    assert.equal(world.hits.map((hit) => [hit.headers["x-edge-send-run"], hit.body]), [["2", "sha=b"]]);
    assert(!JSON.stringify([await get(app, "campo"), await executions(app, "campo")]).includes("segredo"), "no route returns a value");
  });

  scene("a send that waits for a change goes out only when the answer of its condition is another", async (app, world) => {
    const time = soon();
    world.checkAnswers = [[200, "v1"], [200, "v1"], [500, "fora do ar"], [200, "v1"], [200, "v2"], [200, "v2"], [200, "v3"]];
    const made = await create(app, { id: "repo", time, recurrence: { every: 1, unit: "hours", max_runs: 2 }, condition: { url: CHECK, headers: { Accept: "text/plain" }, expect: { body: [{ is: "changed" }] } } });
    assert.equal([made.status, made.data.condition], [201, { url: CHECK, method: "GET", headers: { Accept: "********" }, body: null, on: "match", expect: { status: null, headers: [], body: [{ is: "changed", value: null, field: null }] } }]);

    await app.runAlarms(time * 1000 + 3 * HOUR);
    let send = await get(app, "repo");
    assert.equal([world.checks.length, world.hits.length, send.status, send.run, send.runs_done, send.last_status_code], [4, 0, "agendado", 4, 0, null], "the first answer, the same answer and an error send nothing");
    assert.equal([world.checks[0]!.method, world.checks[0]!.headers.accept, world.checks[1]!.headers["x-edge-send-run"]], ["GET", "text/plain", "1"]);

    await app.runAlarms(time * 1000 + 5 * HOUR);
    assert.equal(world.hits.map((hit) => hit.headers["x-edge-send-run"]), ["4"], "v2 goes out once, not again while it stays v2");
    await app.runAlarms(time * 1000 + 100 * HOUR);
    send = await get(app, "repo");
    assert.equal([world.checks.length, world.hits.length, send.status, send.runs_done], [7, 2, "concluido", 2], "a run held back does not count for max_runs");
    const rows = await executions(app, "repo");
    assert.equal(rows.map((row) => [row.run, row.attempt, row.skipped, row.status_code, row.condition_status_code]), [
      [0, 0, true, null, 200], [1, 0, true, null, 200], [2, 0, true, null, 500], [3, 0, true, null, 200], [4, 1, false, 200, 200], [5, 0, true, null, 200], [6, 1, false, 200, 200],
    ]);
    assert.equal([rows[0]!.condition, rows[1]!.condition, rows[2]!.condition, rows[4]!.condition],
      ["O corpo: primeiro valor guardado. Passa a valer quando ele mudar.", "O corpo não mudou.", "A consulta respondeu 500: uma mudança só é vista em resposta 2xx.", "A resposta é a esperada."]);
  });

  scene("an expected status or body holds a send until the other side is ready", async (app, world) => {
    const time = soon();
    const text = (is: string, value: string) => ({ url: CHECK, expect: { body: [{ is, value }] } });
    world.checkAnswers = [[404, ""], [200, "ainda não"], [200, " pronto\n"]];
    assert.equal((await create(app, { id: "pelo-status", time, recurrence: { every: 1, unit: "hours", max_runs: 1 }, condition: { url: CHECK, expect: { status: 200 } } })).status, 201);
    await app.runAlarms(time * 1000);
    assert.equal([world.hits.length, (await executions(app, "pelo-status"))[0]!.condition], [0, "O status (404) não é 200."]);
    await app.runAlarms(time * 1000 + HOUR);
    assert.equal([world.hits.length, (await get(app, "pelo-status")).status], [1, "concluido"], "goes out the first time the condition is met, and that was its one run");

    // The queue is down to its last answer, which is the one given from here on.
    assert.equal((await create(app, { id: "pelo-corpo", time, condition: text("equal", "pronto") })).status, 201);
    assert.equal((await create(app, { id: "contem", time, condition: text("contains", "ront") })).status, 201);
    assert.equal((await create(app, { id: "outro-texto", time, on_failure_url: HOOK, condition: text("equal", "ront") })).status, 201);
    await app.runAlarms(time * 1000);
    assert.equal(world.hits.slice(1).map((hit) => hit.headers["x-edge-send-id"]).sort(), ["contem", "pelo-corpo"]);
    const held = await get(app, "outro-texto");
    assert.equal([held.status, held.last_status_code, world.hooks.length], ["concluido", null, 0], "a single send asks once: not met, it is over, and that is not a failure");
    assert.equal((await executions(app, "outro-texto")).map((row) => [row.skipped, row.condition]), [[true, "O corpo não é igual a ront."]]);
  });

  scene("the condition is asked once per run: a retry is of the delivery, and it uses credentials like the send", async (app, world) => {
    const time = soon();
    const condition = { url: CHECK, method: "POST", headers: { Authorization: "Bearer {{TOKEN_DA_CONSULTA}}" }, body: '{"k":"{{TOKEN_DA_CONSULTA}}"}', expect: { status: 200 } };
    const early = await create(app, { id: "com-retry", time, condition });
    assert.equal([early.status, Object.keys(early.data.error.fields)], [400, ["condition.headers"]]);
    await call(app, "PUT", "/credentials/TOKEN_DA_CONSULTA", { value: "segredo-da-consulta" });
    assert.equal((await create(app, { id: "com-retry", time, retry: { max_trys: 3, delay: 60 }, condition })).status, 201);

    world.answers = [500, 500, 200];
    world.checkAnswers = [[200, ""], [503, ""]];
    await app.runAlarms(time * 1000 + HOUR);
    const rows = await executions(app, "com-retry");
    assert.equal([world.checks.length, world.hits.length, (await get(app, "com-retry")).status], [1, 3, "concluido"], "the retries do not ask the condition again");
    assert.equal([world.checks[0]!.headers.authorization, world.checks[0]!.body], ["Bearer segredo-da-consulta", '{"k":"segredo-da-consulta"}']);
    assert.equal(rows.map((row) => [row.attempt, row.status_code, row.condition]), [[1, 500, "A resposta é a esperada."], [2, 500, null], [3, 200, null]]);

    // Editing: the mask keeps a header's stored value, a new condition replaces the old one, null removes it.
    assert.equal((await create(app, { id: "editado", time: soon(DAY), condition })).status, 201);
    const patch = (body: Json) => call(app, "PATCH", "/sends/editado", body);
    const kept = await patch({ condition: { ...condition, headers: { Authorization: "********" }, expect: { status: { min: 202, max: 204 } } } });
    assert.equal([kept.status, kept.data.condition.expect.status, kept.data.condition.headers], [200, { min: 202, max: 204 }, { Authorization: "********" }]);
    assert.equal(Object.keys((await patch({ condition: { url: CHECK, expect: { status: 200 }, headers: { "X-Novo": "********" } } })).data.error.fields), ["condition.headers"]);
    assert.equal((await patch({ comment: "só o comentário" })).data.condition.expect.status.min, 202, "an edit that does not mention the condition keeps it");
    world.checkAnswers = [[203, ""]];
    await app.runAlarms((await get(app, "editado")).next_run * 1000);
    assert.equal([world.checks.at(-1)!.headers.authorization, world.hits.at(-1)!.headers["x-edge-send-id"]], ["Bearer segredo-da-consulta", "editado"]);
    assert.equal((await create(app, { id: "sem-condicao", time: soon(DAY), condition })).status, 201);
    assert.equal((await call(app, "PATCH", "/sends/sem-condicao", { condition: null })).data.condition, null);
    assert(!JSON.stringify([await get(app, "editado"), await executions(app, "com-retry")]).includes("segredo"), "no route returns a value");
  });

  scene("every part of the expected answer must hold, a change held back is still a change, and an alert goes out when the answer is not the expected", async (app, world) => {
    const time = soon();
    const every = { every: 1, unit: "hours" };
    const notes = async (id: string) => (await executions(app, id)).map((row) => row.condition);
    // "The commit changed and its tests passed": the change is not lost while the tests run.
    world.checkAnswers = [[200, '{"sha":"a","ci":"green"}'], [200, '{"sha":"b","ci":"pending"}'], [200, '{"sha":"b","ci":"green","by":{"name":"ana"}}'], [200, '{"sha":"b","ci":"green"}']];
    assert.equal((await create(app, {
      id: "commit-testado", time, recurrence: every, headers: { "X-Status": "{{condition.status}}", "X-By": "{{condition.body.by.name}}", "X-Type": "{{condition.header.Content-Type}}" },
      body: '{"sha":"{{condition.body.sha}}","ci":"{{condition.body.ci}}","none":"{{condition.body.missing}}","all":{{condition.body}}}',
      condition: { url: CHECK, expect: { status: { min: 200, max: 299 }, headers: [{ name: "Content-Type", is: "starts_with", value: "text/plain" }], body: [{ field: "sha", is: "changed" }, { field: "ci", is: "equal", value: "green" }] } },
    })).status, 201);
    await app.runAlarms(time * 1000 + 3 * HOUR);
    assert.equal(world.hits.map((hit) => [hit.headers["x-edge-send-run"], hit.headers["x-status"], hit.headers["x-by"], hit.headers["x-type"]?.split(";")[0], hit.body]), [
      ["2", "200", "ana", "text/plain", '{"sha":"b","ci":"green","none":"","all":{"sha":"b","ci":"green","by":{"name":"ana"}}}'],
    ], "goes out once, when every part holds, and the delivery picks the pieces it wants from the answer");
    assert.equal(await notes("commit-testado"), [
      "O campo sha: primeiro valor guardado. Passa a valer quando ele mudar.", "O campo ci não é igual a green.", "A resposta é a esperada.", "O campo sha não mudou.",
    ]);

    // "It is down": the answer is not a 2xx that says ok, or there is no answer at all.
    await call(app, "POST", "/sends/commit-testado/pause");
    world.hits.length = 0;
    world.checkAnswers = [[200, "ok"], [0, ""], [503, "fora"], [200, "manutenção"]];
    const later = soon(DAY);
    assert.equal((await create(app, { id: "fora-do-ar", time: later, recurrence: every, timeout: 1, body: "status={{condition.status}};{{condition.body}}", condition: { url: CHECK, on: "mismatch", expect: { status: { min: 200, max: 299 }, body: [{ is: "equal", value: "ok" }] } } })).status, 201);
    await app.runAlarms(later * 1000 + 3 * HOUR);
    assert.equal(world.hits.map((hit) => [hit.headers["x-edge-send-run"], hit.body]), [["1", "status=;"], ["2", "status=503;fora"], ["3", "status=200;manutenção"]]);
    assert.equal(await notes("fora-do-ar"), [
      "A resposta é a esperada.",
      "A resposta não é a esperada. A consulta não teve resposta: sem resposta em 1 s.",
      "A resposta não é a esperada. O status (503) não está entre 200 e 299.",
      "A resposta não é a esperada. O corpo não é igual a ok.",
    ]);

    // Every way to compare, on headers and on the body. The address gives its last answer from here on.
    await call(app, "POST", "/sends/fora-do-ar/pause");
    world.hits.length = 0;
    world.checkAnswers = [[200, '{"job":{"id":"j-7","done":10,"error":null},"state":"done: ok"}']];
    const single = soon(2 * DAY);
    const body = (field: string | null, is: string, value?: string) => ({ body: [{ field, is, value }] });
    const header = (name: string, is: string, value?: string) => ({ headers: [{ name, is, value }] });
    const cases: Record<string, [expect: Json, met: boolean, note: string]> = {
      existe: [body("job.error", "present"), true, "A resposta é a esperada."],
      "nao-existe": [body("job.id", "absent"), false, "A resposta tem o campo job.id."],
      falta: [body("job.log", "absent"), true, "A resposta é a esperada."],
      comeca: [body("state", "starts_with", "done"), true, "A resposta é a esperada."],
      termina: [body("state", "ends_with", "failed"), false, "O campo state não termina com failed."],
      "ao-menos": [body("job.done", "at_least", "10"), true, "A resposta é a esperada."],
      "no-maximo": [body("job.done", "at_most", "9"), false, "O campo job.done não é menor ou igual a 9."],
      "mesmo-numero": [body("job.done", "equal", "10.0"), true, "A resposta é a esperada."],
      "com-corpo": [body(null, "absent"), false, "O corpo não está vazio."],
      "outra-faixa": [{ status: { min: 300, max: 399 } }, false, "O status (200) não está entre 300 e 399."],
      header: [header("Content-Type", "contains", "text/plain"), true, "A resposta é a esperada."],
      "outro-header": [header("content-type", "not_contains", "text"), false, "O header content-type contém text."],
      "sem-header": [header("etag", "present"), false, "A resposta não tem o header etag."],
      "header-ausente": [header("etag", "absent"), true, "A resposta é a esperada."],
      "primeiro-que-falha": [{ status: 200, ...header("etag", "present"), ...body("state", "equal", "x") }, false, "A resposta não tem o header etag."],
    };
    for (const [id, [expect]] of Object.entries(cases)) assert.equal((await create(app, { id, time: single, condition: { url: CHECK, expect } })).status, 201, id);
    await app.runAlarms(single * 1000);
    const went = world.hits.map((hit) => hit.headers["x-edge-send-id"]);
    for (const [id, [, met, note]] of Object.entries(cases)) assert.equal([went.includes(id), await notes(id)], [met, [note]], id);
  });

  test("the contract of several requests: a list in place of the send's own request", () => {
    const wrong = (input: Json) => {
      const checked = checkSpec(input);
      return "fields" in checked ? Object.keys(checked.fields).sort() : [];
    };
    const made = checkSpec({ requests: [{ url: BUILD }, { url: DEPLOY, method: "put", headers: { "X-A": "1" }, body: "b" }, { url: DOCS, method: "GET" }] });
    assert("spec" in made);
    if ("spec" in made) {
      assert.equal([made.spec.url, made.spec.method, made.spec.headers, made.spec.body], [BUILD, "POST", {}, null], "the first is the send's own request");
      assert.equal(made.spec.more, [{ url: DEPLOY, method: "PUT", headers: { "X-A": "1" }, body: "b" }, { url: DOCS, method: "GET", headers: {}, body: null }]);
    }
    const one = checkSpec({ requests: [{ url: BUILD }] });
    assert.equal("spec" in one ? [one.spec.url, one.spec.more] : [], [BUILD, null], "a list of one is a send with one request");

    assert.equal(wrong({ url: DEST, method: "POST", requests: [{ url: BUILD }, { url: DEPLOY }] }), ["method", "url"], "the list or the send's own request, never both");
    assert.equal(wrong({ requests: [] }), ["requests"]);
    assert.equal(wrong({ requests: "x" }), ["requests"]);
    assert.equal(wrong({ requests: Array.from({ length: 21 }, () => ({ url: BUILD })) }), ["requests"]);
    assert("spec" in checkSpec({ requests: Array.from({ length: 20 }, () => ({ url: BUILD })) }), "up to 20");
    assert.equal(
      wrong({ requests: [{ url: BUILD, time: 1 }, "x", { url: "https://localhost/", method: "TRACE", headers: { "bad name": "y" }, body: 7 }, { url: DOCS, method: "GET", body: "x" }, {}] }),
      ["requests.0.time", "requests.1", "requests.2.body", "requests.2.headers", "requests.2.method", "requests.2.url", "requests.3.body", "requests.4.url"],
    );
    const half = "x".repeat(40 * 1024);
    assert.equal(wrong({ requests: [{ url: BUILD, body: half }, { url: DEPLOY, body: half }] }), ["requests"], "the bodies together fit where one fits");
  });

  scene("a send with several requests makes them all at once, and tries again only the ones that failed", async (app, world) => {
    world.answersOf = { [DEPLOY]: [500, 502, 504], [DOCS]: [503, 200] };
    const time = soon();
    const send = {
      id: "varias", time, retry: { max_trys: 3, delay: 30 }, on_failure_url: HOOK, timeout: 5,
      requests: [{ url: BUILD, headers: { Authorization: "Bearer segredo-do-build" }, body: "a" }, { url: DEPLOY, method: "PUT", body: "b" }, { url: DOCS, method: "GET" }],
    };
    assert.equal(Object.keys((await call(app, "POST", "/sends", { ...send, url: DEST })).data.error.fields), ["url"], "not with the send's own url");
    const made = await call(app, "POST", "/sends", send);
    assert.equal(made.status, 201);
    assert.equal([made.data.url, made.data.method, made.data.headers, made.data.body], [BUILD, "POST", { Authorization: "********" }, "a"], "the first one is also shown as the send's own");
    assert.equal(made.data.requests, [
      { url: BUILD, method: "POST", headers: { Authorization: "********" }, body: "a" }, { url: DEPLOY, method: "PUT", headers: {}, body: "b" }, { url: DOCS, method: "GET", headers: {}, body: null },
    ]);
    assert(!JSON.stringify(made.data).includes("segredo-do-build"));
    const [listed] = (await call(app, "GET", "/sends")).data.sends as Json[];
    assert.equal([listed!.url, listed!.request_count], [BUILD, 3]);

    await app.runAlarms(time * 1000);
    const by = (hits: Hit[]) => hits.map((hit) => [hit.url, hit.method, hit.body, hit.headers["x-edge-send-request"], hit.headers["x-edge-send-attempt"]]).sort();
    assert.equal(by(world.hits), [[BUILD, "POST", "a", "0", "1"], [DEPLOY, "PUT", "b", "1", "1"], [DOCS, "GET", "", "2", "1"]]);
    const sent = (url: string) => world.hits.find((hit) => hit.url === url)!.headers.authorization ?? null;
    assert.equal([sent(BUILD), sent(DEPLOY)], ["Bearer segredo-do-build", null], "a header is of its own request");
    let now = await get(app, "varias");
    assert.equal([now.status, now.attempt, now.last_status_code], ["agendado", 1, 500], "the status of the first that failed");

    world.hits = [];
    await app.runAlarms(now.next_run * 1000 + 999);
    assert.equal(by(world.hits), [[DEPLOY, "PUT", "b", "1", "2"], [DOCS, "GET", "", "2", "2"]], "the one that was answered is not made again");
    world.hits = [];
    now = await get(app, "varias");
    await app.runAlarms(now.next_run * 1000 + 999);
    assert.equal(by(world.hits), [[DEPLOY, "PUT", "b", "1", "3"]]);

    now = await get(app, "varias");
    assert.equal([now.status, now.last_status_code], ["falho", 504], "one request that never succeeded fails the send");
    assert.equal(world.hooks.length, 1);
    assert.equal([world.hooks[0]!.id, world.hooks[0]!.attempts, world.hooks[0]!.failed_requests], ["varias", 3, [1]], "the failure address is told which ones failed");
    const history = await executions(app, "varias");
    assert.equal(history.map((row) => [row.attempt, row.request, row.status_code]), [[1, 0, 200], [1, 1, 500], [1, 2, 503], [2, 1, 502], [2, 2, 200], [3, 1, 504]], "one row per request made");
  });

  scene("the requests of a recurring send go out together at every run, with what the condition answered and their credentials", async (app, world) => {
    world.checkAnswers = [[200, '{"sha":"abc"}']];
    const time = soon();
    const send = {
      id: "observador", time, recurrence: { every: 1, unit: "minutes" }, condition: { url: CHECK, expect: { status: 200 } },
      requests: [{ url: BUILD, body: '{"ref":"{{condition.body.sha}}"}' }, { url: DEPLOY, headers: { Authorization: "Bearer {{TOKEN_DO_DEPLOY}}", "X-Sha": "{{condition.body.sha}}" } }],
    };
    const refused = await call(app, "POST", "/sends", send);
    assert.equal([refused.status, Object.keys(refused.data.error.fields)], [400, ["requests.1.headers"]], "a credential nobody registered is named where it is");
    await call(app, "PUT", "/credentials/TOKEN_DO_DEPLOY", { value: "valor-do-deploy" });
    assert.equal((await call(app, "POST", "/sends", send)).status, 201);

    await app.runAlarms(time * 1000);
    await app.runAlarms(time * 1000 + MIN);
    assert.equal(world.checks.length, 2, "one question per run, whatever the number of requests");
    assert.equal(world.hits.map((hit) => [hit.url, hit.headers["x-edge-send-run"]]).sort(), [[BUILD, "0"], [BUILD, "1"], [DEPLOY, "0"], [DEPLOY, "1"]]);
    const deploy = world.hits.find((hit) => hit.url === DEPLOY)!;
    assert.equal([world.hits.find((hit) => hit.url === BUILD)!.body, deploy.headers.authorization, deploy.headers["x-sha"]], ['{"ref":"abc"}', "Bearer valor-do-deploy", "abc"]);
    assert.equal((await get(app, "observador")).runs_done, 2);
  });

  scene("editing the requests: the list is replaced whole, and a mask keeps a value only for the same address", async (app, world) => {
    const time = soon();
    const patch = (body: Json) => call(app, "PATCH", "/sends/lista", body);
    await call(app, "POST", "/sends", { id: "lista", time, requests: [{ url: BUILD, headers: { Authorization: "Bearer do-build" } }, { url: DEPLOY, headers: { Authorization: "Bearer do-deploy" } }] });

    assert.equal(Object.keys((await patch({ url: DOCS, body: "x" })).data.error.fields).sort(), ["body", "url"], "a send with several requests is edited by its list");
    assert.equal((await patch({ comment: "com comentário" })).data.requests.length, 2, "what is not sent stays");

    // The first one is taken out: the mask of the one left must not get the value of the place it moved to.
    const moved = await patch({ requests: [{ url: DEPLOY, headers: { Authorization: "********" } }, { url: DOCS, headers: { "X-Novo": "n" } }] });
    assert.equal([moved.status, moved.data.url, moved.data.requests.map((one: Json) => one.url)], [200, DEPLOY, [DEPLOY, DOCS]]);
    const stray = await patch({ requests: [{ url: DEPLOY, headers: { Authorization: "********" } }, { url: BUILD, headers: { "X-Novo": "********" } }] });
    assert.equal([stray.status, Object.keys(stray.data.error.fields)], [400, ["requests.1.headers"]], "a mask needs a value stored for that address");

    await app.runAlarms(time * 1000);
    assert.equal(world.hits.map((hit) => [hit.url, hit.headers.authorization ?? null, hit.headers["x-novo"] ?? null]).sort(), [[DEPLOY, "Bearer do-deploy", null], [DOCS, null, "n"]]);

    // Back to one request, and from one to several.
    await call(app, "POST", "/sends", { id: "vai-e-volta", time: soon(2 * HOUR), requests: [{ url: BUILD, headers: { "X-A": "a" }, body: "um" }, { url: DEPLOY }] });
    const single = await call(app, "PATCH", "/sends/vai-e-volta", { requests: null });
    assert.equal([single.status, single.data.requests, single.data.url, single.data.body, single.data.headers], [200, null, BUILD, "um", { "X-A": "********" }], "requests null keeps the first");
    assert.equal((await call(app, "PATCH", "/sends/vai-e-volta", { url: DOCS })).data.url, DOCS, "and it is edited as a send with one request again");
    const several = await call(app, "PATCH", "/sends/vai-e-volta", { requests: [{ url: DOCS, headers: { "X-A": "********" } }, { url: BUILD }] });
    assert.equal([several.status, several.data.requests.length], [200, 2]);
    const [row] = (await call(app, "GET", "/sends?q=vai-e-volta")).data.sends as Json[];
    assert.equal([row!.url, row!.request_count], [DOCS, 2]);
  });

  scene("an id may be 128 characters long, and nothing else is an id", async (app) => {
    assert.equal((await create(app, { id: "x".repeat(128) })).status, 201);
    assert.equal((await get(app, "x".repeat(128))).id.length, 128);
    for (const id of ["x".repeat(129), "Maiusculo", "com espaco", "", 7]) assert.equal((await create(app, { id })).status, 400, `refuses ${JSON.stringify(id)}`);
    assert.equal((await call(app, "POST", "/sends", "texto")).status, 400);
  });
}
