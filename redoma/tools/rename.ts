// Giving the project its name. The name is stored in package.json and repeated
// in the Worker config and package-lock.json. `npm run rename` changes it;
// an update (sync/) re-applies it to the fresh copies of those files.
//
// README.md and AGENTS.md belong to the project. The only time they are written
// here is the first rename, while they are still the template's own: README.md
// is swapped for a starting page and AGENTS.md gets the project's name as its
// title. Neither is touched again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "./analyze.ts";
import { ROOT } from "./cli.ts";
import { syncDeployConfig } from "./config.ts";
import { TEMPLATE_HOME, TEMPLATE_NAME, readPackage, writePackage } from "./project.ts";

/** Present in README.md only while it is still the template's own presentation page. */
const TEMPLATE_README = "<!-- redoma:template-readme";
/** The title of AGENTS.md only while no project has named it yet. */
const TEMPLATE_AGENTS_TITLE = "# Redoma";

/** Write `name` everywhere the project is named. Safe to run again with the same name. */
export async function applyName(name: string): Promise<void> {
  const pkg = readPackage();
  if (pkg.name !== name) {
    pkg.name = name;
    writePackage(pkg);
  }

  const lockPath = join(ROOT, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { name?: string; packages?: Record<string, { name?: string }> };
    if (lock.name !== name || lock.packages?.[""]?.name !== name) {
      lock.name = name;
      if (lock.packages?.[""]) lock.packages[""].name = name;
      writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }
  }

  const { uses } = await analyze({ types: false, restricted: false });
  syncDeployConfig(name, uses, true);

  const readme = join(ROOT, "README.md");
  if (name !== TEMPLATE_NAME && existsSync(readme) && readFileSync(readme, "utf8").includes(TEMPLATE_README)) {
    writeFileSync(readme, starterReadme(name));
  }

  const agents = join(ROOT, "AGENTS.md");
  if (name !== TEMPLATE_NAME && existsSync(agents)) {
    const text = readFileSync(agents, "utf8");
    if (text.startsWith(`${TEMPLATE_AGENTS_TITLE}\n`)) writeFileSync(agents, `# ${name}${text.slice(TEMPLATE_AGENTS_TITLE.length)}`);
  }
}

/** The README a project starts with: a title and a pointer to the manual. From here on the file is the project's. */
export function starterReadme(name: string, about = ""): string {
  const own = about.trim() === "" ? "" : `${about.trim()}\n\n`;
  return `# ${name}\n\n${own}Built with [Redoma](${TEMPLATE_HOME}), a TypeScript template for Cloudflare Workers and Linux that keeps the app in a sandbox. The manual for the commands is [redoma/README.md](redoma/README.md).\n`;
}
