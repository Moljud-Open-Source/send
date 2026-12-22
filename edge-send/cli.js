#!/usr/bin/env node
// Edge Send's own commands, next to Redoma's:
//   npm run update         → node edge-send/cli.js update         (the newest Edge Send)
//   npm run update-redoma  → node edge-send/cli.js update-redoma  (the newest Redoma engine)
// Every other `npm run` command is Redoma's (node redoma/cli.js ...).
//
// Plain JavaScript, like redoma/cli.js, so that an old Node gets a message instead of a crash.
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`\nThis project needs Node.js 22.18 or newer. You have ${process.version}.\nInstall the current LTS version from https://nodejs.org, then run this command again.\n\n`);
  process.exit(1);
}

const COMMANDS = { update: "update.ts", "update-redoma": "update-redoma.ts" };
const name = process.argv[2] ?? "";
process.argv.splice(2, 1);
if (Object.hasOwn(COMMANDS, name)) {
  await import(`./${COMMANDS[name]}`);
} else {
  process.stderr.write(`${name ? `✗ Unknown command "${name}".\n` : ""}Edge Send's commands: ${Object.keys(COMMANDS).join(", ")}. Run them as \`npm run <command>\`.\n`);
  process.exit(name ? 1 : 0);
}
