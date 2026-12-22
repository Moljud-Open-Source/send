// Plumbing shared by Edge Send's commands. Deliberately small and self-contained:
// it leans on Redoma only by running `node redoma/cli.js <command>`, so a new
// Redoma version does not break it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The project: npm runs every script from the folder that holds package.json. */
export const ROOT = process.cwd();
export const PACKAGE_JSON = join(ROOT, "package.json");
/** The organization's brand. The only folder of Edge Send a fork is meant to change. */
export const LABEL = "sandbox/public/label";

/** Edge Send's scripts in package.json. Redoma's own update rewrites the scripts it knows, `update` included. */
export const PRODUCT_SCRIPTS: Record<string, string> = {
  update: "node edge-send/cli.js update",
  "update-redoma": "node edge-send/cli.js update-redoma",
};

export interface PackageJson {
  name: string;
  version?: string;
  packageManager?: string;
  scripts?: Record<string, string>;
  redoma?: Record<string, unknown>;
  "edge-send"?: { updateFrom?: string; keep?: string[]; [key: string]: unknown };
  [key: string]: unknown;
}

export function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

export function ok(line: string): void {
  process.stdout.write(`✓ ${line}\n`);
}

/** Say what went wrong and what to do next, then stop. */
export function fail(what: string, next?: string): never {
  process.stderr.write(`✗ ${what}\n${next ? `→ ${next}\n` : ""}`);
  process.exit(1);
}

export function run(command: string, args: string[], cwd = ROOT): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? (result.error ? String(result.error) : "") };
}

export function readPackage(path = PACKAGE_JSON): PackageJson {
  return JSON.parse(readFileSync(path, "utf8")) as PackageJson;
}

export function writePackage(pkg: PackageJson, path = PACKAGE_JSON): void {
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

/** Stop unless this is an Edge Send project: package.json and the label folder. */
export function requireProject(): void {
  if (!existsSync(PACKAGE_JSON) || !existsSync(join(ROOT, LABEL))) {
    fail(`${ROOT} is not an Edge Send project (no package.json or no ${LABEL}/).`, "Run the command in your Edge Send folder.");
  }
}

/** Put Edge Send's scripts back in package.json. Returns true when something had to change. */
export function restoreScripts(): boolean {
  const pkg = readPackage();
  const scripts = pkg.scripts ?? {};
  if (Object.entries(PRODUCT_SCRIPTS).every(([name, command]) => scripts[name] === command)) return false;
  pkg.scripts = { ...scripts, ...PRODUCT_SCRIPTS };
  writePackage(pkg);
  return true;
}

/** With restrict mode on, Redoma keeps a fingerprint of package.json and the engine: refresh it after a change. */
export async function refreshRestrictLock(): Promise<void> {
  if (readPackage().redoma?.restrict !== true) return;
  const restrict = (await import(join(ROOT, "redoma", "tools", "restrict.ts"))) as { writeAgentRules?: () => void; writeRecord?: () => void };
  restrict.writeAgentRules?.();
  restrict.writeRecord?.();
}

/** Stop unless a person is at an interactive terminal. */
export function requireTerminal(action: string, why: string): void {
  if (process.stdin.isTTY && process.stdout.isTTY) return;
  fail(`${action} needs a person at a terminal: ${why}`, "Open a terminal in this folder and run the command yourself.");
}

/** Ask the person to type an exact word. Anything else means no. */
export function confirmByTyping(question: string, word: string): Promise<boolean> {
  return new Promise((resolve) => {
    process.stdout.write(`${question}\nType "${word}" and press Enter to continue (anything else cancels): `);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", (chunk: string) => {
      process.stdin.pause();
      resolve(chunk.trim().toLowerCase() === word.toLowerCase());
    });
  });
}
