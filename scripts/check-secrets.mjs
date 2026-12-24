#!/usr/bin/env node
/**
 * Fast, zero-dependency secret scan for CI.
 *
 * Scans source files for high-confidence credential patterns (private keys,
 * provider key prefixes, hardcoded Daraja/bearer secrets). Test fixtures,
 * documentation and generated lockfiles are excluded; legitimate config is
 * read from `process.env` only. Use `gitleaks` for full history scanning on
 * release branches; this check guards the working tree on every PR.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["src", "scripts", "drizzle", ".github"];
const EXCLUDE_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "dist", "build"]);
const EXCLUDE_FILE = /(^|\/)(test-|.*\.test\.|simulate-|check-secrets\.mjs|check-ddl-idempotency\.mjs)/i;

const PATTERNS = [
  { name: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: "anthropic-or-openai-key", re: /\bsk-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{32,}\b/ },
  { name: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "hardcoded-daraja-secret", re: /\b(?:MPESA_CONSUMER_SECRET|MPESA_STK_PASSKEY|MPESA_CALLBACK_TOKEN|CRON_SECRET)\s*[:=]\s*['"][^'"\s$]{12,}['"]/ },
  { name: "hardcoded-bearer", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{40,}\b/ },
];

const findings = [];

function walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDE_DIRS.has(entry.name)) walk(abs);
      continue;
    }
    if (!/\.(?:ts|tsx|js|mjs|cjs|sql|json|yml|yaml|env)$/i.test(entry.name)) continue;
    if (EXCLUDE_FILE.test(abs)) continue;
    const relative = path.relative(ROOT, abs);
    const content = fs.readFileSync(abs, "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      for (const pattern of PATTERNS) {
        if (pattern.re.test(lines[i])) {
          findings.push(`${relative}:${i + 1} [${pattern.name}]`);
        }
      }
    }
  }
}

for (const dir of SCAN_DIRS) walk(path.join(ROOT, dir));

if (findings.length > 0) {
  console.error(`Secret scan FAILED — ${findings.length} finding(s):`);
  for (const line of findings) console.error(`  ${line}`);
  process.exit(1);
}
console.log("Secret scan passed — no hardcoded credentials found in source.");
