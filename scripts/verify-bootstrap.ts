/**
 * Ambua Nest Realty — runtime proof that the boot transaction cannot be poisoned.
 *
 * Why this exists: on 2026-12-19 production served
 *
 *   ERROR: constraint "chk_eviction_notice_days" for relation "eviction_notices" already exists
 *   ERROR: current transaction is aborted, commands ignored until end of transaction block
 *   (while running: CREATE TABLE IF NOT EXISTS whatsapp_messages …)
 *
 * meaning a failed DDL statement aborted the boot transaction and every later
 * statement — including core tables — was rejected. `npm run verify:bootstrap`
 * reproduces that exact sequence against a real PostgreSQL database and fails
 * unless:
 *
 *   1. two consecutive bootstraps both commit (redeploy safety),
 *   2. the schema_meta marker records the running build,
 *   3. a duplicate `ADD CONSTRAINT` still raises 42710 — the expected error —
 *      and the transaction stays usable afterwards,
 *   4. writes and core-table reads still work after that failed statement.
 *
 * Usage:
 *   DATABASE_URL=postgresql://… npm run verify:bootstrap
 *
 * Exit code 0 = all checks passed. Nothing is destroyed: the probe statements
 * run inside a transaction that is always rolled back, and the duplicate
 * constraint already exists so it is never re-created.
 */
import { sql } from "drizzle-orm";
import {
  BOOTSTRAP_VERSION,
  ensureDatabaseReady,
  getBootstrapStatus,
  wrapClientInSavepoints,
} from "../src/db/bootstrap";
import { db, pool } from "../src/db";
import type { QueryResult } from "pg";

let failures = 0;
let passes = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passes += 1;
    console.log(`  ✓ ${name}`);
    return;
  }
  failures += 1;
  console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" ? code : "";
}

async function verifyBootstrapRuns(): Promise<void> {
  console.log("1. Consecutive bootstraps (redeploy safety)");
  await ensureDatabaseReady(true);
  await ensureDatabaseReady(true);

  const status = getBootstrapStatus();
  check("bootstrap reports ready", status.ready);
  check(
    `bootstrap build ${BOOTSTRAP_VERSION} is the one that ran`,
    status.version === BOOTSTRAP_VERSION,
    status.version
  );

  const tables = await db.execute(sql`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
  `);
  const names = tables.rows.map((row) => String(row.tablename));
  for (const table of [
    "agencies",
    "eviction_notices",
    "payments",
    "schema_meta",
    "tenants",
    "water_reminders",
    "whatsapp_messages",
  ]) {
    check(`table ${table} exists`, names.includes(table));
  }

  const marker = await db.execute(sql`
    SELECT value, updated_at FROM schema_meta WHERE key = 'bootstrap_version'
  `);
  check(
    "schema_meta.bootstrap_version records this build",
    marker.rows[0]?.value === BOOTSTRAP_VERSION,
    String(marker.rows[0]?.value ?? "missing")
  );

  const constraint = await db.execute(sql`
    SELECT conname FROM pg_constraint
    WHERE conname = 'chk_eviction_notice_days'
      AND conrelid = 'eviction_notices'::regclass
  `);
  check("chk_eviction_notice_days exists exactly once", constraint.rows.length === 1);

  // Migration 0023 — the optional Eldoret viewing fee. The column must exist
  // after a boot (and must still exist after the second, redeploy-style run).
  const viewingFee = await db.execute(sql`
    SELECT is_nullable, data_type FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'property_listings'
      AND column_name = 'viewing_fee_kes'
  `);
  check(
    "property_listings.viewing_fee_kes exists and is a nullable integer",
    viewingFee.rows.length === 1 &&
      String(viewingFee.rows[0]?.is_nullable).toUpperCase() === "YES" &&
      String(viewingFee.rows[0]?.data_type).toLowerCase() === "integer",
    JSON.stringify(viewingFee.rows[0] ?? {})
  );
  const viewingFeeCheck = await db.execute(sql`
    SELECT conname FROM pg_constraint
    WHERE conname = 'chk_property_listings_viewing_fee'
      AND conrelid = 'property_listings'::regclass
  `);
  check("chk_property_listings_viewing_fee exists exactly once", viewingFeeCheck.rows.length === 1);
}

async function verifyTransactionRecovery(): Promise<void> {
  console.log("2. The 2026-12-19 failure sequence, replayed");
  const raw = await pool.connect();
  try {
    const client = wrapClientInSavepoints(raw);
    await client.begin();

    await client.query(
      "CREATE TEMP TABLE ambua_bootstrap_probe (id TEXT PRIMARY KEY) ON COMMIT DROP"
    );

    // The statement that aborted the production boot transaction.
    const duplicate: QueryResult | null = await client
      .query(
        "ALTER TABLE eviction_notices ADD CONSTRAINT chk_eviction_notice_days CHECK (notice_days BETWEEN 0 AND 365)"
      )
      .then((result) => result as QueryResult)
      .catch((error: unknown) => {
        check(
          "duplicate ADD CONSTRAINT fails with 42710 (expected)",
          errorCode(error) === "42710",
          errorCode(error) || String(error)
        );
        return null;
      });
    check("duplicate ADD CONSTRAINT did not succeed", duplicate === null);

    // Second failure, back to back: the transaction must still be intact.
    await client
      .query(
        "ALTER TABLE eviction_notices ADD CONSTRAINT chk_eviction_notice_days CHECK (notice_days BETWEEN 0 AND 365)"
      )
      .catch(() => undefined);

    const alive = await client.query("SELECT 1 AS ok");
    check("transaction still usable after two failed statements", alive.rows.length === 1);

    // Core-table write after the failure: this is what 25P02 used to block.
    await client.query("INSERT INTO ambua_bootstrap_probe (id) VALUES ('after-failure')");
    const probe = await client.query("SELECT id FROM ambua_bootstrap_probe");
    check(
      "writes succeed after a failed DDL statement",
      probe.rows[0]?.id === "after-failure"
    );

    const whatsapp = await client.query("SELECT count(*)::int AS n FROM whatsapp_messages");
    check(
      "core table whatsapp_messages is queryable after a failed DDL statement",
      typeof whatsapp.rows[0]?.n === "number"
    );

    await client.rollback();
  } finally {
    raw.release();
  }
}

async function main(): Promise<void> {
  console.log(`Ambua Nest bootstrap verification — build ${BOOTSTRAP_VERSION}`);
  await verifyBootstrapRuns();
  await verifyTransactionRecovery();

  console.log(
    failures === 0
      ? `\nRESULT: PASS — ${passes} checks. A failed statement can no longer abort the boot transaction.`
      : `\nRESULT: FAIL — ${failures} check(s) failed, ${passes} passed.`
  );

  await pool.end();
  if (failures > 0) process.exitCode = 1;
}

void main().catch(async (error: unknown) => {
  console.error("Bootstrap verification crashed:", error);
  await pool.end().catch(() => undefined);
  process.exitCode = 1;
});
