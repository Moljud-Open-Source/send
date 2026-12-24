// The engine's own test. Run it after changing anything in redoma/:
//
//   npm run selftest -w redoma
//
// It builds a throwaway project in a temporary folder the way a real one looks
// (a copy of redoma/ and deps/, package.json and tsconfig.json at the root),
// with a fixture app that uses every capability (selftest/sandbox). Then it
// drives the real commands there: the test runner, the Linux runner behind its
// front door, a restart, Wrangler's own dev and deploy steps, the restrict
// gates and an update (sync/) from a local copy of the repository.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { STARTER } from "../sync/starter.ts";
import { PROJECT_TSCONFIG, projectScripts } from "../tools/project.ts";

/** redoma/ in the repository this runs from, and the repository itself (for deps/ and node_modules/). */
const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY = dirname(ENGINE);
const project = mkdtempSync(join(tmpdir(), "redoma-selftest-"));
const engine = join(project, "redoma");
/** The entry point as the project's npm scripts run it. */
const cli = (...args: string[]) => [join(engine, "cli.js"), ...args];
const runner = join(engine, "runner.ts");
const failures: string[] = [];
let checks = 0;
const children: ChildProcess[] = [];

function expect(condition: unknown, what: string, detail = ""): void {
  checks++;
  if (condition) return;
  failures.push(what);
  console.error(`  ✗ ${what}${detail ? `\n      ${detail.trim().split("\n").slice(-12).join("\n      ")}` : ""}`);
}

function command(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, args, { cwd: project, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: result.status ?? 1, output: `${result.stdout}${result.stderr}` };
}

const wrangler = (...args: string[]) => command([join(project, "node_modules/wrangler/bin/wrangler.js"), ...args], { NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" });

/** Start a long-running command and wait until its output matches. */
async function start(args: string[], ready: RegExp): Promise<{ child: ChildProcess; output: () => string }> {
  const child = spawn(process.execPath, args, { cwd: project, env: { ...process.env, NO_COLOR: "1", X_LOCAL_EXPLORER: "false", WRANGLER_SEND_METRICS: "false" } });
  children.push(child);
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  for (let waited = 0; waited < 90_000 && !ready.test(output) && child.exitCode === null; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready.test(output)) throw new Error(`"${args.join(" ")}" did not become ready:\n${output}`);
  return { child, output: () => output };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
}

const json = async (url: string, init?: RequestInit): Promise<any> => (await fetch(url, init)).json();

try {
  // ---- a throwaway project with the fixture app --------------------------
  // The engine and the contract, copied as a project holds them. node_modules stays out.
  cpSync(ENGINE, engine, { recursive: true, filter: (path) => !path.includes("node_modules") });
  cpSync(join(REPOSITORY, "deps"), join(project, "deps"), { recursive: true });
  cpSync(join(ENGINE, "selftest/sandbox"), join(project, "sandbox"), { recursive: true });
  writeFileSync(join(project, "tsconfig.json"), PROJECT_TSCONFIG);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "redoma-selftest", private: true, type: "module", workspaces: ["redoma"], scripts: projectScripts(), redoma: { restrict: false } }, null, 2)}\n`,
  );
  // The engine's dependencies (Wrangler, TypeScript...), linked from the repository's install instead of installed again.
  mkdirSync(join(project, "node_modules"));
  for (const folder of [join(REPOSITORY, "node_modules"), join(ENGINE, "node_modules")]) {
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder)) {
      if (entry.startsWith(".") || entry === "redoma-engine" || existsSync(join(project, "node_modules", entry))) continue;
      symlinkSync(join(folder, entry), join(project, "node_modules", entry), "dir");
    }
  }

  console.log("1. every capability, through the test runner");
  const tests = command(cli("test"));
  expect(tests.code === 0 && /\d+ tests passed/.test(tests.output), "npm run test passes on the fixture app", tests.output);
  const config = readFileSync(join(project, "wrangler.jsonc"), "utf8");
  expect(config.includes('"r2_buckets"') && config.includes('"* * * * *"'), "wrangler.jsonc gained the R2 binding and the cron trigger because the app uses them");
  expect(config.includes('"assets_navigation_has_no_effect"'), "wrangler.jsonc lets browser page loads reach the app's routes instead of 404.html");

  console.log("2. the Linux runner: front door, secrets, data that survives a restart");
  const port = 39000 + (process.pid % 900);
  const base = `http://127.0.0.1:${port}`;
  let served = await start([runner, String(port)], /Serving on port/);
  const missing = await json(`${base}/secret`);
  expect(/npm run secret set API_KEY/.test(missing.error) && /Variables and Secrets/.test(missing.error), "a missing secret names the local command and the dashboard path", JSON.stringify(missing));
  expect((await json(`${base}/boom`, { method: "POST" })).error === "Internal Server Error", "outside dev, error details stay out of responses");
  for (const path of ["/cdn-cgi/local/explorer/api", "/cdn-cgi/handler/scheduled", "/__redoma/status", "/cdn-cgi/local/r2/public/redoma-files/x"]) {
    expect((await fetch(base + path)).status === 404, `the front door hides ${path}`);
  }
  const direct = await json(`${base}/echo/x`, { headers: { "CF-Connecting-IP": "6.6.6.6" } });
  expect(direct.ip === "127.0.0.1", "a client cannot fake its address", JSON.stringify(direct));
  const proxied = await json(`${base}/echo/x`, { headers: { "X-Forwarded-For": "198.51.100.1, 203.0.113.9", "X-Forwarded-Proto": "https" } });
  expect(proxied.ip === "203.0.113.9" && proxied.proto === "https:", "a reverse proxy on the same machine is trusted for address and scheme", JSON.stringify(proxied));
  // A real alarm, kept by the platform: it rings on its own, and its handler sets it once more.
  const soon = Date.now() + 500;
  await fetch(`${base}/alarms/twice-soon?at=${soon}`, { method: "PUT" });
  let rings: string[] = [];
  for (let waited = 0; waited < 15_000 && rings.length < 2; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    rings = (await json(`${base}/events`)).map((event: { kind: string }) => event.kind).filter((kind: string) => kind.startsWith("ring "));
  }
  expect(rings.join() === `ring twice-soon ${soon},ring twice-soon ${soon + 300}`, "an alarm rings on its own at its time, and again after its handler set it", rings.join());
  expect((await json(`${base}/alarms/twice-soon`)).at === null, "an alarm that rang is no longer pending");
  await fetch(`${base}/events`, { method: "POST", body: JSON.stringify({ kind: "kept", flag: false }) });
  await fetch(`${base}/blob/kept.txt`, { method: "PUT", body: "still here" });
  await stop(served.child);

  writeFileSync(join(project, ".dev.vars"), "API_KEY='pa$$w0rd-${HOME}'\n");
  served = await start([runner, String(port)], /Serving on port/);
  expect((await json(`${base}/events`)).some((event: { kind: string }) => event.kind === "kept"), "database rows survive a restart");
  expect((await (await fetch(`${base}/blob/kept.txt`)).text()) === "still here", "files survive a restart");
  expect((await json(`${base}/secret`)).length === 16, "a secret with $ characters reaches the app unchanged");
  const second = command([runner, String(port + 1)]);
  expect(second.code !== 0 && /in use by the Linux service/.test(second.output), "a second runtime refuses to share the data folder", second.output);
  await stop(served.child);

  console.log("3. Wrangler's own commands with the committed config");
  const dry = wrangler("deploy", "--dry-run");
  expect(dry.code === 0 && /env\.FILES/.test(dry.output), "npx wrangler deploy --dry-run builds, with the R2 binding", dry.output);
  const devPort = port + 2;
  const dev = await start([join(project, "node_modules/wrangler/bin/wrangler.js"), "dev", "--port", String(devPort), "--ip", "127.0.0.1", "--persist-to", join(project, ".data-wrangler"), "--show-interactive-dev-session=false"], /Ready on/);
  const at = Date.UTC(2026, 0, 5, 3, 0);
  let fired = await fetch(`http://127.0.0.1:${devPort}/cdn-cgi/local/scheduled?time=${at}`);
  if (fired.status === 404) fired = await fetch(`http://127.0.0.1:${devPort}/cdn-cgi/handler/scheduled?time=${at}`);
  const events = await json(`http://127.0.0.1:${devPort}/events`);
  expect(fired.ok && events.some((event: { kind: string }) => event.kind.startsWith("nightly 2026-01-05T03:00")), "a scheduled event reaches the Worker's scheduled handler and runs the due job", JSON.stringify(events));
  await stop(dev.child);

  console.log("4. restrict mode");
  expect(command(cli("restrict", "on")).code === 0, "restrict on accepts the fixture app");
  expect(command(cli("test")).code === 0, "the fixture app passes with the gates on");
  expect(command(cli("restrict", "status")).code === 0, "restrict status is clean right after locking");

  writeFileSync(join(project, "sandbox/bad.ts"), 'import { readFileSync } from "node:fs";\nexport const leak = readFileSync;\n');
  const badImport = command(cli("test"));
  expect(badImport.code !== 0 && /sandbox\/bad\.ts:1:\d+ {2}restrict mode: import of "node:fs" is not allowed/.test(badImport.output), "a forbidden import fails npm run test with file and line", badImport.output);
  const badDeploy = wrangler("deploy", "--dry-run");
  expect(badDeploy.code !== 0 && /import of "node:fs" is not allowed/.test(badDeploy.output), "the same import fails npx wrangler deploy", badDeploy.output);
  const badInstall = command(cli("build", "install"), { WORKERS_CI: "1" });
  expect(badInstall.code !== 0, "and fails the install-time check on Cloudflare's builders");
  const badRunner = command([runner, String(port + 3)]);
  expect(badRunner.code !== 0 && /restrict mode blocks this code/.test(badRunner.output), "and the Linux runner refuses to serve it", badRunner.output);

  writeFileSync(join(project, "sandbox/bad.ts"), 'export const call = () => fetch("https://example.com");\n');
  const badGlobal = command(cli("test"));
  expect(badGlobal.code !== 0 && /sandbox\/bad\.ts:1:\d+ {2}restrict mode: `fetch` is not available/.test(badGlobal.output), "a forbidden global fails the check", badGlobal.output);
  rmSync(join(project, "sandbox/bad.ts"));

  expect(/needs a person at a terminal/.test(command(cli("restrict", "off")).output), "restrict off refuses without a terminal");
  expect(/needs a person at a terminal/.test(command(cli("secret", "set", "X")).output), "secret set refuses without a terminal");
  writeFileSync(join(engine, "tampered.ts"), "export {};\n");
  const status = command(cli("restrict", "status"));
  expect(status.code !== 0 && /redoma\/tampered\.ts \(added\)/.test(status.output), "restrict status reports a change to the engine in redoma/", status.output);
  rmSync(join(engine, "tampered.ts"));
  expect(command(cli("restrict", "status")).code === 0, "restrict status is clean again once the engine is restored");

  console.log("5. update (sync/)");
  for (const [path, content] of Object.entries(STARTER)) {
    expect(existsSync(join(REPOSITORY, path)) && readFileSync(join(REPOSITORY, path), "utf8") === content, `${path} of the template is the one new projects start with`);
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
  const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=selftest", "-c", "user.email=selftest@example.com", ...args], { cwd, encoding: "utf8" });
  const sync = ["sync/redoma.ts"];
  expect(/needs this folder to be a git repository/.test(command(sync).output), "an update refuses outside a git repository");
  git(project, "init", "-q");
  writeFileSync(join(project, ".gitignore"), "node_modules\n.wrangler/\n.data*/\n.dev.vars\n");
  writeFileSync(join(project, "sandbox/public/brand.txt"), "mine\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "selftest");
  writeFileSync(join(project, "deps/extra.ts"), "export type Extra = string;\n");
  const dirtyUpdate = command(sync);
  expect(dirtyUpdate.code !== 0 && /deps\/extra\.ts/.test(dirtyUpdate.output), "an update refuses while there are uncommitted changes", dirtyUpdate.output);
  rmSync(join(project, "deps/extra.ts"));
  expect(/needs a person at a terminal/.test(command(sync).output), "an update refuses without a terminal");
  expect(/Unknown option "--yes"/.test(command([...sync, "--yes"]).output), "an update refuses options it does not know");
  expect(/only works inside a GitHub Actions run/.test(command([...sync, "--ci"], { GITHUB_ACTIONS: "" }).output), "an update only runs unattended inside GitHub Actions");
  expect(/No update script named "nope"/.test(command([join(engine, "sync/action.ts")], { GITHUB_ACTIONS: "true", SYNC_SCRIPT: "nope" }).output), "the GitHub Actions entry point refuses a script that sync/ does not have");
  expect(/now a script in sync/.test(command(cli("update")).output), "the old `update` command points to sync/");

  // A source to update from: a copy of the project with one change of every kind.
  const source = mkdtempSync(join(tmpdir(), "redoma-selftest-source-"));
  try {
    cpSync(project, source, { recursive: true, filter: (path) => !/node_modules|\.git$|\.wrangler|\.data/.test(path.slice(project.length)) });
    writeFileSync(join(source, "deps/added.ts"), "export type Added = string;\n");
    rmSync(join(source, "deps/cron.ts"));
    writeFileSync(join(source, "sandbox/main.ts"), "// theirs\n");
    writeFileSync(join(source, "sandbox/public/brand.txt"), "theirs\n");
    writeFileSync(join(source, "sandbox/public/new.txt"), "theirs\n");
    writeFileSync(join(source, "sync/redoma.ts"), "// theirs\n");
    writeFileSync(join(source, "package.json"), `${JSON.stringify({ name: "theirs", version: "9.9.9", scripts: { added: "x", test: "theirs" }, workspaces: ["redoma", "more"], redoma: { restrict: false, extra: 1 } }, null, 2)}\n`);
    writeFileSync(join(source, "package-lock.json"), `${JSON.stringify({ name: "theirs", packages: { "": { name: "theirs" } } }, null, 2)}\n`);
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-qm", "source");

    // plan() and apply() are what `update()` runs between its questions.
    const drive = (options: object, write = false) => {
      const code = `const { plan, apply } = await import(${JSON.stringify(join(engine, "sync/update.ts"))}); const planned = plan(${JSON.stringify({ name: "Test", source, ...options })}, ${JSON.stringify(source)}, "sync/redoma.ts"); if (${write}) apply(planned); console.log(JSON.stringify({ lines: planned.lines, diff: planned.scriptDiff }));`;
      const ran = command(["--input-type=module", "-e", code]);
      try {
        return JSON.parse(ran.output) as { lines: string[]; diff: string };
      } catch {
        return { lines: [ran.output], diff: "" };
      }
    };
    const read = (path: string) => readFileSync(join(project, path), "utf8");
    const packageJson = () => JSON.parse(read("package.json")) as { name: string; version?: string; scripts: Record<string, string>; workspaces: string[]; redoma: Record<string, unknown> };

    const engineOnly = drive({ replace: ["redoma", "deps"], takeFields: { "package.json": ["scripts", "workspaces"] }, never: ["sandbox"] });
    expect(engineOnly.lines.join() === "A deps/added.ts,D deps/cron.ts,M package.json", "the plan lists every file an update changes, and only those", engineOnly.lines.join());
    expect(/theirs/.test(engineOnly.diff), "the plan shows how the source's copy of the script differs", engineOnly.diff);

    drive({ replace: ["redoma", "deps"], takeFields: { "package.json": ["scripts", "workspaces"] }, never: ["sandbox"] }, true);
    expect(existsSync(join(project, "deps/added.ts")) && !existsSync(join(project, "deps/cron.ts")), "replace adds and deletes files to match the source");
    expect(read("sandbox/main.ts") !== "// theirs\n" && read("sync/redoma.ts") === STARTER["sync/redoma.ts"], "never and sync/ are left alone");
    let pkg = packageJson();
    expect(pkg.name === "redoma-selftest" && pkg.scripts.added === "x" && pkg.scripts.test === "theirs" && pkg.scripts.dev === projectScripts().dev && pkg.workspaces.join() === "redoma,more", "takeFields brings only the named fields, and keeps what only this project has in them", JSON.stringify(pkg));
    git(project, "checkout", "-q", "HEAD", "--", ".");
    git(project, "clean", "-fdq");

    const product = { replace: ["sandbox", "package-lock.json"], addOnly: ["sandbox/public"], keepFields: { "package.json": ["name", "redoma"] } };
    const whole = drive(product, true);
    expect(whole.lines.includes("M sandbox/main.ts") && whole.lines.includes("A sandbox/public/new.txt") && !whole.lines.some((line) => line.includes("brand.txt")), "addOnly creates what is missing and overwrites nothing", whole.lines.join());
    expect(read("sandbox/public/brand.txt") === "mine\n" && read("sandbox/main.ts") === "// theirs\n", "the files on disk match the plan");
    pkg = packageJson();
    expect(pkg.name === "redoma-selftest" && pkg.version === "9.9.9" && pkg.redoma.restrict === true && pkg.redoma.extra === 1 && pkg.scripts.test === "theirs", "keepFields takes the file from the source and keeps the named fields", JSON.stringify(pkg));
    expect(JSON.parse(read("package-lock.json")).packages[""].name === "redoma-selftest", "a lock that comes from the source gets this project's name");
    expect(drive(product).lines.length === 0, "a second update finds nothing to change");
    git(project, "checkout", "-q", "HEAD", "--", ".");
    git(project, "clean", "-fdq");
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
} catch (error) {
  failures.push(String(error));
  console.error(error);
} finally {
  for (const child of children) child.kill("SIGKILL");
  rmSync(project, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n✗ ${failures.length} of ${checks} checks failed.`);
  process.exit(1);
}
console.log(`\n✓ Self-test passed: ${checks} checks.`);
