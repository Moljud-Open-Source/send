// The project's identity and settings live in package.json: the `name`, the
// `npm run` scripts that lead to redoma/cli.js, and a `redoma` block with the
// restrict switch (and, optionally, where `npm run update` downloads from).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./cli.ts";

export const PACKAGE_JSON = join(ROOT, "package.json");
/** The name the template ships with; `npm run rename` replaces it. */
export const TEMPLATE_NAME = "redoma";
export const TEMPLATE_HOME = "https://github.com/Moljud-Open-Source/Redoma";
/**
 * Where `npm run update` downloads the newest redoma/ and deps/ from: a git
 * repository and, after `#`, a branch, tag or commit. A project can point
 * elsewhere (a fork, a pinned commit) with `"redoma": { "updateFrom": "..." }`
 * in its package.json.
 */
export const DEFAULT_UPDATE_SOURCE = `${TEMPLATE_HOME}.git#main`;
/** The folder the engine lives in, as package.json, tsconfig.json and wrangler.jsonc name it. */
export const ENGINE_FOLDER = "redoma";

/** `npm run <name>` → `node redoma/cli.js <name>` → redoma/commands/<module>.ts. */
export const COMMANDS: Record<string, string> = {
  rename: "rename",
  dev: "dev",
  test: "test",
  deploy: "deploy",
  "deploy:check": "deploy-check",
  secret: "secret",
  restrict: "restrict",
  update: "update",
  "service:install": "service-install",
  "service:remove": "service-remove",
  "service:status": "service-status",
  "watcher:install": "watcher-install",
  "watcher:remove": "watcher-remove",
};

/** The scripts a project's package.json needs: one per command, plus the install-time check. */
export function projectScripts(): Record<string, string> {
  const scripts: Record<string, string> = {};
  for (const name of Object.keys(COMMANDS)) scripts[name] = `node ${ENGINE_FOLDER}/cli.js ${name}`;
  scripts.postinstall = `node ${ENGINE_FOLDER}/cli.js build install`;
  return scripts;
}

/** The project's tsconfig.json: the engine's TypeScript settings, applied to the app and the contract. */
export const PROJECT_TSCONFIG = `${JSON.stringify({ extends: `./${ENGINE_FOLDER}/tsconfig.app.json`, include: ["sandbox", "deps"] }, null, 2)}\n`;

export interface PackageJson {
  name: string;
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: string[];
  redoma?: { restrict?: boolean; updateFrom?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export function readPackage(path = PACKAGE_JSON): PackageJson {
  return JSON.parse(readFileSync(path, "utf8")) as PackageJson;
}

export function writePackage(pkg: PackageJson, path = PACKAGE_JSON): void {
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

export function projectName(): string {
  return readPackage().name;
}

export function isRestricted(): boolean {
  return readPackage().redoma?.restrict === true;
}

/** Where `npm run update` downloads from: package.json's `redoma.updateFrom`, or the template's main branch. */
export function updateSource(): { url: string; ref: string; label: string } {
  const spec = readPackage().redoma?.updateFrom?.trim() || DEFAULT_UPDATE_SOURCE;
  const hash = spec.lastIndexOf("#");
  const url = hash > 0 ? spec.slice(0, hash) : spec;
  const ref = hash > 0 ? spec.slice(hash + 1) : "HEAD";
  return { url, ref, label: `${url}#${ref}` };
}

/** The engine's version, from redoma/package.json. */
export function engineVersion(folder = join(ROOT, ENGINE_FOLDER)): string {
  try {
    return (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * A project name is also the Worker name, the systemd unit name and the prefix
 * of the R2 bucket name, so it must satisfy all of them.
 */
export function nameProblem(name: string): string | undefined {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) {
    return "use lowercase letters, digits and dashes only, starting and ending with a letter or digit (for example: my-shop)";
  }
  if (name.length > 50) return "use at most 50 characters";
  return undefined;
}
