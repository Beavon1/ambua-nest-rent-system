#!/usr/bin/env node
/**
 * Ambua Nest Realty — DDL idempotency guard.
 *
 * Static check, no database required. It enforces the rules that keep the
 * Render boot transaction alive (see drizzle/README.md → "Bootstrap transaction
 * safety"):
 *
 *   1. Every `ADD CONSTRAINT` must sit inside a `pg_constraint` guard that
 *      filters on BOTH `conname` and `conrelid`. A guard on `conname` alone can
 *      match a same-named constraint on another table and skip a real
 *      constraint; no guard at all raises 42710 and poisons the transaction.
 *   2. `drizzle/*.sql` must never contain a bare `CREATE TABLE "…"` / bare
 *      `CREATE INDEX "…"` — those raise 42P07/23505 on the second run.
 *   3. `src/db/bootstrap.ts` must run its statements through
 *      `wrapClientInSavepoints(raw)`, which is what makes a failed statement
 *      unable to poison `whatsapp_messages` (or any other core table).
 *
 * Run with `npm run check:ddl` (also safe in CI).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const violations = [];

function walk(dir, extensions) {
  const found = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const rel = path.join(dir, entry.name);
    const abs = path.join(ROOT, rel);
    if (entry.isDirectory()) {
      found.push(...walk(rel, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      found.push({ rel, text: readFileSync(abs, "utf8") });
    }
  }
  return found;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/** Rule 1 — ADD CONSTRAINT needs a conname + conrelid pg_constraint guard. */
function checkAddConstraint({ rel, text }) {
  const pattern = /ADD\s+CONSTRAINT/gi;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const window = text.slice(Math.max(0, match.index - 1500), match.index);
    const lower = window.toLowerCase();
    const candidates = [lower.lastIndexOf("if not exists"), lower.lastIndexOf("pg_constraint")]
      .filter((index) => index !== -1);
    const at = match.index;
    if (candidates.length === 0) {
      violations.push(
        `${rel}:${lineOf(text, at)} — ADD CONSTRAINT without a pg_constraint guard (would raise 42710 and abort the boot transaction)`
      );
      continue;
    }
    const guard = window.slice(Math.min(...candidates));
    if (!/pg_constraint/i.test(guard)) {
      violations.push(
        `${rel}:${lineOf(text, at)} — ADD CONSTRAINT without a pg_constraint guard (would raise 42710 and abort the boot transaction)`
      );
      continue;
    }
    if (!/IF\s+NOT\s+EXISTS/i.test(guard)) {
      violations.push(
        `${rel}:${lineOf(text, at)} — ADD CONSTRAINT guard is not an IF NOT EXISTS check`
      );
    }
    if (!/conrelid/i.test(guard)) {
      violations.push(
        `${rel}:${lineOf(text, at)} — ADD CONSTRAINT guard filters on conname only; add conrelid = to_regclass('public.<table>')`
      );
    }
  }
}

/** Rule 2 — migrations must be replayable. */
function checkMigrations(files) {
  const bare = [
    { re: /^CREATE\s+TABLE\s+"/gim, what: 'CREATE TABLE "' },
    { re: /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+"/gim, what: 'CREATE INDEX "' },
    { re: /\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/gi, what: "ADD COLUMN without IF NOT EXISTS" },
  ];
  for (const file of files) {
    for (const { re, what } of bare) {
      let match;
      while ((match = re.exec(file.text)) !== null) {
        violations.push(
          `${file.rel}:${lineOf(file.text, match.index)} — bare ${what} (must be IF NOT EXISTS so the file can be replayed)`
        );
      }
    }
  }
}

/** Rule 3 — the bootstrapper must use the savepoint wrapper. */
function checkBootstrap(files) {
  const bootstrap = files.find((file) => file.rel.endsWith("db/bootstrap.ts"));
  if (!bootstrap) {
    violations.push("src/db/bootstrap.ts not found — cannot verify bootstrap safety");
    return;
  }
  if (!/wrapClientInSavepoints\s*\(\s*raw\s*\)/.test(bootstrap.text)) {
    violations.push(
      "src/db/bootstrap.ts — every statement must run through wrapClientInSavepoints(raw); a raw client lets a failed DDL abort the whole transaction (25P02)"
    );
  }
  if (!/export\s+function\s+wrapClientInSavepoints/.test(bootstrap.text)) {
    violations.push("src/db/bootstrap.ts — wrapClientInSavepoints must be exported for npm run verify:bootstrap");
  }
  const whatsapp = /CREATE TABLE IF NOT EXISTS whatsapp_messages/.exec(bootstrap.text);
  if (!whatsapp) {
    violations.push("src/db/bootstrap.ts — whatsapp_messages is no longer created by the bootstrapper");
  }
}

const sqlFiles = walk("drizzle", [".sql"]);
const sourceFiles = walk("src", [".ts", ".tsx"]);
const scriptFiles = walk("scripts", [".mjs"]);

// This file quotes the offending SQL in its own comments/rules — skip it.
const SELF = path.join("scripts", "check-ddl-idempotency.mjs");
for (const file of [...sqlFiles, ...sourceFiles, ...scriptFiles]) {
  if (file.rel === SELF) continue;
  checkAddConstraint(file);
}
checkMigrations(sqlFiles);
checkBootstrap(sourceFiles);

if (violations.length > 0) {
  console.error(`DDL idempotency check FAILED (${violations.length} issue(s)):`);
  for (const violation of violations) console.error(`  • ${violation}`);
  process.exit(1);
}

console.log(
  `DDL idempotency check passed — ${sqlFiles.length} migration(s), ${sourceFiles.length} source file(s), ${scriptFiles.length} script(s).`
);
console.log("  • every ADD CONSTRAINT is guarded on conname + conrelid");
console.log("  • every migration CREATE TABLE / INDEX / ADD COLUMN is IF NOT EXISTS");
console.log("  • bootstrap issues every statement through wrapClientInSavepoints()");
