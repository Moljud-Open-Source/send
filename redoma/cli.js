#!/usr/bin/env node
// The entry point of every `npm run` command: package.json maps `npm run dev`
// to `node redoma/cli.js dev`, and so on.
//
// This one file is plain JavaScript, not TypeScript, so that an old Node
// (one that cannot run .ts files) gets a plain message instead of a crash.
// Everything it loads after the check is TypeScript, run by Node directly.
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`\nThis project needs Node.js 22.18 or newer. You have ${process.version}.\nInstall the current LTS version from https://nodejs.org, then run this command again.\n\n`);
  process.exit(1);
}

const { COMMANDS } = await import("./tools/project.ts");
const name = process.argv[2] ?? "";
// The commands read their own arguments from process.argv[2] onward.
process.argv.splice(2, 1);

if (name === "build") {
  // Wrangler's build step and the project's postinstall: see build.ts.
  await import("./build.ts");
} else if (name === "update") {
  // Updates are the scripts in sync/ now. This is what the old `npm run update` still reaches.
  await import("./sync/legacy.ts");
} else if (Object.hasOwn(COMMANDS, name)) {
  await import(`./commands/${COMMANDS[name]}.ts`);
} else {
  process.stderr.write(`${name ? `✗ Unknown command "${name}".\n` : ""}Commands: ${Object.keys(COMMANDS).join(", ")}.\nRun them as \`npm run <command>\` in your project, for example: npm run dev\n`);
  process.exit(name ? 1 : 0);
}
