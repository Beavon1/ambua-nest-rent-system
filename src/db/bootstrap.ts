import { UNIT_UNIQUE_INDEX_SQL } from "../lib/unit-key";
import crypto from "crypto";
import type { PoolClient } from "pg";
import { pool } from "./index";
import { HOUSE_ALERT_DDL, HOUSE_ALERT_SCHEMA_PROBE, HOUSE_REQUEST_DDL } from "./house-alert-ddl";
import { VIEWING_BOOKING_DDL, VIEWING_BOOKING_SCHEMA_PROBE } from "./viewing-bookings-ddl";
import { NOTIFICATION_DDL, NOTIFICATION_SCHEMA_PROBE } from "./notification-ddl";
import { VENDOR_DISPATCH_DDL, VENDOR_DISPATCH_SCHEMA_PROBE } from "./vendor-dispatch-ddl";
import { SPLIT_RAILS_DDL, SPLIT_RAILS_SCHEMA_PROBE } from "./split-rails-ddl";
import { FOUNDER_PORTRAIT_DDL } from "./founder-portrait-ddl";

export const DEFAULT_AGENCY_ID = "ambua-nest-agency";

/**
 * Bumped whenever the bootstrap pipeline changes behaviour. It is:
 *   • logged at the start of every bootstrap run,
 *   • written to `schema_meta.bootstrap_version`,
 *   • exposed by `GET /api/health`.
 *
 * Render serving an old build is otherwise indistinguishable from a database
 * problem — with this marker `/api/health` and the logs say exactly which
 * bootstrap implementation is running.
 *
 * 2026-12-19.2 — savepoint-guarded statements, idempotent constraints,
 *                one automatic replay, no statement can run in an aborted txn.
 * 2026-12-26.1 — additive Scout password/phone-verification schema (0024).
 * 2026-12-26.2 — 0024 Client Requests Board DDL folded into the same pipeline
 *                (house_requests board columns + responses/claims/unlocks,
 *                Scout lead penalties, TikTok cross-post tracking).
 * 2026-12-26.3 — 0025 managed_by indicator, scout_reviews + aggregates,
 *                client_blacklist (PENDING_REVIEW → ACTIVE / DISPUTED / CLEARED).
 * 2026-12-26.5 — 0027 client house-match consent, publication outbox and delivery queue.
 * 2026-12-26.6 — repair partial public request/alert schema and canonical subscription/outbox tables.
 * 2026-12-27.1 — public viewing bookings + scout/agent push subscriptions (0029).
 * 2026-12-27.2 — 0030 one-time scout activation links (activation_token_hash,
 *                activation_expires_at) replace the SMS/WhatsApp registration OTP.
 * 2026-12-29.1 — 0031 FCM push_subscriptions + whatsapp_subscribers (multi-channel
 *                notifications: admin alerts, go-live fan-out, promo broadcasts).
 * 2026-12-29.2 — 0032 vendors/fundis directory, workspace + per-property
 *                rent-collection/repair-settlement modes with auto-approve
 *                limits, and three-party dispatch state on maintenance tickets.
 * 2027-01-02.1 — 0038 idempotent webauthn_credentials table for Fingerprint /
 *                Face Scan passkeys (additive, no existing rows or columns
 *                touched).
 */
export const BOOTSTRAP_VERSION = "2027-01-02.1";

export interface BootstrapStatus {
  version: string;
  ready: boolean;
  lastError: string | null;
  readyAt: string;
}

const globalForBootstrap = globalThis as typeof globalThis & {
  __ambuaNestDbReadyPromise?: Promise<void>;
  __ambuaNestDbReady?: boolean;
  __ambuaNestBootstrapLastError?: string | null;
  __ambuaNestBootstrapReadyAt?: string;
  __ambuaNestBootstrapRunning?: boolean;
};

/** Everything `/api/health` needs to prove which bootstrap is live. */
export function getBootstrapStatus(): BootstrapStatus {
  return {
    version: BOOTSTRAP_VERSION,
    ready: Boolean(globalForBootstrap.__ambuaNestDbReady),
    lastError: globalForBootstrap.__ambuaNestBootstrapLastError ?? null,
    readyAt: globalForBootstrap.__ambuaNestBootstrapReadyAt ?? "",
  };
}

/** The subset of `pg`'s client used by the bootstrap (query only). */
type QueryableClient = Pick<PoolClient, "query">;

/**
 * The client the bootstrapper actually uses: every statement goes through the
 * savepoint wrapper, and transaction control goes through `begin`/`commit`/
 * `rollback` so the wrapper *always* knows whether a transaction is open.
 *
 * Never issue BEGIN on the raw `pg` client and then use this one: the wrapper
 * tracks transaction state itself, so a BEGIN it did not see means no
 * savepoints at all.
 */
export interface BootstrapClient extends QueryableClient {
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

function getCurrentBillingPeriod(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function getPreviousBillingPeriod(): string {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const year = prev.getFullYear();
  const month = String(prev.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function getTodayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function normalizeAccessCode(raw: string): string {
  return (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashAccessCode(raw: string): string {
  return crypto
    .createHash("sha256")
    .update(normalizeAccessCode(raw))
    .digest("hex");
}

function generateFirstRunAdminCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const draw = (count: number) => {
    let out = "";
    for (let i = 0; i < count; i += 1) {
      out += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    return out;
  };
  return `ANR-${draw(4)}-${draw(4)}`;
}

/**
 * Ensures the admin workspace can always be unlocked:
 *  - ADMIN_ACCESS_CODE set  → that value becomes the only valid admin code.
 *  - not set (first run)    → a random code is generated and logged once.
 * Existing non-admin portal codes are never touched.
 */
async function ensureAdminAccessCode(client: {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}): Promise<void> {
  const envCode = (process.env.ADMIN_ACCESS_CODE ?? "").trim();
  const agencyRes = await client.query(
    `SELECT id FROM agencies ORDER BY is_primary DESC, created_at ASC LIMIT 1`
  );
  const agencyRow = agencyRes.rows[0] as { id?: string } | undefined;
  const agencyId = agencyRow?.id ?? DEFAULT_AGENCY_ID;

  if (!agencyId) return;

  if (envCode) {
    const envHash = hashAccessCode(envCode);
    // Retire any other admin code so rotating the env var revokes old access.
    await client.query(
      `UPDATE portal_access_codes
         SET revoked_at = NOW()::text
       WHERE role = 'admin' AND revoked_at = '' AND code_hash <> $1`,
      [envHash]
    );
    await client.query(
      `INSERT INTO portal_access_codes (id, agency_id, role, code_hash, label, created_by)
       SELECT $1, $2, 'admin', $3, 'ADMIN_ACCESS_CODE environment secret', 'system'
       WHERE NOT EXISTS (SELECT 1 FROM portal_access_codes WHERE code_hash = $3)`,
      [`pac-admin-${envHash.slice(0, 12)}`, agencyId, envHash]
    );
    return;
  }

  const existing = await client.query(
    `SELECT id FROM portal_access_codes WHERE role = 'admin' AND revoked_at = '' LIMIT 1`
  );
  if (existing.rows.length > 0) return;

  const code = generateFirstRunAdminCode();
  await client.query(
    `INSERT INTO portal_access_codes (id, agency_id, role, code_hash, label, created_by)
     VALUES ($1, $2, 'admin', $3, 'First-run generated admin code', 'system')`,
    [`pac-admin-${crypto.randomUUID().slice(0, 12)}`, agencyId, hashAccessCode(code)]
  );

  console.log(
    [
      "",
      "======================================================================",
      "  AMBUA NEST — FIRST-RUN ADMIN ACCESS CODE",
      `  ${code}`,
      "  Sign in at /login with this code.",
      "  Set ADMIN_ACCESS_CODE in the environment to choose your own value,",
      "  then redeem it once at /login to authorise this deployment.",
      "======================================================================",
      "",
    ].join("\n")
  );
}

/**
 * Counter for savepoint names inside the one bootstrap transaction.
 * PostgreSQL savepoint names are identifiers, so a simple counter is enough.
 */
let savepointSeq = 0;

function describeStatement(statement: string): string {
  const flat = statement.replace(/\s+/g, " ").trim();
  return flat.length > 110 ? `${flat.slice(0, 110)}…` : flat;
}

/**
 * Wraps a pooled client so that **every** statement runs inside its own
 * SAVEPOINT, and a failure is rolled back to that savepoint before the error is
 * re-thrown.
 *
 * This is the structural guarantee behind "a core table can never run inside an
 * aborted transaction": whatever statement fails — a raw `ALTER TABLE`, a
 * legacy/duplicated DDL block, a future migration someone pastes in — the
 * transaction is restored before the *next* statement is sent. PostgreSQL's
 * `25P02 current transaction is aborted, commands ignored until end of
 * transaction block` therefore cannot cascade over `whatsapp_messages` (or any
 * other table) again.
 *
 * Transaction-control statements (BEGIN / COMMIT / ROLLBACK / SAVEPOINT /
 * RELEASE) are passed straight through — you cannot savepoint a COMMIT.
 *
 * Exported so `npm run verify:bootstrap` exercises the exact wrapper the
 * bootstrapper uses, against a real database, instead of a copy of it.
 */
export function wrapClientInSavepoints(raw: PoolClient): BootstrapClient {
  let seq = 0;
  let inTransaction = false;

  const run = (text: string, values?: unknown[]) =>
    raw.query(text, values as never[] | undefined);

  const wrapped = {
    query: async (textOrConfig: unknown, values?: unknown) => {
      const config = textOrConfig as { text?: string; values?: unknown[] };
      const text =
        typeof textOrConfig === "string" ? textOrConfig : config?.text ?? "";
      const params: unknown[] | undefined =
        typeof textOrConfig === "string"
          ? (values as unknown[] | undefined)
          : config?.values;

      const isControl =
        /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT)\b/i.test(
          text
        );
      if (isControl) {
        const result = await run(text, params);
        if (/^\s*(BEGIN|START\s+TRANSACTION)/i.test(text)) inTransaction = true;
        if (/^\s*(COMMIT|END|ROLLBACK)\b/i.test(text)) inTransaction = false;
        return result;
      }

      // No explicit transaction (autocommit session): a failing statement cannot
      // poison anything, so run it unguarded.
      if (!inTransaction) return run(text, params);

      const savepoint = `ambua_stmt_${(seq += 1)}`;
      try {
        await run(`SAVEPOINT ${savepoint}`);
      } catch (error) {
        // The transaction was already dead when we got here (something bypassed
        // this wrapper). Fail with an explanation instead of a cascade of
        // "commands ignored until end of transaction block".
        throw new Error(
          `[Ambua Nest Bootstrap] Transaction unusable before "${describeStatement(text)}". ` +
            "No statement may run inside an aborted transaction.",
          { cause: error }
        );
      }

      try {
        const result = await run(text, params);
        await run(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        // Restore the transaction *before* anybody sees the error.
        await run(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
        await run(`RELEASE SAVEPOINT ${savepoint}`).catch(() => undefined);
        throw error;
      }
    },
  };

  const api = wrapped as unknown as BootstrapClient;
  api.begin = async () => {
    if (inTransaction) return;
    await run("BEGIN");
    inTransaction = true;
  };
  api.commit = async () => {
    await run("COMMIT");
    inTransaction = false;
  };
  api.rollback = async () => {
    await run("ROLLBACK").catch(() => undefined);
    inTransaction = false;
  };
  return api;
}

/**
 * Runs a statement that is *optional* — safe to skip — inside its own
 * SAVEPOINT.
 *
 * Why this exists: in PostgreSQL a failed statement aborts the whole enclosing
 * transaction. `try { await client.query(...) } catch {}` in JavaScript does NOT
 * un-abort it, so every later statement failed with `25P02 current transaction
 * is aborted, commands ignored until end of transaction block` and the app sat
 * forever on "Bootstrapping PostgreSQL tables…". Rolling back to a savepoint
 * restores the transaction so bootstrap can carry on (2026-12 Render incident,
 * caused by re-adding an existing `chk_eviction_notice_days` constraint).
 *
 * Use it for DDL that is allowed to be a no-op on an existing database;
 * never for core table creation (those must fail loudly).
 */
async function runOptionalStatement(
  client: BootstrapClient,
  label: string,
  statement: string,
  params?: unknown[]
): Promise<boolean> {
  const savepoint = `ambua_optional_${(savepointSeq += 1)}`;
  try {
    await client.query(`SAVEPOINT ${savepoint}`);
  } catch (error) {
    // If we cannot even open a savepoint the transaction is already unusable —
    // surface it instead of pretending the statement was skipped.
    throw error;
  }

  try {
    await client.query(statement, params as never[] | undefined);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return true;
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`).catch(() => undefined);
    console.warn(
      `[Ambua Nest Bootstrap] Skipped optional step (${label}); transaction kept alive:`,
      `${describeStatement(statement)} →`,
      error instanceof Error ? error.message : error
    );
    return false;
  }
}

/**
 * Same savepoint protection, for an optional read (e.g. a pre-flight duplicate
 * scan). Returns null when the query could not run, so the caller can pick a
 * safe branch without ever leaving the transaction aborted.
 */
async function runOptionalSelect<T extends Record<string, unknown>>(
  client: BootstrapClient,
  label: string,
  statement: string
): Promise<T[] | null> {
  const savepoint = `ambua_optional_${(savepointSeq += 1)}`;
  await client.query(`SAVEPOINT ${savepoint}`);
  try {
    const result = await client.query(statement);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return result.rows as T[];
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`).catch(() => undefined);
    console.warn(
      `[Ambua Nest Bootstrap] Optional check failed (${label}); transaction kept alive:`,
      error instanceof Error ? error.message : error
    );
    return null;
  }
}

/**
 * The whole schema lives in ONE transaction.
 *
 * RULE: every statement that is allowed to be a no-op on an already-migrated
 * database must go through `runOptionalStatement()` / `runOptionalSelect()`.
 * A raw `try { client.query(...) } catch {}` is a bug here: PostgreSQL aborts
 * the transaction on the failed statement, so the catch leaves the connection
 * in `25P02 current transaction is aborted` and every later statement fails,
 * leaving the app on the "Bootstrapping PostgreSQL tables…" screen.
 * Core `CREATE TABLE` statements stay direct so a genuine failure is loud.
 */
async function runSchemaMigrations(): Promise<void> {
  const raw = await pool.connect();
  // Everything — statements AND transaction control — goes through the wrapper,
  // so it always knows a transaction is open and can savepoint every statement.
  // `raw` is only released.
  const client = wrapClientInSavepoints(raw);
  try {
    console.log(
      `[Ambua Nest Bootstrap] start — build ${BOOTSTRAP_VERSION} (savepoint-guarded statements)`
    );
    await client.begin();

    // Serialise concurrent bootstraps. Render can start several Node workers at
    // once, and two bootstrappers racing `CREATE TABLE IF NOT EXISTS` can still
    // collide (23505 on pg_type / duplicate seed rows). The lock is
    // transaction-scoped, so COMMIT or ROLLBACK always releases it — a crashed
    // boot can never deadlock the next deploy.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))"
    );

    // Proof-of-life marker: tells operators (and /api/health) which bootstrap
    // implementation actually ran, which separates "old build still deployed"
    // from "database problem".
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS agencies (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL DEFAULT 'ambua-nest',
        name TEXT NOT NULL DEFAULT 'Ambua Nest Realty',
        display_name TEXT NOT NULL DEFAULT 'Ambua Nest Realty',
        default_commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
        currency TEXT NOT NULL DEFAULT 'KES',
        phone TEXT NOT NULL DEFAULT '+254 718 442 910',
        secondary_phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT 'management@ambuanestrealty.co.ke',
        address TEXT NOT NULL DEFAULT 'Eldoret CBD, Uasin Gishu County, Kenya',
        paybill_number TEXT NOT NULL DEFAULT '522533',
        account_prefix TEXT NOT NULL DEFAULT 'AMBUA',
        paybill_notes TEXT NOT NULL DEFAULT 'Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name. Rent due by the 5th–10th monthly cycle.',
        receipt_thank_you_note TEXT NOT NULL DEFAULT 'Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty.',
        logo_url TEXT NOT NULL DEFAULT '',
        logo_scale INTEGER NOT NULL DEFAULT 100,
        stamp_mode TEXT NOT NULL DEFAULT 'generated',
        stamp_image_url TEXT NOT NULL DEFAULT '',
        stamp_title TEXT NOT NULL DEFAULT 'AMBUA NEST REALTY',
        stamp_subtitle TEXT NOT NULL DEFAULT 'ELDORET • OFFICIAL',
        stamp_footer TEXT NOT NULL DEFAULT 'PAID & VERIFIED',
        stamp_color TEXT NOT NULL DEFAULT '#0F3D2E',
        stamp_border_style TEXT NOT NULL DEFAULT 'double-circle',
        stamp_rotation INTEGER NOT NULL DEFAULT -8,
        stamp_opacity DOUBLE PRECISION NOT NULL DEFAULT 0.88,
        stamp_position TEXT NOT NULL DEFAULT 'bottom-right',
        stamp_scale INTEGER NOT NULL DEFAULT 100,
        show_approval_stamp_on_receipts BOOLEAN NOT NULL DEFAULT FALSE,
        plan_tier TEXT NOT NULL DEFAULT 'starter_1000',
        subscription_status TEXT NOT NULL DEFAULT 'active',
        trial_started_at TEXT NOT NULL DEFAULT '',
        trial_ends_at TEXT NOT NULL DEFAULT '',
        monthly_plan_price DOUBLE PRECISION NOT NULL DEFAULT 1000,
        show_powered_by BOOLEAN NOT NULL DEFAULT TRUE,
        is_primary BOOLEAN NOT NULL DEFAULT FALSE,
        owner_name TEXT NOT NULL DEFAULT 'Ambua Nest Admin',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS plots (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        code TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        landlord_name TEXT NOT NULL DEFAULT 'Benedict Nyatangi',
        landlord_phone TEXT NOT NULL DEFAULT '',
        caretaker_name TEXT NOT NULL DEFAULT '',
        caretaker_phone TEXT NOT NULL DEFAULT '',
        commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
        total_units INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        unit_number TEXT NOT NULL,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        id_number TEXT NOT NULL DEFAULT '',
        monthly_rent DOUBLE PRECISION NOT NULL DEFAULT 0,
        deposit_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        arrears_brought_forward DOUBLE PRECISION NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        move_in_date TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        amount DOUBLE PRECISION NOT NULL,
        mpesa_code TEXT NOT NULL DEFAULT '',
        raw_message_hash TEXT NOT NULL DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'M-Pesa',
        payment_date TEXT NOT NULL,
        billing_period TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        bank_verified BOOLEAN NOT NULL DEFAULT FALSE,
        bank_verified_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS agreements (
        id TEXT PRIMARY KEY,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL DEFAULT '',
        monthly_rent DOUBLE PRECISION NOT NULL DEFAULT 0,
        deposit_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        terms TEXT NOT NULL DEFAULT '',
        signed_at TEXT NOT NULL DEFAULT '',
        sign_token TEXT NOT NULL DEFAULT '',
        workflow_stage TEXT NOT NULL DEFAULT 'executed',
        requires_caretaker_approval BOOLEAN NOT NULL DEFAULT FALSE,
        caretaker_approved_at TEXT NOT NULL DEFAULT '',
        caretaker_approved_by TEXT NOT NULL DEFAULT '',
        caretaker_notes TEXT NOT NULL DEFAULT '',
        agent_stamped_at TEXT NOT NULL DEFAULT '',
        agent_stamped_by TEXT NOT NULL DEFAULT '',
        landlord_stamped_at TEXT NOT NULL DEFAULT '',
        landlord_stamped_by TEXT NOT NULL DEFAULT '',
        landlord_stamp_label TEXT NOT NULL DEFAULT 'LANDLORD APPROVED',
        tenant_signed_at TEXT NOT NULL DEFAULT '',
        tenant_sign_method TEXT NOT NULL DEFAULT '',
        tenant_signature_name TEXT NOT NULL DEFAULT '',
        tenant_signature_data TEXT NOT NULL DEFAULT '',
        signed_file_name TEXT NOT NULL DEFAULT '',
        signed_file_url TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        version_history_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS vacate_notices (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        sign_token TEXT NOT NULL,
        notice_date TEXT NOT NULL,
        vacate_date TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        deposit_notes TEXT NOT NULL DEFAULT '',
        arrears_snapshot DOUBLE PRECISION NOT NULL DEFAULT 0,
        notice_body TEXT NOT NULL DEFAULT '',
        initiated_by TEXT NOT NULL DEFAULT 'tenant',
        status TEXT NOT NULL DEFAULT 'requested',
        caretaker_dispatched_at TEXT NOT NULL DEFAULT '',
        caretaker_name TEXT NOT NULL DEFAULT '',
        tenant_signed_at TEXT NOT NULL DEFAULT '',
        tenant_signature_name TEXT NOT NULL DEFAULT '',
        tenant_signature_data TEXT NOT NULL DEFAULT '',
        signed_file_name TEXT NOT NULL DEFAULT '',
        signed_file_url TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS mpesa_submissions (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        submitted_by_role TEXT NOT NULL DEFAULT 'caretaker',
        submitted_by_name TEXT NOT NULL DEFAULT 'Caretaker',
        raw_message TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        mpesa_code TEXT NOT NULL DEFAULT '',
        parsed_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        parsed_sender TEXT NOT NULL DEFAULT '',
        parsed_date TEXT NOT NULL DEFAULT '',
        billing_period TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval',
        reviewed_by TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        rejection_reason TEXT NOT NULL DEFAULT '',
        payment_id TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS bank_messages (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL DEFAULT '',
        landlord_name TEXT NOT NULL DEFAULT 'Benedict Nyatangi',
        billing_period TEXT NOT NULL DEFAULT '',
        bank_name TEXT NOT NULL DEFAULT '',
        raw_message TEXT NOT NULL,
        message_hash TEXT NOT NULL DEFAULT '',
        extracted_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        extracted_ref TEXT NOT NULL DEFAULT '',
        extracted_date TEXT NOT NULL DEFAULT '',
        extracted_sender TEXT NOT NULL DEFAULT '',
        match_status TEXT NOT NULL DEFAULT 'unmatched',
        matched_payment_id TEXT NOT NULL DEFAULT '',
        matched_tenant_id TEXT NOT NULL DEFAULT '',
        matched_summary TEXT NOT NULL DEFAULT '',
        caretaker_notified BOOLEAN NOT NULL DEFAULT TRUE,
        agent_notified BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS reminder_schedules (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        send_last_day BOOLEAN NOT NULL DEFAULT TRUE,
        send_day_5 BOOLEAN NOT NULL DEFAULT TRUE,
        send_day_10 BOOLEAN NOT NULL DEFAULT TRUE,
        stop_when_paid BOOLEAN NOT NULL DEFAULT TRUE,
        default_channel TEXT NOT NULL DEFAULT 'whatsapp',
        template_last_day TEXT NOT NULL DEFAULT 'Hello {{tenantName}}, gentle end-of-month reminder from {{agencyName}}: rent for {{period}} ({{plotName}}, Unit {{unit}}) of {{amountDue}} is due. Pay via M-Pesa Paybill {{paybill}}, Account {{account}}.',
        template_day_5 TEXT NOT NULL DEFAULT 'Hello {{tenantName}}, 5th-of-the-month rent reminder from {{agencyName}}: your balance for {{period}} ({{plotName}}, Unit {{unit}}) is {{amountDue}}. Kindly clear via Paybill {{paybill}} (Account {{account}}).',
        template_day_10 TEXT NOT NULL DEFAULT 'Hello {{tenantName}}, final 10th-of-the-month rent reminder from {{agencyName}}: {{amountDue}} remains unpaid for {{period}} ({{plotName}}, Unit {{unit}}). Please settle urgently via Paybill {{paybill}} (Account {{account}}).',
        last_run_at TEXT NOT NULL DEFAULT '',
        last_run_slot TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS reminder_runs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        billing_period TEXT NOT NULL,
        schedule_slot TEXT NOT NULL DEFAULT 'manual',
        trigger_mode TEXT NOT NULL DEFAULT 'manual',
        tenants_evaluated INTEGER NOT NULL DEFAULT 0,
        tenants_due INTEGER NOT NULL DEFAULT 0,
        tenants_skipped_paid INTEGER NOT NULL DEFAULT 0,
        messages_logged INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS system_notifications (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        recipient_role TEXT NOT NULL DEFAULT 'agent',
        category TEXT NOT NULL DEFAULT 'bank_verification',
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        related_id TEXT NOT NULL DEFAULT '',
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS remittances (
        id TEXT PRIMARY KEY,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        landlord_name TEXT NOT NULL DEFAULT 'Benedict Nyatangi',
        billing_period TEXT NOT NULL,
        gross_collected DOUBLE PRECISION NOT NULL DEFAULT 0,
        commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
        commission_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        net_remitted DOUBLE PRECISION NOT NULL DEFAULT 0,
        remittance_date TEXT NOT NULL,
        reference_code TEXT NOT NULL DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'Bank Transfer',
        status TEXT NOT NULL DEFAULT 'remitted',
        stamp_label TEXT NOT NULL DEFAULT 'COLLECTED & REMITTED TO LANDLORD',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tenant_messages (
        id TEXT PRIMARY KEY,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        message_type TEXT NOT NULL DEFAULT 'reminder',
        channel TEXT NOT NULL DEFAULT 'whatsapp',
        billing_period TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        recipient_phone TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS house_inspections (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        agreement_id TEXT NOT NULL DEFAULT '',
        move_in_notes TEXT NOT NULL DEFAULT '',
        move_in_signed_at TEXT NOT NULL DEFAULT '',
        move_in_signed_by TEXT NOT NULL DEFAULT '',
        move_in_locked BOOLEAN NOT NULL DEFAULT FALSE,
        move_in_locked_at TEXT NOT NULL DEFAULT '',
        move_out_notes TEXT NOT NULL DEFAULT '',
        move_out_signed_at TEXT NOT NULL DEFAULT '',
        move_out_signed_by TEXT NOT NULL DEFAULT '',
        move_out_locked BOOLEAN NOT NULL DEFAULT FALSE,
        move_out_locked_at TEXT NOT NULL DEFAULT '',
        comparison_summary TEXT NOT NULL DEFAULT '',
        damage_deduction_estimate DOUBLE PRECISION NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS inspection_photos (
        id TEXT PRIMARY KEY,
        inspection_id TEXT NOT NULL REFERENCES house_inspections(id) ON DELETE CASCADE,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        agreement_id TEXT NOT NULL DEFAULT '',
        phase TEXT NOT NULL DEFAULT 'move_in',
        area_label TEXT NOT NULL,
        photo_url TEXT NOT NULL,
        file_name TEXT NOT NULL DEFAULT '',
        condition_status TEXT NOT NULL DEFAULT 'good',
        notes TEXT NOT NULL DEFAULT '',
        uploaded_by_role TEXT NOT NULL DEFAULT 'admin',
        uploaded_by_name TEXT NOT NULL DEFAULT '',
        is_locked BOOLEAN NOT NULL DEFAULT FALSE,
        locked_at TEXT NOT NULL DEFAULT '',
        captured_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS management_letters (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL DEFAULT '',
        landlord_name TEXT NOT NULL,
        landlord_phone TEXT NOT NULL DEFAULT '',
        landlord_email TEXT NOT NULL DEFAULT '',
        property_name TEXT NOT NULL,
        property_location TEXT NOT NULL DEFAULT '',
        unit_count INTEGER NOT NULL DEFAULT 0,
        commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
        custom_terms TEXT NOT NULL DEFAULT '',
        letter_subject TEXT NOT NULL,
        letter_body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        sent_channel TEXT NOT NULL DEFAULT '',
        sent_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        actor_role TEXT NOT NULL DEFAULT 'admin',
        actor_name TEXT NOT NULL DEFAULT 'System',
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL DEFAULT 'system',
        entity_id TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_ai_logs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        sender_phone TEXT NOT NULL DEFAULT '',
        verified_role TEXT NOT NULL DEFAULT 'guest',
        verified_actor_name TEXT NOT NULL DEFAULT 'Guest',
        scope_summary TEXT NOT NULL DEFAULT '',
        inbound_message TEXT NOT NULL,
        ai_reply TEXT NOT NULL,
        intent TEXT NOT NULL DEFAULT 'general',
        handoff_required BOOLEAN NOT NULL DEFAULT FALSE,
        privacy_blocked BOOLEAN NOT NULL DEFAULT FALSE,
        channel TEXT NOT NULL DEFAULT 'simulator',
        provider TEXT NOT NULL DEFAULT 'rule_engine',
        whatsapp_message_id TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS backup_logs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        action TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'ambua-nest-v3',
        summary TEXT NOT NULL DEFAULT '',
        records_processed INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // ---------------------------------------------------------------------
    // Server-side sessions & portal access codes (purely additive).
    // These tables never alter or drop existing ledger data.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',
        agency_id TEXT NOT NULL,
        landlord_name TEXT NOT NULL DEFAULT '',
        caretaker_name TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        actor_name TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        ip_hash TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TEXT NOT NULL DEFAULT ''
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS portal_access_codes (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'tenant',
        code_hash TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        landlord_name TEXT NOT NULL DEFAULT '',
        caretaker_name TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ,
        last_used_at TIMESTAMPTZ,
        use_count INTEGER NOT NULL DEFAULT 0,
        revoked_at TEXT NOT NULL DEFAULT ''
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_events (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT '',
        event TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        scope_label TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL DEFAULT 'success',
        detail TEXT NOT NULL DEFAULT '',
        ip_hash TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // ---------------------------------------------------------------------
    // M-Pesa ingestion ledger & WhatsApp message log (purely additive).
    // The partial unique indexes below are what stop a retried callback or a
    // re-pasted SMS from crediting the same unit twice.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS mpesa_ingestion_events (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        source TEXT NOT NULL DEFAULT 'paste',
        mpesa_receipt_number TEXT NOT NULL DEFAULT '',
        fallback_hash TEXT NOT NULL DEFAULT '',
        raw_message TEXT NOT NULL DEFAULT '',
        amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        sender_phone TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        account_reference TEXT NOT NULL DEFAULT '',
        billing_period TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'needs_review',
        match_strategy TEXT NOT NULL DEFAULT 'none',
        match_confidence INTEGER NOT NULL DEFAULT 0,
        review_reasons TEXT NOT NULL DEFAULT '[]',
        tenant_id TEXT NOT NULL DEFAULT '',
        plot_id TEXT NOT NULL DEFAULT '',
        submission_id TEXT NOT NULL DEFAULT '',
        payment_id TEXT NOT NULL DEFAULT '',
        reviewed_by TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        review_note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // ---------------------------------------------------------------------
    // SaaS onboarding: trial invites, tokenized portal links, maintenance.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS agency_invites (
        id TEXT PRIMARY KEY,
        invite_token TEXT NOT NULL,
        invited_agency_name TEXT NOT NULL DEFAULT '',
        invited_phone TEXT NOT NULL DEFAULT '',
        invited_email TEXT NOT NULL DEFAULT '',
        trial_days INTEGER NOT NULL DEFAULT 30,
        used_by_agency_id TEXT NOT NULL DEFAULT '',
        used_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_by TEXT NOT NULL DEFAULT '',
        revoked_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS portal_access_links (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        token TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'caretaker',
        recipient_name TEXT NOT NULL DEFAULT '',
        recipient_phone TEXT NOT NULL DEFAULT '',
        plot_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        plot_ids_json TEXT NOT NULL DEFAULT '[]',
        permissions_json TEXT NOT NULL DEFAULT '{}',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        last_accessed_at TIMESTAMPTZ,
        access_count INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT '',
        revoked_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS maintenance_requests (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        plot_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        unit_number TEXT NOT NULL DEFAULT '',
        reported_by_link_id TEXT NOT NULL DEFAULT '',
        reported_by_name TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'open',
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // ---------------------------------------------------------------------
    // Multi-staff office accounts + Maker-Checker approval queue.
    // Additive only: new tables and defaulted columns, so an existing
    // production database upgrades in place. Every statement is
    // savepoint-guarded by `wrapClientInSavepoints`.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS agency_users (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        email TEXT NOT NULL,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'field_agent',
        password_hash TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_user_id TEXT NOT NULL DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT '',
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_users_email ON agency_users(email);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_agency_users_agency ON agency_users(agency_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_agency_users_role ON agency_users(role);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS pending_approvals (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval',
        summary TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT '',
        target_id TEXT NOT NULL DEFAULT '',
        plot_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        submitted_by_user_id TEXT NOT NULL DEFAULT '',
        submitted_by_name TEXT NOT NULL DEFAULT '',
        reviewed_by_user_id TEXT NOT NULL DEFAULT '',
        reviewed_by_name TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        review_note TEXT NOT NULL DEFAULT '',
        applied_entity_id TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pending_approvals_agency ON pending_approvals(agency_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pending_approvals_status ON pending_approvals(status);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pending_approvals_kind ON pending_approvals(kind);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pending_approvals_submitter ON pending_approvals(submitted_by_user_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_pending_approvals_created ON pending_approvals(created_at);
    `);
    await client.query(
      `ALTER TABLE pending_approvals ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';`
    );

    // Staff password self-service: TRUE until the temporary password is replaced.
    await client.query(
      `ALTER TABLE agency_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;`
    );

    // Session → staff user binding (legacy sessions stay valid: the columns
    // default to '' and an empty staff_role is treated as the agency owner).
    await client.query(
      `ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS staff_role TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);`
    );

    // Optional per-plot field-agent restriction (empty = office-wide visibility).
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS restricted_agent_ids TEXT NOT NULL DEFAULT '';`
    );

    // Maker-Checker stamps on the ledger tables.
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS created_by_user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS created_by_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS approved_by_user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS approved_by_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by_user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS approved_by_user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS approved_by_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved';`
    );

    // ---------------------------------------------------------------------
    // Per-agency WhatsApp integration & automation (multi-tenant, encrypted).
    // Additive only; every statement replays safely inside a savepoint.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_connections (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'meta_cloud',
        phone_number_id TEXT NOT NULL DEFAULT '',
        waba_id TEXT NOT NULL DEFAULT '',
        display_phone_number TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'not_configured',
        webhook_routing_key TEXT NOT NULL DEFAULT '',
        access_token_enc TEXT NOT NULL DEFAULT '',
        app_secret_enc TEXT NOT NULL DEFAULT '',
        verify_token_enc TEXT NOT NULL DEFAULT '',
        api_version TEXT NOT NULL DEFAULT 'v21.0',
        last_event_at TIMESTAMPTZ,
        last_error TEXT NOT NULL DEFAULT '',
        verified_at TEXT NOT NULL DEFAULT '',
        created_by_user_id TEXT NOT NULL DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT '',
        updated_by_user_id TEXT NOT NULL DEFAULT '',
        updated_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_agency ON whatsapp_connections(agency_id);`
    );
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_phone_number_id ON whatsapp_connections(phone_number_id) WHERE phone_number_id <> '';`
    );
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_routing_key ON whatsapp_connections(webhook_routing_key) WHERE webhook_routing_key <> '';`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_connections_status ON whatsapp_connections(status);`
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_automation (
        agency_id TEXT PRIMARY KEY,
        auto_reply_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        business_hours_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        business_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
        business_start TEXT NOT NULL DEFAULT '08:00',
        business_end TEXT NOT NULL DEFAULT '17:00',
        timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
        after_hours_text TEXT NOT NULL DEFAULT 'Thank you for contacting Ambua Nest Realty. Our office is closed right now — we will reply when we open.',
        fallback_text TEXT NOT NULL DEFAULT 'Thank you for contacting Ambua Nest Realty. A member of our team will get back to you shortly.',
        opt_out_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        opt_out_keywords TEXT NOT NULL DEFAULT 'STOP,UNSUBSCRIBE,STOP ALL',
        opt_out_reply_text TEXT NOT NULL DEFAULT 'You have been unsubscribed from automated WhatsApp messages. Reply START to resume.',
        updated_by_user_id TEXT NOT NULL DEFAULT '',
        updated_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_opt_outs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'opt_out',
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'webhook',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_opt_out_agency_phone ON whatsapp_opt_outs(agency_id, phone);`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_opt_out_state ON whatsapp_opt_outs(agency_id, state);`
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_outbound_queue (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'other',
        recipient_phone TEXT NOT NULL DEFAULT '',
        body_preview TEXT NOT NULL DEFAULT '',
        template_name TEXT NOT NULL DEFAULT '',
        template_status TEXT NOT NULL DEFAULT 'not_applicable',
        status TEXT NOT NULL DEFAULT 'queued',
        credential_source TEXT NOT NULL DEFAULT 'none',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        wa_message_id TEXT NOT NULL DEFAULT '',
        related_type TEXT NOT NULL DEFAULT '',
        related_id TEXT NOT NULL DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT '',
        processed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_queue_agency_status ON whatsapp_outbound_queue(agency_id, status);`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_queue_agency_kind ON whatsapp_outbound_queue(agency_id, kind);`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_queue_created ON whatsapp_outbound_queue(created_at);`
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_templates (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        name TEXT NOT NULL,
        language_code TEXT NOT NULL DEFAULT 'en',
        category TEXT NOT NULL DEFAULT 'UTILITY',
        status TEXT NOT NULL DEFAULT 'unknown',
        last_synced_at TIMESTAMPTZ,
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_templates_agency_name_lang ON whatsapp_templates(agency_id, name, language_code);`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_wa_templates_agency_status ON whatsapp_templates(agency_id, status);`
    );

    // ---------------------------------------------------------------------
    // Multi-rail payments, STK Push, landlord payouts, bulk intake and the
    // 3-stage receipt log (drizzle/0008). Additive: every statement below is
    // IF NOT EXISTS, so replaying the bootstrap is a no-op.
    // ---------------------------------------------------------------------
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS payment_modes TEXT NOT NULL DEFAULT 'mpesa_send_money,mpesa_paybill,cash';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS receiving_mode_default TEXT NOT NULL DEFAULT 'paybill';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS till_number TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS bank_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS bank_code TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS bank_account_number TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS bank_account_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS collection_mode_default TEXT NOT NULL DEFAULT 'agency_collected_remit';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stk_enabled BOOLEAN NOT NULL DEFAULT FALSE;`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stk_shortcode TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stk_shortcode_type TEXT NOT NULL DEFAULT 'CustomerPayBillOnline';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS collection_mode TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_mode TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_paybill TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_till TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_bank_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_bank_code TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_bank_account TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS receiving_account_ref TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_paybill TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_till TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_bank_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_bank_code TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_bank_account TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_responsibility TEXT NOT NULL DEFAULT 'tenant';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS power_responsibility TEXT NOT NULL DEFAULT 'tenant';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS house_rules TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS announcements TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_arrears NUMERIC(12,2) NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS current_power_bill NUMERIC(12,2) NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_billing_month TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_meter_no TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_token TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_mode TEXT NOT NULL DEFAULT 'mpesa_send_money';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS receiving_mode TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS charge_type TEXT NOT NULL DEFAULT 'rent';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS rent_amount DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS water_amount DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS power_amount DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS penalty_amount DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS collection_mode TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stk_push_request_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS intake_row_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS submission_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS collection_mode TEXT NOT NULL DEFAULT 'agency_collected_remit';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS payout_batch_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS commission_base DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS expenses_amount DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS net_landlord_payable DOUBLE PRECISION NOT NULL DEFAULT 0;`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS approved_by_user_id TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS approved_by_name TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS approved_at TEXT NOT NULL DEFAULT '';`
    );
    await client.query(
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';`
    );

    await client.query(`
CREATE TABLE IF NOT EXISTS "agency_receiving_accounts" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "rail" TEXT NOT NULL DEFAULT 'paybill',
  "label" TEXT NOT NULL DEFAULT '',
  "business_no" TEXT NOT NULL DEFAULT '',
  "account_no" TEXT NOT NULL DEFAULT '',
  "account_ref_rule" TEXT NOT NULL DEFAULT '',
  "bank_name" TEXT NOT NULL DEFAULT '',
  "bank_code" TEXT NOT NULL DEFAULT '',
  "bank_account_name" TEXT NOT NULL DEFAULT '',
  "bank_account_number" TEXT NOT NULL DEFAULT '',
  "is_default" BOOLEAN NOT NULL DEFAULT FALSE,
  "stk_capable" BOOLEAN NOT NULL DEFAULT FALSE,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "notes" TEXT NOT NULL DEFAULT '',
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "updated_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_receiving_accounts_agency" ON "agency_receiving_accounts"("agency_id","rail");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_receiving_accounts_default" ON "agency_receiving_accounts"("agency_id","is_default");
    `);
    await client.query(`
CREATE TABLE IF NOT EXISTS "stk_push_requests" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "plot_id" TEXT NOT NULL DEFAULT '',
  "tenant_id" TEXT NOT NULL DEFAULT '',
  "charge_type" TEXT NOT NULL DEFAULT 'rent',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "phone" TEXT NOT NULL DEFAULT '',
  "destination" TEXT NOT NULL DEFAULT 'paybill',
  "destination_ref" TEXT NOT NULL DEFAULT '',
  "account_reference" TEXT NOT NULL DEFAULT '',
  "fallback_mode" TEXT NOT NULL DEFAULT 'stk',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "merchant_request_id" TEXT NOT NULL DEFAULT '',
  "checkout_request_id" TEXT NOT NULL DEFAULT '',
  "result_code" TEXT NOT NULL DEFAULT '',
  "result_desc" TEXT NOT NULL DEFAULT '',
  "mpesa_receipt_number" TEXT NOT NULL DEFAULT '',
  "payment_id" TEXT NOT NULL DEFAULT '',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_queried_at" TIMESTAMPTZ,
  "requested_by_name" TEXT NOT NULL DEFAULT '',
  "completed_at" TIMESTAMPTZ,
  "notes" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);
    await client.query(`
DROP INDEX IF EXISTS "uq_stk_checkout_request";
CREATE UNIQUE INDEX IF NOT EXISTS "uq_stk_checkout_request" ON "stk_push_requests"("agency_id","checkout_request_id") WHERE "checkout_request_id" <> '';
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_stk_agency_status" ON "stk_push_requests"("agency_id","status");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_stk_agency_tenant" ON "stk_push_requests"("agency_id","tenant_id");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_stk_receipt" ON "stk_push_requests"("agency_id","mpesa_receipt_number");
    `);
    await client.query(`
CREATE TABLE IF NOT EXISTS "landlord_payout_batches" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "plot_id" TEXT NOT NULL DEFAULT '',
  "landlord_name" TEXT NOT NULL DEFAULT '',
  "landlord_phone" TEXT NOT NULL DEFAULT '',
  "billing_period" TEXT NOT NULL DEFAULT '',
  "collection_mode" TEXT NOT NULL DEFAULT 'agency_collected_remit',
  "gross_collected" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "rent_collected" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "commission_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "commission_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "expenses_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "net_landlord_payable" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "payout_rail" TEXT NOT NULL DEFAULT '',
  "payout_destination" TEXT NOT NULL DEFAULT '',
  "reference_code" TEXT NOT NULL DEFAULT '',
  "paid_at" TEXT NOT NULL DEFAULT '',
  "approved_by_user_id" TEXT NOT NULL DEFAULT '',
  "approved_by_name" TEXT NOT NULL DEFAULT '',
  "approved_at" TEXT NOT NULL DEFAULT '',
  "rejection_reason" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payout_batch_plot_period" ON "landlord_payout_batches"("agency_id","plot_id","billing_period");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_payout_batch_agency_status" ON "landlord_payout_batches"("agency_id","status");
    `);
    await client.query(`
CREATE TABLE IF NOT EXISTS "payment_intake_rows" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "batch_id" TEXT NOT NULL DEFAULT '',
  "raw_line" TEXT NOT NULL DEFAULT '',
  "mpesa_code" TEXT NOT NULL DEFAULT '',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "sender_name" TEXT NOT NULL DEFAULT '',
  "sender_phone" TEXT NOT NULL DEFAULT '',
  "account_reference" TEXT NOT NULL DEFAULT '',
  "payment_date" TEXT NOT NULL DEFAULT '',
  "detected_rail" TEXT NOT NULL DEFAULT '',
  "matched_tenant_id" TEXT NOT NULL DEFAULT '',
  "matched_plot_id" TEXT NOT NULL DEFAULT '',
  "matched_tenant_name" TEXT NOT NULL DEFAULT '',
  "match_strategy" TEXT NOT NULL DEFAULT 'none',
  "status" TEXT NOT NULL DEFAULT 'unmatched',
  "reasons" TEXT NOT NULL DEFAULT '',
  "ledger_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "payment_id" TEXT NOT NULL DEFAULT '',
  "submitted_by_role" TEXT NOT NULL DEFAULT 'admin',
  "submitted_by_name" TEXT NOT NULL DEFAULT '',
  "reviewed_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_intake_agency_code_hash" ON "payment_intake_rows"("agency_id","mpesa_code","raw_line");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_intake_agency_status" ON "payment_intake_rows"("agency_id","status");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_intake_batch" ON "payment_intake_rows"("batch_id");
    `);
    await client.query(`
CREATE TABLE IF NOT EXISTS "receipt_stage_events" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "payment_id" TEXT NOT NULL DEFAULT '',
  "submission_id" TEXT NOT NULL DEFAULT '',
  "stage" TEXT NOT NULL,
  "previous_stage" TEXT NOT NULL DEFAULT '',
  "actor_role" TEXT NOT NULL DEFAULT '',
  "actor_name" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "verification_code" TEXT NOT NULL DEFAULT '',
  "notice_status" TEXT NOT NULL DEFAULT 'not_requested',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_receipt_stage_event" ON "receipt_stage_events"("agency_id","payment_id","stage","submission_id");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_receipt_stage_payment" ON "receipt_stage_events"("payment_id");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_receipt_stage_agency" ON "receipt_stage_events"("agency_id","stage");
    `);

    // ---------------------------------------------------------------------
    // Signature & stamp vault + e-signing (tenancy / management agreements).
    // Additive only — no existing table is altered destructively.
    // ---------------------------------------------------------------------
    for (const statement of [
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "approved_at" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "approved_by_role" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signature_snapshot" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signer_name" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signer_title" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_stamp_json" TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signature_snapshot" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_stamp_json" TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signed_at" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signed_by_name" TEXT NOT NULL DEFAULT ''`,
    ]) {
      await client.query(statement);
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS signature_vault (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        signer_type TEXT NOT NULL DEFAULT 'agency',
        signer_key TEXT NOT NULL DEFAULT '',
        signer_name TEXT NOT NULL DEFAULT '',
        signature_title TEXT NOT NULL DEFAULT '',
        signature_url TEXT NOT NULL DEFAULT '',
        signature_kind TEXT NOT NULL DEFAULT '',
        typed_signature TEXT NOT NULL DEFAULT '',
        stamp_mode TEXT NOT NULL DEFAULT 'none',
        stamp_image_url TEXT NOT NULL DEFAULT '',
        stamp_entity_name TEXT NOT NULL DEFAULT '',
        stamp_tagline TEXT NOT NULL DEFAULT '',
        stamp_registration TEXT NOT NULL DEFAULT '',
        stamp_box_text TEXT NOT NULL DEFAULT '',
        stamp_color TEXT NOT NULL DEFAULT '#0F3D2E',
        stamp_rotation INTEGER NOT NULL DEFAULT -6,
        stamp_opacity DOUBLE PRECISION NOT NULL DEFAULT 0.9,
        saved_at TEXT NOT NULL DEFAULT '',
        saved_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_signature_vault_signer" ON "signature_vault"("agency_id","signer_type","signer_key");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_signature_vault_agency" ON "signature_vault"("agency_id","signer_type");
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS esign_documents (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        doc_type TEXT NOT NULL DEFAULT 'tenancy',
        reference TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        plot_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL DEFAULT '',
        landlord_name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        payload_json TEXT NOT NULL DEFAULT '{}',
        terms_text TEXT NOT NULL DEFAULT '',
        document_hash TEXT NOT NULL DEFAULT '',
        agreement_id TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        issued_at TEXT NOT NULL DEFAULT '',
        executed_at TEXT NOT NULL DEFAULT '',
        voided_at TEXT NOT NULL DEFAULT '',
        void_reason TEXT NOT NULL DEFAULT '',
        locked BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_reference" ON "esign_documents"("agency_id","reference");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_esign_agency_status" ON "esign_documents"("agency_id","status");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_esign_plot" ON "esign_documents"("plot_id");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_esign_tenant" ON "esign_documents"("tenant_id");
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS esign_tokens (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL REFERENCES esign_documents(id) ON DELETE CASCADE,
        party TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        token_tail TEXT NOT NULL DEFAULT '',
        expires_at TIMESTAMPTZ,
        used_at TEXT NOT NULL DEFAULT '',
        revoked_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_token_hash" ON "esign_tokens"("token_hash");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_esign_token_document" ON "esign_tokens"("document_id","party");
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS esign_signatures (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL REFERENCES esign_documents(id) ON DELETE CASCADE,
        party TEXT NOT NULL,
        signer_name TEXT NOT NULL DEFAULT '',
        signer_role TEXT NOT NULL DEFAULT '',
        signature_kind TEXT NOT NULL DEFAULT 'typed',
        signature_snapshot TEXT NOT NULL DEFAULT '',
        stamp_snapshot_json TEXT NOT NULL DEFAULT '{}',
        document_hash TEXT NOT NULL DEFAULT '',
        signature_hash TEXT NOT NULL DEFAULT '',
        token_id TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_signature_party" ON "esign_signatures"("document_id","party");
    `);
    await client.query(`
CREATE INDEX IF NOT EXISTS "idx_esign_signature_agency" ON "esign_signatures"("agency_id","document_id");
    `);

    // ---------------------------------------------------------------------
    // Eviction / notice-to-vacate register and water bill reminder log.
    // Additive only: no existing table is altered destructively.
    // ---------------------------------------------------------------------
    await client.query(`
      CREATE TABLE IF NOT EXISTS eviction_notices (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        notice_ref TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        plot_id TEXT NOT NULL,
        unit_number TEXT NOT NULL DEFAULT '',
        breach_category TEXT NOT NULL DEFAULT 'non_payment',
        breach_details TEXT NOT NULL DEFAULT '',
        notice_days INTEGER NOT NULL DEFAULT 30,
        issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
        vacate_date DATE NOT NULL DEFAULT CURRENT_DATE,
        arrears_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
        water_arrears_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
        delivery_channel TEXT NOT NULL DEFAULT 'whatsapp',
        whatsapp_message_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        notice_body TEXT NOT NULL DEFAULT '',
        sent_at TIMESTAMPTZ,
        remedied_at TIMESTAMPTZ,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS water_reminders (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        tenant_id TEXT NOT NULL,
        plot_id TEXT NOT NULL,
        unit_number TEXT NOT NULL DEFAULT '',
        reminder_type TEXT NOT NULL DEFAULT 'new_bill',
        billing_month TEXT NOT NULL DEFAULT '',
        current_bill_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        arrears_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        total_water_due NUMERIC(12,2) NOT NULL DEFAULT 0,
        delivery_channel TEXT NOT NULL DEFAULT 'whatsapp',
        whatsapp_message_id TEXT NOT NULL DEFAULT '',
        message_body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'sent',
        sent_at TIMESTAMPTZ,
        settled_at TIMESTAMPTZ,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Admission control: the application validates dates, but a legacy row
    // must never be able to store a vacate date before its issue date.
    //
    // Both statements are idempotent:
    //   • DROP … IF EXISTS is already a no-op when the legacy constraint is gone
    //   • the ADD is guarded by pg_constraint, so re-running bootstrap on a
    //     database that already has chk_eviction_notice_days cannot raise 42710
    // Each also runs inside a savepoint (runOptionalStatement) so even a
    // genuinely unexpected failure cannot abort the bootstrap transaction.
    await runOptionalStatement(
      client,
      "drop legacy eviction window constraint",
      `ALTER TABLE eviction_notices DROP CONSTRAINT IF EXISTS chk_eviction_notice_window`
    );

    await runOptionalStatement(
      client,
      "eviction notice days check constraint",
      `
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_eviction_notice_days'
              AND conrelid = 'eviction_notices'::regclass
          ) THEN
            ALTER TABLE eviction_notices
              ADD CONSTRAINT chk_eviction_notice_days
              CHECK (notice_days BETWEEN 0 AND 365);
          END IF;
        END
        $$;
      `
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_messages (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        direction TEXT NOT NULL DEFAULT 'outbound',
        wa_message_id TEXT NOT NULL DEFAULT '',
        related_type TEXT NOT NULL DEFAULT '',
        related_id TEXT NOT NULL DEFAULT '',
        recipient_phone TEXT NOT NULL DEFAULT '',
        template_name TEXT NOT NULL DEFAULT '',
        body_preview TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        error TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT 'cloud',
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Zero-shell column safety upgrades for existing deployments
    const columnGuards = [
      // Agencies branding & SaaS columns
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS slug TEXT NOT NULL DEFAULT 'ambua-nest'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT 'Ambua Nest Realty'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS secondary_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS paybill_number TEXT NOT NULL DEFAULT '522533'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS account_prefix TEXT NOT NULL DEFAULT 'AMBUA'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS paybill_notes TEXT NOT NULL DEFAULT 'Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name. Rent due by the 5th–10th monthly cycle.'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS receipt_thank_you_note TEXT NOT NULL DEFAULT 'Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty.'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS logo_scale INTEGER NOT NULL DEFAULT 100`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_mode TEXT NOT NULL DEFAULT 'generated'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_image_url TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_title TEXT NOT NULL DEFAULT 'AMBUA NEST REALTY'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_subtitle TEXT NOT NULL DEFAULT 'ELDORET • OFFICIAL'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_footer TEXT NOT NULL DEFAULT 'PAID & VERIFIED'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_color TEXT NOT NULL DEFAULT '#0F3D2E'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_border_style TEXT NOT NULL DEFAULT 'double-circle'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_rotation INTEGER NOT NULL DEFAULT -8`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_opacity DOUBLE PRECISION NOT NULL DEFAULT 0.88`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_position TEXT NOT NULL DEFAULT 'bottom-right'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS stamp_scale INTEGER NOT NULL DEFAULT 100`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS agent_signature_name TEXT NOT NULL DEFAULT 'Ambua Nest Managing Agent'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS agent_signature_title TEXT NOT NULL DEFAULT 'Authorized Managing Agent'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS agent_signature_url TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS whatsapp_auto_send BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS show_approval_stamp_on_receipts BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS plan_tier TEXT NOT NULL DEFAULT 'starter_1000'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'active'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS trial_started_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS trial_ends_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS monthly_plan_price DOUBLE PRECISION NOT NULL DEFAULT 1000`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS show_powered_by BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS owner_name TEXT NOT NULL DEFAULT 'Ambua Nest Admin'`,
      // Multi-tenant SaaS: owner identity, plan control, compliance details
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS is_platform_owner BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS max_units_limit INTEGER NOT NULL DEFAULT 100`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_paybill_business_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_paybill_account_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS whatsapp_mode TEXT NOT NULL DEFAULT 'shared_platform'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS business_reg_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS kra_pin TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS contact_email TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS registered_address TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS accounting_year_end TEXT NOT NULL DEFAULT '12-31'`,
      // Plots caretaker & metadata columns
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS landlord_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS total_units INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`,
      // Strict Multi-Agency Isolation agency_id columns on all child tables
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      `ALTER TABLE tenant_messages ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      `ALTER TABLE backup_logs ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency'`,
      // Audit trail: which portal acted, within which scope, and what changed.
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_portal TEXT NOT NULL DEFAULT 'admin'`,
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_scope TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS before_json TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS after_json TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT ''`,
      // Ledger rows remember which ingestion event produced them (idempotency).
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS ingestion_event_id TEXT NOT NULL DEFAULT ''`,
      // Tenants columns
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS id_number TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS arrears_brought_forward DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS lockout_active BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS lockout_penalty_due DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS agreement_fee_paid BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS move_in_date TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`,
      // Water account (multi-unit plots with separately metered tenants)
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_arrears NUMERIC(12,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS current_water_bill NUMERIC(12,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_billing_month TEXT NOT NULL DEFAULT ''`,
      // Per-unit water account (own meter); blank = use the plot's default
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_account_no TEXT NOT NULL DEFAULT ''`,
      // Water Paybill settings per property (plot)
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_paybill_business_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_paybill_account_no TEXT NOT NULL DEFAULT ''`,
      // Payments deduplication, bank verification & automated WhatsApp receipt status columns
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'M-Pesa'`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS raw_message_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_verified BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_verified_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp_receipt_status TEXT NOT NULL DEFAULT 'manual_ready'`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp_receipt_sent_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp_receipt_error TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp_receipt_message_id TEXT NOT NULL DEFAULT ''`,
      // Agreements approval, stamping, signing & versioning columns
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS signed_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS sign_token TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS workflow_stage TEXT NOT NULL DEFAULT 'executed'`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS requires_caretaker_approval BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS caretaker_approved_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS caretaker_approved_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS caretaker_notes TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS agent_stamped_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS agent_stamped_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS landlord_stamped_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS landlord_stamped_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS landlord_stamp_label TEXT NOT NULL DEFAULT 'LANDLORD APPROVED'`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS tenant_signed_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS tenant_sign_method TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS tenant_signature_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS tenant_signature_data TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS signed_file_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS signed_file_url TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS agreement_date TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS rent_due_day INTEGER NOT NULL DEFAULT 10`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS rent_due_time TEXT NOT NULL DEFAULT '5:00 PM'`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS lockout_penalty DOUBLE PRECISION NOT NULL DEFAULT 1000`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS agreement_fee DOUBLE PRECISION NOT NULL DEFAULT 1000`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS notice_period_days INTEGER NOT NULL DEFAULT 30`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS locked_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS locked_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE agreements ADD COLUMN IF NOT EXISTS version_history_json TEXT NOT NULL DEFAULT '[]'`,
      // Remittances
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS stamp_label TEXT NOT NULL DEFAULT 'COLLECTED & REMITTED TO LANDLORD'`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS reference_code TEXT NOT NULL DEFAULT ''`,
    ];

    for (const stmt of columnGuards) {
      await client.query(stmt);
    }

    /**
     * Phase 2 upgrades — mirror of `sql/002_phase2_upgrades.sql`.
     *
     * Caretaker toggle + stamps, the 3-stage payment approval lifecycle,
     * commission-proof paste columns, and the three new tables (commission
     * proofs, landlord management agreements, receipt-verification tokens).
     * Everything is additive and IF NOT EXISTS, so replaying a deploy is a
     * no-op. Tables are created before the column statements that touch them.
     */
    const phase2Tables = [
      `CREATE TABLE IF NOT EXISTS commission_proofs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        remittance_id TEXT NOT NULL DEFAULT '',
        plot_id TEXT NOT NULL DEFAULT '',
        billing_period TEXT NOT NULL DEFAULT '',
        raw_message TEXT NOT NULL DEFAULT '',
        mpesa_code TEXT NOT NULL DEFAULT '',
        amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        message_at TEXT NOT NULL DEFAULT '',
        verified_by TEXT NOT NULL DEFAULT '',
        verified_at TEXT NOT NULL DEFAULT '',
        stamp_label TEXT NOT NULL DEFAULT 'COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS landlord_agreements (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        landlord_name TEXT NOT NULL DEFAULT '',
        landlord_phone TEXT NOT NULL DEFAULT '',
        landlord_id_ref TEXT NOT NULL DEFAULT '',
        plot_ids_json TEXT NOT NULL DEFAULT '[]',
        plot_names_json TEXT NOT NULL DEFAULT '[]',
        management_fee_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
        payout_day INTEGER NOT NULL DEFAULT 11,
        payout_rules TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending_signature',
        sign_token TEXT NOT NULL DEFAULT '',
        sign_token_hash TEXT NOT NULL DEFAULT '',
        signer_name TEXT NOT NULL DEFAULT '',
        signer_phone TEXT NOT NULL DEFAULT '',
        signature_data TEXT NOT NULL DEFAULT '',
        signature_method TEXT NOT NULL DEFAULT '',
        signed_at TEXT NOT NULL DEFAULT '',
        document_hash TEXT NOT NULL DEFAULT '',
        signed_ip_hash TEXT NOT NULL DEFAULT '',
        effective_from TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS receipt_verifications (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        payment_id TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL DEFAULT '',
        scope TEXT NOT NULL DEFAULT 'receipt',
        issued_by TEXT NOT NULL DEFAULT '',
        expires_at TEXT NOT NULL DEFAULT '',
        revoked_at TEXT NOT NULL DEFAULT '',
        view_count INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ];
    for (const stmt of phase2Tables) {
      await client.query(stmt);
    }

    const phase2ColumnGuards = [
      // 1. Per-plot caretaker toggle + caretaker stamp metadata
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS has_caretaker BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_stamp_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_stamp_title TEXT NOT NULL DEFAULT 'CARETAKER / CLERK'`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_seal_url TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_signature_code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5`,
      // 2. 3-stage payment approval lifecycle
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_stage TEXT NOT NULL DEFAULT 'final_approved'`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS verification_code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage1_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage1_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage2_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage2_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage3_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage3_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage_receipt_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS credit_applied DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS void_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS offline_ticked_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS offline_ticked_by TEXT NOT NULL DEFAULT ''`,
      // 2b. Split allocations, deposit category and void attribution (0012)
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by_user_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS split_group_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS split_parent_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE payments ADD COLUMN IF NOT EXISTS deposit_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      // 3. Commission proof paste & agency counter-stamp
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS due_date TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS arrears_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS deduction_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_raw_message TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_code TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_message_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS verified_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE remittances ADD COLUMN IF NOT EXISTS verified_by TEXT NOT NULL DEFAULT ''`,
      // 5. Brand scrub: the sole official name is Ambua Nest Realty
      `UPDATE agencies SET display_name = 'Ambua Nest Realty' WHERE display_name = 'Eldoret House Finder'`,
      `ALTER TABLE agencies ALTER COLUMN display_name SET DEFAULT 'Ambua Nest Realty'`,
      `UPDATE agencies SET receipt_thank_you_note = REPLACE(receipt_thank_you_note, ' (Eldoret House Finder)', '') WHERE receipt_thank_you_note LIKE '% (Eldoret House Finder)%'`,
    ];
    for (const stmt of phase2ColumnGuards) {
      await client.query(stmt);
    }

    /**
     * 0012: both M-Pesa unique indexes must ignore split allocations (they share
     * one verified transaction code) and voided rows. An index built before that
     * rule existed is dropped here and rebuilt below with the new predicate.
     */
    await runOptionalStatement(
      client,
      "drop pre-0012 M-Pesa unique indexes",
      `DO $$
       DECLARE stale RECORD;
       BEGIN
         FOR stale IN
           SELECT indexname FROM pg_indexes
           WHERE schemaname = current_schema()
             AND indexname IN ('uq_payments_mpesa_code_live', 'uq_payments_agency_mpesa_code')
             AND (indexdef NOT LIKE '%split_parent_id%' OR indexdef NOT LIKE '%approval_stage%')
         LOOP
           EXECUTE format('DROP INDEX IF EXISTS %I', stale.indexname);
         END LOOP;
       END $$`
    );

    /**
     * 4. Partial unique index on live M-Pesa codes (VOIDs excluded).
     *
     * Pre-checked inside the DO block: if historical duplicates exist, the
     * index is skipped with a WARNING rather than aborting the boot.
     */
    await runOptionalStatement(
      client,
      "phase2 live mpesa code unique index",
      `DO $$
       DECLARE duplicate_codes INTEGER;
       BEGIN
         SELECT COUNT(*) INTO duplicate_codes FROM (
           SELECT mpesa_code FROM payments
           WHERE COALESCE(mpesa_code, '') <> '' AND approval_stage <> 'voided'
             AND split_parent_id = ''
           GROUP BY mpesa_code HAVING COUNT(*) > 1
         ) duplicates;
         IF duplicate_codes = 0 THEN
           CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_mpesa_code_live
             ON payments(mpesa_code)
             WHERE COALESCE(mpesa_code, '') <> '' AND approval_stage <> 'voided'
               AND split_parent_id = '';
         ELSE
           RAISE WARNING 'Skipped uq_payments_mpesa_code_live: % duplicate live M-Pesa code(s)', duplicate_codes;
         END IF;
       END $$`
    );

    // Performance indexes
    const indexStatements = [
      `CREATE INDEX IF NOT EXISTS idx_plots_agency_id ON plots(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_plots_name ON plots(name)`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_plot_id ON tenants(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_plot_id ON payments(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_tenant_id ON payments(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_billing_period ON payments(billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_mpesa_code ON payments(mpesa_code)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_msg_hash ON payments(raw_message_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_agreements_plot_id ON agreements(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agreements_tenant_id ON agreements(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agreements_sign_token ON agreements(sign_token)`,
      `CREATE INDEX IF NOT EXISTS idx_vacate_notices_agency_id ON vacate_notices(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_vacate_notices_tenant_id ON vacate_notices(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_vacate_notices_sign_token ON vacate_notices(sign_token)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_sub_agency ON mpesa_submissions(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_sub_code ON mpesa_submissions(mpesa_code)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_sub_hash ON mpesa_submissions(message_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_sub_status ON mpesa_submissions(status)`,
      `CREATE INDEX IF NOT EXISTS idx_bank_messages_agency ON bank_messages(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_bank_messages_hash ON bank_messages(message_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_reminder_runs_agency ON reminder_runs(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_sys_notif_agency ON system_notifications(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_sys_notif_role ON system_notifications(recipient_role)`,
      `CREATE INDEX IF NOT EXISTS idx_remittances_plot_id ON remittances(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_remittances_period ON remittances(billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_tenant_messages_tenant_id ON tenant_messages(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tenant_messages_plot_id ON tenant_messages(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_house_inspections_agency_id ON house_inspections(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_house_inspections_tenant_id ON house_inspections(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_house_inspections_agreement_id ON house_inspections(agreement_id)`,
      `CREATE INDEX IF NOT EXISTS idx_inspection_photos_inspection_id ON inspection_photos(inspection_id)`,
      `CREATE INDEX IF NOT EXISTS idx_inspection_photos_tenant_id ON inspection_photos(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_inspection_photos_phase ON inspection_photos(phase)`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_agency_id ON tenants(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_agency_id ON payments(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agreements_agency_id ON agreements(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_remittances_agency_id ON remittances(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tenant_messages_agency_id ON tenant_messages(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_backup_logs_agency ON backup_logs(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_wa_ai_logs_agency ON whatsapp_ai_logs(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_wa_ai_logs_role ON whatsapp_ai_logs(verified_role)`,
      `CREATE INDEX IF NOT EXISTS idx_mgmt_letters_agency ON management_letters(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_agency ON audit_logs(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id)`,
      // Session & portal access indexes (additive)
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_token_hash ON auth_sessions(token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_agency ON auth_sessions(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_role ON auth_sessions(role)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_codes_hash ON portal_access_codes(code_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_portal_codes_agency ON portal_access_codes(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_portal_codes_role ON portal_access_codes(role)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_events_agency ON auth_events(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_events_event ON auth_events(event)`,
      `CREATE INDEX IF NOT EXISTS idx_auth_events_created ON auth_events(created_at)`,
      // M-Pesa ingestion ledger (partial unique indexes = double-credit guard)
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_ing_agency_receipt ON mpesa_ingestion_events(agency_id, mpesa_receipt_number) WHERE mpesa_receipt_number <> ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_ing_agency_hash ON mpesa_ingestion_events(agency_id, fallback_hash) WHERE fallback_hash <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_ing_agency_status ON mpesa_ingestion_events(agency_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_ing_tenant ON mpesa_ingestion_events(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_ing_created ON mpesa_ingestion_events(created_at)`,
      // Eviction notices & water reminders (additive)
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_eviction_notices_agency_ref ON eviction_notices(agency_id, notice_ref)`,
      `CREATE INDEX IF NOT EXISTS idx_eviction_notices_tenant ON eviction_notices(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_eviction_notices_status ON eviction_notices(status)`,
      `CREATE INDEX IF NOT EXISTS idx_eviction_notices_agency ON eviction_notices(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_eviction_notices_plot ON eviction_notices(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_eviction_notices_created ON eviction_notices(created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_water_reminders_tenant ON water_reminders(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_water_reminders_agency ON water_reminders(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_water_reminders_plot ON water_reminders(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_water_reminders_status ON water_reminders(status)`,
      `CREATE INDEX IF NOT EXISTS idx_water_reminders_created ON water_reminders(created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_water_arrears ON tenants(water_arrears)`,
      // SaaS invites & portal links (additive)
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_invites_token ON agency_invites(invite_token)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_invites_created ON agency_invites(created_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_links_token ON portal_access_links(token_hash)`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS token TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_portal_links_agency ON portal_access_links(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_portal_links_plot ON portal_access_links(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_portal_links_tenant ON portal_access_links(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_portal_links_role ON portal_access_links(role)`,
      `CREATE INDEX IF NOT EXISTS idx_maintenance_agency ON maintenance_requests(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_maintenance_plot ON maintenance_requests(plot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_maintenance_status ON maintenance_requests(status)`,
      `CREATE INDEX IF NOT EXISTS idx_maintenance_created ON maintenance_requests(created_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agencies_slug ON agencies(slug)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agencies_owner_email ON agencies(lower(owner_email)) WHERE owner_email <> ''`,
      // WhatsApp delivery log
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_msg_agency_message ON whatsapp_messages(agency_id, wa_message_id) WHERE wa_message_id <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_wa_msg_agency_status ON whatsapp_messages(agency_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_wa_msg_related ON whatsapp_messages(related_type, related_id)`,
      `CREATE INDEX IF NOT EXISTS idx_wa_msg_created ON whatsapp_messages(created_at)`,
      // Audit trail filters
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at)`,
      // Phase 2 — commission proofs, landlord agreements, receipt verification
      `CREATE INDEX IF NOT EXISTS idx_commission_proofs_agency ON commission_proofs(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_commission_proofs_remittance ON commission_proofs(remittance_id)`,
      `CREATE INDEX IF NOT EXISTS idx_commission_proofs_code ON commission_proofs(mpesa_code)`,
      `CREATE INDEX IF NOT EXISTS idx_landlord_agreements_agency ON landlord_agreements(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_landlord_agreements_status ON landlord_agreements(status)`,
      `CREATE INDEX IF NOT EXISTS idx_landlord_agreements_token_hash ON landlord_agreements(sign_token_hash)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_verifications_hash ON receipt_verifications(token_hash) WHERE token_hash <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_receipt_verifications_payment ON receipt_verifications(payment_id)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_approval_stage ON payments(approval_stage)`,
      `CREATE INDEX IF NOT EXISTS idx_payments_verification_code ON payments(verification_code)`,
    ];

    // Indexes are performance (and, for the unique ones, extra safety) — they
    // are never worth taking the deployment down for. Each runs in its own
    // savepoint: a duplicate-key/unsupported-index error is logged and skipped
    // instead of poisoning the transaction (25P02) and blocking every table.
    let skippedIndexes = 0;
    for (const idx of indexStatements) {
      const ok = await runOptionalStatement(client, "index", idx);
      if (!ok) skippedIndexes += 1;
    }
    if (skippedIndexes > 0) {
      console.warn(
        `[Ambua Nest Bootstrap] ${skippedIndexes} index statement(s) were skipped; ` +
          "queries still work, duplicate protection stays at application level."
      );
    }

    /**
     * Ledger-level double-credit guard.
     *
     * Live deployments may already contain duplicate (or blank) M-Pesa codes
     * from before reconciliation existed, so the unique index is only created
     * when the existing rows allow it. Nothing is deleted: if duplicates are
     * found we log them and leave the application-level dedup in charge.
     */
    const dupes = await runOptionalSelect<{ n: number; mpesa_code: string }>(
      client,
      "payments duplicate M-Pesa scan",
      `
        SELECT agency_id, mpesa_code, COUNT(*)::int AS n
        FROM payments
        WHERE mpesa_code <> '' AND approval_stage <> 'voided' AND split_parent_id = ''
        GROUP BY agency_id, mpesa_code
        HAVING COUNT(*) > 1
        LIMIT 5
      `
    );

    if (dupes && dupes.length > 0) {
      console.warn(
        "[Ambua Nest Bootstrap] Existing duplicate M-Pesa codes found in payments; " +
          "unique ledger index skipped (application-level dedup stays active):",
        dupes
      );
    } else {
      await runOptionalStatement(
        client,
        "payments mpesa_code unique index",
        `
          CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_agency_mpesa_code
          ON payments(agency_id, mpesa_code)
          WHERE mpesa_code <> '' AND approval_stage <> 'voided' AND split_parent_id = ''
        `
      );
    }

    // Drop immutability triggers cleanly before safe schema backfills; recreated below
    await client.query(`DROP TRIGGER IF EXISTS trg_agreements_immutable ON agreements`);
    await client.query(`DROP TRIGGER IF EXISTS trg_inspection_photos_immutable ON inspection_photos`);
    await client.query(`DROP TRIGGER IF EXISTS trg_house_inspections_immutable ON house_inspections`);

    // Backfill agency_id on child tables from their parent plot for strict multi-agency isolation
    await client.query(`
      UPDATE tenants t SET agency_id = p.agency_id FROM plots p
      WHERE t.plot_id = p.id AND t.agency_id IS DISTINCT FROM p.agency_id
    `);
    await client.query(`
      UPDATE payments pay SET agency_id = p.agency_id FROM plots p
      WHERE pay.plot_id = p.id AND pay.agency_id IS DISTINCT FROM p.agency_id
    `);
    await client.query(`
      UPDATE agreements a SET agency_id = p.agency_id FROM plots p
      WHERE a.plot_id = p.id AND a.agency_id IS DISTINCT FROM p.agency_id
    `);
    await client.query(`
      UPDATE remittances r SET agency_id = p.agency_id FROM plots p
      WHERE r.plot_id = p.id AND r.agency_id IS DISTINCT FROM p.agency_id
    `);
    await client.query(`
      UPDATE tenant_messages m SET agency_id = p.agency_id FROM plots p
      WHERE m.plot_id = p.id AND m.agency_id IS DISTINCT FROM p.agency_id
    `);

    // Backfill sign_token, agreement_date, tenant_signed_at & locked flag on legacy executed agreements
    await client.query(`
      UPDATE agreements
      SET
        sign_token = CASE WHEN sign_token = '' OR sign_token IS NULL THEN 'agr-' || md5(id || '-' || start_date) ELSE sign_token END,
        agreement_date = CASE WHEN agreement_date = '' OR agreement_date IS NULL THEN COALESCE(NULLIF(signed_at, ''), start_date) ELSE agreement_date END,
        tenant_signed_at = CASE WHEN workflow_stage = 'executed' AND tenant_signed_at = '' AND signed_at <> '' THEN signed_at ELSE tenant_signed_at END,
        is_locked = CASE WHEN workflow_stage = 'executed' AND (tenant_signed_at <> '' OR signed_at <> '') THEN TRUE ELSE is_locked END,
        locked_at = CASE WHEN workflow_stage = 'executed' AND (tenant_signed_at <> '' OR signed_at <> '') AND locked_at = '' THEN COALESCE(NULLIF(tenant_signed_at, ''), signed_at) ELSE locked_at END,
        locked_reason = CASE WHEN workflow_stage = 'executed' AND (tenant_signed_at <> '' OR signed_at <> '') AND locked_reason = '' THEN 'Signed & Executed Agreement' ELSE locked_reason END
      WHERE sign_token = '' OR sign_token IS NULL OR agreement_date = '' OR (workflow_stage = 'executed' AND (tenant_signed_at <> '' OR signed_at <> '') AND is_locked = FALSE)
    `);

    // Ensure primary agency is marked primary
    await client.query(
      `UPDATE agencies SET is_primary = TRUE WHERE id = $1`,
      [DEFAULT_AGENCY_ID]
    );

    // Platform owner (Ambua Nest Realty) is always the unlimited, active tenant
    // of the platform, and its Kenyan compliance details are seeded here so
    // every printed document carries the same legal identity.
    await client.query(
      `
        UPDATE agencies SET
          is_platform_owner = TRUE,
          plan_tier = 'unlimited',
          subscription_status = 'active',
          max_units_limit = 100000,
          owner_name = CASE WHEN owner_name = '' OR owner_name = 'Ambua Nest Admin'
            THEN 'Beavon Atambo' ELSE owner_name END,
          owner_phone = CASE WHEN owner_phone = '' THEN '+254 722 712 935' ELSE owner_phone END,
          business_reg_no = 'BN-P7SEBWY7',
          kra_pin = 'A017460595Z',
          contact_email = 'eldorethousefinder.helpdesk@gmail.com',
          registered_address = 'Floor 001, Room 001, Langas Road, Langas, Uasin Gishu / Eldoret West, P.O. Box 30100, 30100 - Eldoret, Kenya',
          accounting_year_end = '12-31'
        WHERE id = $1
      `,
      [DEFAULT_AGENCY_ID]
    );

    // Ensure default caretaker names on the 3 Benom plots only if currently blank
    await client.query(`
      UPDATE plots
      SET caretaker_name = 'Caretaker Daniel Kiprotich', caretaker_phone = '+254 715 602 310'
      WHERE id IN ('plot-benom-chinese', 'plot-benom-kokwas', 'plot-benom-langas-kisumu-ndogo')
        AND caretaker_name = ''
    `);

    // First-boot bootstrap seed ONLY when agencies table is completely empty
    const agencyCountRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM agencies`
    );
    const agencyCount = Number(agencyCountRes.rows[0]?.count ?? "0");

    if (agencyCount === 0) {
      const today = getTodayISO();
      const trialEnd = addDaysISO(30);

      await client.query(
        `
        INSERT INTO agencies (
          id, slug, name, display_name, default_commission_rate, currency, phone, secondary_phone,
          email, address, paybill_number, account_prefix, paybill_notes, receipt_thank_you_note,
          stamp_title, stamp_subtitle, stamp_footer, stamp_color, stamp_border_style,
          plan_tier, subscription_status, trial_started_at, trial_ends_at, monthly_plan_price,
          show_powered_by, is_primary, owner_name
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          DEFAULT_AGENCY_ID,
          "ambua-nest",
          "Ambua Nest Realty",
          "Ambua Nest Realty",
          5,
          "KES",
          "+254 718 442 910",
          "+254 722 810 430",
          "management@ambuanestrealty.co.ke",
          "Eldoret CBD, Uasin Gishu County, Kenya",
          "522533",
          "AMBUA",
          "Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name. Rent due by the 5th–10th monthly cycle.",
          "Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty.",
          "AMBUA NEST REALTY",
          "ELDORET • OFFICIAL",
          "PAID & VERIFIED",
          "#0F3D2E",
          "double-circle",
          "starter_1000",
          "active",
          today,
          trialEnd,
          1000,
          true,
          true,
          "Ambua Nest Realty Admin",
        ]
      );

      const currentPeriod = getCurrentBillingPeriod();
      const prevPeriod = getPreviousBillingPeriod();

      const seedPlots = [
        {
          id: "plot-benom-chinese",
          name: "BENOM CHINESE",
          code: "BN-CHN",
          location: "Langas / Chinese Road, Eldoret",
          landlordName: "Benedict Nyatangi",
          landlordPhone: "+254 722 810 430",
          caretakerName: "Caretaker Daniel Kiprotich",
          caretakerPhone: "+254 715 602 310",
          commissionRate: 5,
          totalUnits: 12,
          notes:
            "Residential rental block along Chinese Road under 5% management mandate.",
        },
        {
          id: "plot-benom-kokwas",
          name: "Benom kokwas",
          code: "BN-KKW",
          location: "Kokwas Estate, Eldoret",
          landlordName: "Benedict Nyatangi",
          landlordPhone: "+254 722 810 430",
          caretakerName: "Caretaker Daniel Kiprotich",
          caretakerPhone: "+254 715 602 310",
          commissionRate: 5,
          totalUnits: 10,
          notes: "Modern bedsitters and one-bedroom units in Kokwas.",
        },
        {
          id: "plot-benom-langas-kisumu-ndogo",
          name: "Benom langas kisumu ndogo",
          code: "BN-LKN",
          location: "Langas Kisumu Ndogo, Eldoret",
          landlordName: "Benedict Nyatangi",
          landlordPhone: "+254 722 810 430",
          caretakerName: "Caretaker Daniel Kiprotich",
          caretakerPhone: "+254 715 602 310",
          commissionRate: 5,
          totalUnits: 14,
          notes: "High-occupancy residential units in Langas Kisumu Ndogo.",
        },
      ];

      for (const p of seedPlots) {
        await client.query(
          `
          INSERT INTO plots (
            id, agency_id, name, code, location, landlord_name, landlord_phone,
            caretaker_name, caretaker_phone, commission_rate, total_units, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
          ON CONFLICT (id) DO NOTHING
          `,
          [
            p.id,
            DEFAULT_AGENCY_ID,
            p.name,
            p.code,
            p.location,
            p.landlordName,
            p.landlordPhone,
            p.caretakerName,
            p.caretakerPhone,
            p.commissionRate,
            p.totalUnits,
            p.notes,
          ]
        );
      }

      const seedTenants = [
        {
          id: "ten-chn-a1",
          plotId: "plot-benom-chinese",
          unitNumber: "A1",
          fullName: "Grace Wanjiku Kamau",
          phone: "0714 228 901",
          idNumber: "31849201",
          monthlyRent: 8500,
          depositAmount: 8500,
          arrears: 0,
          status: "active",
          moveInDate: "2024-06-01",
        },
        {
          id: "ten-chn-a2",
          plotId: "plot-benom-chinese",
          unitNumber: "A2",
          fullName: "Brian Kipchumba Rotich",
          phone: "0723 551 082",
          idNumber: "33910422",
          monthlyRent: 8500,
          depositAmount: 8500,
          arrears: 0,
          status: "active",
          moveInDate: "2024-08-01",
        },
        {
          id: "ten-chn-a3",
          plotId: "plot-benom-chinese",
          unitNumber: "A3",
          fullName: "Mercy Chebet Too",
          phone: "0798 310 445",
          idNumber: "35102944",
          monthlyRent: 7500,
          depositAmount: 7500,
          arrears: 1500,
          status: "active",
          moveInDate: "2025-01-01",
        },
        {
          id: "ten-chn-a4",
          plotId: "plot-benom-chinese",
          unitNumber: "A4",
          fullName: "David Ochieng Otieno",
          phone: "0701 892 314",
          idNumber: "29482011",
          monthlyRent: 9000,
          depositAmount: 9000,
          arrears: 0,
          status: "active",
          moveInDate: "2024-03-01",
        },
        {
          id: "ten-kkw-b1",
          plotId: "plot-benom-kokwas",
          unitNumber: "B1",
          fullName: "Faith Jepchirchir Kosgei",
          phone: "0720 674 119",
          idNumber: "34882105",
          monthlyRent: 7000,
          depositAmount: 7000,
          arrears: 0,
          status: "active",
          moveInDate: "2024-09-01",
        },
        {
          id: "ten-kkw-b2",
          plotId: "plot-benom-kokwas",
          unitNumber: "B2",
          fullName: "Samuel Mwangi Njoroge",
          phone: "0711 409 872",
          idNumber: "30552198",
          monthlyRent: 7000,
          depositAmount: 7000,
          arrears: 0,
          status: "active",
          moveInDate: "2024-11-01",
        },
        {
          id: "ten-kkw-b3",
          plotId: "plot-benom-kokwas",
          unitNumber: "B3",
          fullName: "Esther Nyambura Maina",
          phone: "0743 992 103",
          idNumber: "36221089",
          monthlyRent: 6500,
          depositAmount: 6500,
          arrears: 0,
          status: "active",
          moveInDate: "2025-02-01",
        },
        {
          id: "ten-lkn-c1",
          plotId: "plot-benom-langas-kisumu-ndogo",
          unitNumber: "C1",
          fullName: "Kevin Barasa Wekesa",
          phone: "0728 119 640",
          idNumber: "32771820",
          monthlyRent: 6000,
          depositAmount: 6000,
          arrears: 0,
          status: "active",
          moveInDate: "2024-05-01",
        },
        {
          id: "ten-lkn-c2",
          plotId: "plot-benom-langas-kisumu-ndogo",
          unitNumber: "C2",
          fullName: "Beatrice Akinyi Omondi",
          phone: "0719 773 512",
          idNumber: "33198274",
          monthlyRent: 6000,
          depositAmount: 6000,
          arrears: 0,
          status: "active",
          moveInDate: "2024-10-01",
        },
        {
          id: "ten-lkn-c3",
          plotId: "plot-benom-langas-kisumu-ndogo",
          unitNumber: "C3",
          fullName: "Collins Kiprono Bett",
          phone: "0708 441 290",
          idNumber: "35901122",
          monthlyRent: 5500,
          depositAmount: 5500,
          arrears: 0,
          status: "active",
          moveInDate: "2025-03-01",
        },
      ];

      for (const t of seedTenants) {
        await client.query(
          `
          INSERT INTO tenants (
            id, plot_id, unit_number, full_name, phone, id_number, monthly_rent, deposit_amount, arrears_brought_forward, status, move_in_date, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
          ON CONFLICT (id) DO NOTHING
          `,
          [
            t.id,
            t.plotId,
            t.unitNumber,
            t.fullName,
            t.phone,
            t.idNumber,
            t.monthlyRent,
            t.depositAmount,
            t.arrears,
            t.status,
            t.moveInDate,
            "",
          ]
        );

        await client.query(
          `
          INSERT INTO agreements (
            id, plot_id, tenant_id, start_date, end_date, monthly_rent, deposit_amount,
            status, terms, signed_at, sign_token, workflow_stage, requires_caretaker_approval,
            caretaker_approved_at, caretaker_approved_by, agent_stamped_at, agent_stamped_by,
            landlord_stamped_at, landlord_stamped_by, tenant_signed_at, tenant_sign_method, tenant_signature_name
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
          ON CONFLICT (id) DO NOTHING
          `,
          [
            `agr-${t.id}`,
            t.plotId,
            t.id,
            t.moveInDate,
            "2026-12-31",
            t.monthlyRent,
            t.depositAmount,
            "active",
            "Rent payable via M-Pesa Paybill 522533 on or before the 5th–10th monthly cycle. One calendar month (30 days) written vacate notice required. Managed by Ambua Nest Realty on behalf of Landlord Benedict Nyatangi.",
            t.moveInDate,
            `tok-agr-${t.id}`,
            "executed",
            true,
            t.moveInDate,
            "Caretaker Daniel Kiprotich",
            t.moveInDate,
            "Ambua Nest Realty Agent",
            t.moveInDate,
            "Benedict Nyatangi",
            t.moveInDate,
            "online",
            t.fullName,
          ]
        );
      }

      const seedPayments = [
        {
          id: "pay-cur-1",
          plotId: "plot-benom-chinese",
          tenantId: "ten-chn-a1",
          amount: 8500,
          mpesaCode: "TD42K9M1PQ",
          paymentDate: `${currentPeriod}-03`,
          billingPeriod: currentPeriod,
          notes: "Paid on time via M-Pesa Paybill",
        },
        {
          id: "pay-cur-2",
          plotId: "plot-benom-chinese",
          tenantId: "ten-chn-a2",
          amount: 8500,
          mpesaCode: "TD44L7N8RX",
          paymentDate: `${currentPeriod}-04`,
          billingPeriod: currentPeriod,
          notes: "Full monthly rent",
        },
        {
          id: "pay-cur-3",
          plotId: "plot-benom-chinese",
          tenantId: "ten-chn-a3",
          amount: 5000,
          mpesaCode: "TD47P3W6VZ",
          paymentDate: `${currentPeriod}-06`,
          billingPeriod: currentPeriod,
          notes: "Partial installment; balance promised by 10th",
        },
        {
          id: "pay-cur-4",
          plotId: "plot-benom-kokwas",
          tenantId: "ten-kkw-b1",
          amount: 7000,
          mpesaCode: "TD43J5H2KM",
          paymentDate: `${currentPeriod}-02`,
          billingPeriod: currentPeriod,
          notes: "Settled in full",
        },
        {
          id: "pay-cur-5",
          plotId: "plot-benom-kokwas",
          tenantId: "ten-kkw-b2",
          amount: 4500,
          mpesaCode: "TD46Q8T4BN",
          paymentDate: `${currentPeriod}-05`,
          billingPeriod: currentPeriod,
          notes: "Part payment via M-Pesa",
        },
        {
          id: "pay-cur-6",
          plotId: "plot-benom-langas-kisumu-ndogo",
          tenantId: "ten-lkn-c1",
          amount: 6000,
          mpesaCode: "TD41R6Y9CD",
          paymentDate: `${currentPeriod}-02`,
          billingPeriod: currentPeriod,
          notes: "Full rent cleared",
        },
        {
          id: "pay-cur-7",
          plotId: "plot-benom-langas-kisumu-ndogo",
          tenantId: "ten-lkn-c2",
          amount: 6000,
          mpesaCode: "TD45M2X7FG",
          paymentDate: `${currentPeriod}-04`,
          billingPeriod: currentPeriod,
          notes: "Full rent cleared",
        },
        {
          id: "pay-prev-1",
          plotId: "plot-benom-chinese",
          tenantId: "ten-chn-a1",
          amount: 8500,
          mpesaCode: "TC31A4B8DE",
          paymentDate: `${prevPeriod}-03`,
          billingPeriod: prevPeriod,
          notes: "Previous period settled",
        },
        {
          id: "pay-prev-2",
          plotId: "plot-benom-chinese",
          tenantId: "ten-chn-a4",
          amount: 9000,
          mpesaCode: "TC32C7F1GH",
          paymentDate: `${prevPeriod}-05`,
          billingPeriod: prevPeriod,
          notes: "Previous period settled",
        },
        {
          id: "pay-prev-3",
          plotId: "plot-benom-kokwas",
          tenantId: "ten-kkw-b1",
          amount: 7000,
          mpesaCode: "TC34E9K2LM",
          paymentDate: `${prevPeriod}-04`,
          billingPeriod: prevPeriod,
          notes: "Previous period settled",
        },
      ];

      for (const pay of seedPayments) {
        await client.query(
          `
          INSERT INTO payments (
            id, plot_id, tenant_id, amount, mpesa_code, payment_method, payment_date, billing_period, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (id) DO NOTHING
          `,
          [
            pay.id,
            pay.plotId,
            pay.tenantId,
            pay.amount,
            pay.mpesaCode,
            "M-Pesa",
            pay.paymentDate,
            pay.billingPeriod,
            pay.notes,
          ]
        );
      }

      await client.query(
        `
        INSERT INTO remittances (
          id, plot_id, landlord_name, billing_period, gross_collected, commission_rate,
          commission_amount, net_remitted, remittance_date, reference_code, payment_method,
          status, stamp_label, notes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          "rem-prev-chinese",
          "plot-benom-chinese",
          "Benedict Nyatangi",
          prevPeriod,
          17500,
          5,
          875,
          16625,
          `${prevPeriod}-11`,
          "EQB-904821-ANR",
          "Bank Transfer",
          "remitted",
          "COLLECTED & REMITTED TO LANDLORD",
          "Monthly rent payout remitted after 5% Ambua Nest Realty management commission.",
        ]
      );

      await client.query(
        `
        INSERT INTO tenant_messages (
          id, plot_id, tenant_id, message_type, channel, billing_period, subject, body, recipient_phone
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          "msg-seed-1",
          "plot-benom-chinese",
          "ten-chn-a1",
          "thank_you",
          "whatsapp",
          currentPeriod,
          `Rent Receipt & Thank You — ${currentPeriod}`,
          "Hello Grace Wanjiku Kamau, thank you for your rent payment of KES 8,500 for Unit A1 (BENOM CHINESE), M-Pesa Ref TD42K9M1PQ. Your balance is KES 0. — Ambua Nest Realty",
          "0714 228 901",
        ]
      );

      await client.query(
        `
        INSERT INTO backup_logs (id, action, format, summary, records_processed)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          "log-initial-bootstrap",
          "seed",
          "ambua-nest-v3",
          "Auto-initialized PostgreSQL tables and Ambua Nest Realty starter portfolio (Benedict Nyatangi • 3 plots • 5% commission).",
          seedPlots.length + seedTenants.length + seedPayments.length,
        ]
      );
    }

    // Ensure every agency has a default automated reminder schedule (Last Day, 5th, 10th)
    await client.query(`
      INSERT INTO reminder_schedules (id, agency_id)
      SELECT 'rem-sched-' || a.id, a.id
      FROM agencies a
      WHERE NOT EXISTS (
        SELECT 1 FROM reminder_schedules rs WHERE rs.agency_id = a.id
      )
    `);

    // ---------------------------------------------------------------------
    // Bootstrap the admin access code (first run) and prune stale sessions.
    // Set ADMIN_ACCESS_CODE in the environment to control this value; if it is
    // not set, a one-time random code is generated and printed to the server
    // log so the deployment is never locked out.
    // ---------------------------------------------------------------------
    await ensureAdminAccessCode(client);

    await client.query(
      `DELETE FROM auth_sessions WHERE expires_at < NOW() - INTERVAL '14 days'`
    ).catch(() => undefined);

    // Database-level strict immutability enforcement once signed & locked
    await client.query(`
      CREATE OR REPLACE FUNCTION ambua_enforce_agreement_immutability()
      RETURNS TRIGGER AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF OLD.is_locked = TRUE THEN
            RAISE EXCEPTION 'Tenancy agreement is Signed & Locked (Immutable) and cannot be modified.' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        ELSIF TG_OP = 'DELETE' THEN
          IF OLD.is_locked = TRUE AND EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
            RAISE EXCEPTION 'Tenancy agreement is Signed & Locked (Immutable) and cannot be deleted.' USING ERRCODE = 'P0001';
          END IF;
          RETURN OLD;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await runOptionalStatement(
      client,
      "trg_agreements_immutable",
      `
      CREATE TRIGGER trg_agreements_immutable
      BEFORE UPDATE OR DELETE ON agreements
      FOR EACH ROW EXECUTE FUNCTION ambua_enforce_agreement_immutability();
    `
    );

    await client.query(`
      CREATE OR REPLACE FUNCTION ambua_enforce_inspection_photo_immutability()
      RETURNS TRIGGER AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF OLD.is_locked = TRUE THEN
            RAISE EXCEPTION 'Inspection photo is Signed & Locked (Immutable) and cannot be modified.' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        ELSIF TG_OP = 'DELETE' THEN
          IF OLD.is_locked = TRUE AND EXISTS (SELECT 1 FROM house_inspections WHERE id = OLD.inspection_id) THEN
            RAISE EXCEPTION 'Inspection photo is Signed & Locked (Immutable) and cannot be deleted.' USING ERRCODE = 'P0001';
          END IF;
          RETURN OLD;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await runOptionalStatement(
      client,
      "trg_inspection_photos_immutable",
      `
      CREATE TRIGGER trg_inspection_photos_immutable
      BEFORE UPDATE OR DELETE ON inspection_photos
      FOR EACH ROW EXECUTE FUNCTION ambua_enforce_inspection_photo_immutability();
    `
    );

    await client.query(`
      CREATE OR REPLACE FUNCTION ambua_enforce_house_inspection_immutability()
      RETURNS TRIGGER AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF OLD.move_in_locked = TRUE AND (
            NEW.move_in_locked IS DISTINCT FROM OLD.move_in_locked OR
            NEW.move_in_notes IS DISTINCT FROM OLD.move_in_notes OR
            NEW.move_in_signed_at IS DISTINCT FROM OLD.move_in_signed_at OR
            NEW.move_in_signed_by IS DISTINCT FROM OLD.move_in_signed_by
          ) THEN
            RAISE EXCEPTION 'Move-In inspection is Signed & Locked (Immutable) and cannot be altered.' USING ERRCODE = 'P0001';
          END IF;
          IF OLD.move_out_locked = TRUE AND (
            NEW.move_out_locked IS DISTINCT FROM OLD.move_out_locked OR
            NEW.move_out_notes IS DISTINCT FROM OLD.move_out_notes OR
            NEW.move_out_signed_at IS DISTINCT FROM OLD.move_out_signed_at OR
            NEW.move_out_signed_by IS DISTINCT FROM OLD.move_out_signed_by OR
            NEW.comparison_summary IS DISTINCT FROM OLD.comparison_summary OR
            NEW.damage_deduction_estimate IS DISTINCT FROM OLD.damage_deduction_estimate
          ) THEN
            RAISE EXCEPTION 'Move-Out inspection is Signed & Locked (Immutable) and cannot be altered.' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        ELSIF TG_OP = 'DELETE' THEN
          IF (OLD.move_in_locked = TRUE OR OLD.move_out_locked = TRUE) AND EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
            RAISE EXCEPTION 'Signed & Locked house inspection records are immutable and cannot be deleted.' USING ERRCODE = 'P0001';
          END IF;
          RETURN OLD;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await runOptionalStatement(
      client,
      "trg_house_inspections_immutable",
      `
      CREATE TRIGGER trg_house_inspections_immutable
      BEFORE UPDATE OR DELETE ON house_inspections
      FOR EACH ROW EXECUTE FUNCTION ambua_enforce_house_inspection_immutability();
    `
    );

    // ---------------------------------------------------------------------
    // Utility billing v2 — metering modes, shared-bill splits, M-Pesa payment
    // proofs and per-period dispatch tracking. Purely additive: every ALTER
    // uses IF NOT EXISTS, every table/INDEX is replayable, and each statement
    // runs through the savepoint wrapper above so one failure cannot poison
    // the transaction (invariant: check:ddl).
    // ---------------------------------------------------------------------
    const utilityBillingDdl: string[] = [
      // Per-plot metering modes (units may override per tenant).
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_mode TEXT NOT NULL DEFAULT 'individual_submeter'`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS power_mode TEXT NOT NULL DEFAULT 'individual_postpaid'`,
      // Canonical power-mode vocabulary (migration 0010): the column default
      // moves with the four supported modes and legacy plot values are
      // backfilled. Every statement is idempotent.
      `ALTER TABLE plots ALTER COLUMN power_mode SET DEFAULT 'individual_postpaid'`,
      `UPDATE plots SET power_mode = 'individual_token' WHERE power_mode = 'prepaid_token'`,
      `UPDATE plots SET power_mode = 'individual_postpaid' WHERE power_mode = 'postpaid_individual'`,
      `UPDATE plots SET power_mode = 'shared_postpaid_split' WHERE power_mode = 'postpaid_shared_split'`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_mode_override TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_mode_override TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_meter_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS power_account_no TEXT NOT NULL DEFAULT ''`,
      // Unit overrides + stored bill modes follow the same vocabulary. Order
      // matters: these run once the columns above exist.
      `UPDATE tenants SET power_mode_override = 'individual_token' WHERE power_mode_override = 'prepaid_token'`,
      `UPDATE tenants SET power_mode_override = 'individual_postpaid' WHERE power_mode_override = 'postpaid_individual'`,
      `UPDATE tenants SET power_mode_override = 'shared_postpaid_split' WHERE power_mode_override = 'postpaid_shared_split'`,
      `CREATE TABLE IF NOT EXISTS utility_bill_periods (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        plot_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        billing_period TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT '',
        master_total NUMERIC(12,2) NOT NULL DEFAULT 0,
        master_prev_reading NUMERIC(14,3),
        master_curr_reading NUMERIC(14,3),
        split_method TEXT NOT NULL DEFAULT 'equal',
        kplc_account_no TEXT NOT NULL DEFAULT '',
        kplc_meter_no TEXT NOT NULL DEFAULT '',
        token_ref TEXT NOT NULL DEFAULT '',
        token_units NUMERIC(14,3) NOT NULL DEFAULT 0,
        due_date TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        raw_sms TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_bill_period
        ON utility_bill_periods(agency_id, plot_id, kind, billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_bill_periods_agency
        ON utility_bill_periods(agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_bill_periods_plot
        ON utility_bill_periods(plot_id, kind)`,
      `CREATE TABLE IF NOT EXISTS utility_unit_bills (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        plot_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        billing_period TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT '',
        meter_no TEXT NOT NULL DEFAULT '',
        account_no TEXT NOT NULL DEFAULT '',
        token_no TEXT NOT NULL DEFAULT '',
        token_units NUMERIC(14,3) NOT NULL DEFAULT 0,
        prev_reading NUMERIC(14,3),
        curr_reading NUMERIC(14,3),
        units_consumed NUMERIC(14,3) NOT NULL DEFAULT 0,
        rate_per_unit NUMERIC(12,4) NOT NULL DEFAULT 0,
        amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        split_formula TEXT NOT NULL DEFAULT '',
        weight NUMERIC(10,3) NOT NULL DEFAULT 1,
        due_date TEXT NOT NULL DEFAULT '',
        paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        tx_code TEXT NOT NULL DEFAULT '',
        destination_account TEXT NOT NULL DEFAULT '',
        destination_label TEXT NOT NULL DEFAULT '',
        payer_name TEXT NOT NULL DEFAULT '',
        paid_at TEXT NOT NULL DEFAULT '',
        proof_status TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_unit_bill
        ON utility_unit_bills(agency_id, tenant_id, kind, billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_unit_bills_tenant
        ON utility_unit_bills(tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_unit_bills_plot
        ON utility_unit_bills(plot_id, kind, billing_period)`,
      `CREATE TABLE IF NOT EXISTS utility_payment_proofs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        unit_bill_id TEXT NOT NULL,
        plot_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        billing_period TEXT NOT NULL,
        tx_code TEXT NOT NULL,
        amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        payer_name TEXT NOT NULL DEFAULT '',
        destination_account TEXT NOT NULL DEFAULT '',
        destination_label TEXT NOT NULL DEFAULT '',
        token_no TEXT NOT NULL DEFAULT '',
        token_units NUMERIC(14,3) NOT NULL DEFAULT 0,
        paid_at TEXT NOT NULL DEFAULT '',
        raw_sms TEXT NOT NULL DEFAULT '',
        message_hash TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      // Duplicate M-Pesa code guard: one confirmation, one credit, per agency.
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_payment_proof_tx
        ON utility_payment_proofs(agency_id, tx_code) WHERE tx_code <> ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_payment_proof_hash
        ON utility_payment_proofs(agency_id, message_hash) WHERE message_hash <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_utility_payment_proofs_bill
        ON utility_payment_proofs(unit_bill_id)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_payment_proofs_tenant
        ON utility_payment_proofs(tenant_id)`,
      `CREATE TABLE IF NOT EXISTS utility_bill_dispatches (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        plot_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        billing_period TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unsent',
        channel TEXT NOT NULL DEFAULT '',
        dispatch_count INTEGER NOT NULL DEFAULT 0,
        dispatched_at TEXT NOT NULL DEFAULT '',
        message_body TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_dispatch
        ON utility_bill_dispatches(agency_id, tenant_id, billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_dispatch_plot
        ON utility_bill_dispatches(plot_id, billing_period)`,
      // ---- 0010: shared token split + token logs + proof destinations -----
      // Stored bill modes carry the canonical vocabulary too (the tables exist
      // by now, so these backfills can never reference a missing table).
      `UPDATE utility_unit_bills SET mode = 'individual_token' WHERE mode = 'prepaid_token'`,
      `UPDATE utility_unit_bills SET mode = 'individual_postpaid' WHERE mode = 'postpaid_individual'`,
      `UPDATE utility_unit_bills SET mode = 'shared_postpaid_split' WHERE mode = 'postpaid_shared_split'`,
      `UPDATE utility_bill_periods SET mode = 'shared_postpaid_split' WHERE mode = 'postpaid_shared_split'`,
      `ALTER TABLE utility_bill_periods ADD COLUMN IF NOT EXISTS token_ref TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_bill_periods ADD COLUMN IF NOT EXISTS token_units NUMERIC(14,3) NOT NULL DEFAULT 0`,
      `ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS token_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS token_units NUMERIC(14,3) NOT NULL DEFAULT 0`,
      `ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS destination_label TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_payment_proofs ADD COLUMN IF NOT EXISTS destination_label TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_payment_proofs ADD COLUMN IF NOT EXISTS token_no TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_payment_proofs ADD COLUMN IF NOT EXISTS token_units NUMERIC(14,3) NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS utility_token_logs (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
        plot_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'individual_token',
        meter_no TEXT NOT NULL DEFAULT '',
        token_no TEXT NOT NULL DEFAULT '',
        amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        units_kwh NUMERIC(14,3) NOT NULL DEFAULT 0,
        billing_period TEXT NOT NULL DEFAULT '',
        purchased_at TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_token_log
        ON utility_token_logs(agency_id, token_no) WHERE token_no <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_utility_token_logs_plot
        ON utility_token_logs(plot_id, billing_period)`,
      // ---- 0012: portal link delivery + post-signing move-in photos --------
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_error TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_channel TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_message_id TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_at TIMESTAMPTZ`,
      `ALTER TABLE inspection_photos ADD COLUMN IF NOT EXISTS added_post_signing BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_requested_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_requested_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_name TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_payments_split_group ON payments(split_group_id)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_token_logs_tenant
        ON utility_token_logs(tenant_id)`,
    ];
    for (const statement of utilityBillingDdl) {
      await client.query(statement);
    }

    // 0012: one live row per physical unit (plot + normalised unit number).
    // Skipped while historical duplicates exist; the unit clean-up tool retries
    // it after every merge, and the API blocks new duplicates either way.
    await runOptionalStatement(
      client,
      "unique live unit per plot",
      UNIT_UNIQUE_INDEX_SQL
    );

    // ---------------------------------------------------------------------
    // v2 (migration 0013) — payout days, itemised expenses, payer aliases,
    // water flat fees, move-out settlements, payment plans, rent ladder.
    // ---------------------------------------------------------------------
    const v2Ddl: string[] = [
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS payout_day INTEGER NOT NULL DEFAULT 15`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS remit_utilities BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_rate_per_unit NUMERIC(12,4) NOT NULL DEFAULT 0`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS service_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS service_fee_label TEXT NOT NULL DEFAULT ''`,
      // Balances shown before the upgrade stay as they are: every water
      // payment so far counts as already taken off. Runs once, while NULL.
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_paid_applied DOUBLE PRECISION`,
      `UPDATE tenants SET water_paid_applied = COALESCE((
  SELECT SUM(p.water_amount) FROM payments p
  WHERE p.tenant_id = tenants.id AND p.approval_stage <> 'voided'
), 0) WHERE water_paid_applied IS NULL`,
      `ALTER TABLE tenants ALTER COLUMN water_paid_applied SET DEFAULT 0`,
      `ALTER TABLE tenants ALTER COLUMN water_paid_applied SET NOT NULL`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_active BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_note TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_set_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_set_at TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS flat_fee NUMERIC(12,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS flat_fee_label TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS manual_expenses_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS water_collected DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS other_utilities_collected DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS utilities_remitted BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS deposits_held_snapshot DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS payout_due_date TEXT NOT NULL DEFAULT ''`,
      // Payouts built before 0013 kept one manual expense figure.
      `UPDATE landlord_payout_batches
        SET manual_expenses_amount = expenses_amount,
            other_utilities_collected = GREATEST(gross_collected - rent_collected, 0)
        WHERE payout_due_date = '' AND manual_expenses_amount = 0 AND other_utilities_collected = 0`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS ladder_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS rent_due_day INTEGER NOT NULL DEFAULT 5`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS pre_due_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS pre_due_days INTEGER NOT NULL DEFAULT 3`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS overdue_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS overdue_days INTEGER NOT NULL DEFAULT 3`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS auto_lockout_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS lockout_days INTEGER NOT NULL DEFAULT 10`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS lockout_penalty DOUBLE PRECISION NOT NULL DEFAULT 1000`,
      `ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS ladder_last_run_date TEXT NOT NULL DEFAULT ''`,
      `CREATE TABLE IF NOT EXISTS plot_expenses (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL DEFAULT '',
        unit_number TEXT NOT NULL DEFAULT '',
        billing_period TEXT NOT NULL,
        expense_date TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'repair',
        description TEXT NOT NULL DEFAULT '',
        amount NUMERIC(12,2) NOT NULL,
        receipt_image TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        submitted_by_name TEXT NOT NULL DEFAULT '',
        submitted_by_role TEXT NOT NULL DEFAULT '',
        reviewed_by_name TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        review_note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_plot_expenses_plot_period ON plot_expenses(agency_id, plot_id, billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_plot_expenses_status ON plot_expenses(agency_id, status)`,
      `CREATE TABLE IF NOT EXISTS payer_aliases (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        payer_phone_or_name TEXT NOT NULL,
        alias_type TEXT NOT NULL DEFAULT 'phone',
        payer_label TEXT NOT NULL DEFAULT '',
        unit_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        verified BOOLEAN NOT NULL DEFAULT TRUE,
        verified_by_name TEXT NOT NULL DEFAULT '',
        source_event_id TEXT NOT NULL DEFAULT '',
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payer_alias_unit ON payer_aliases(agency_id, payer_phone_or_name, unit_id)`,
      `CREATE INDEX IF NOT EXISTS idx_payer_alias_unit ON payer_aliases(unit_id)`,
      `CREATE TABLE IF NOT EXISTS move_out_settlements (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        tenant_name TEXT NOT NULL DEFAULT '',
        unit_number TEXT NOT NULL DEFAULT '',
        move_out_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        deposit_held NUMERIC(12,2) NOT NULL DEFAULT 0,
        rent_arrears NUMERIC(12,2) NOT NULL DEFAULT 0,
        unpaid_water NUMERIC(12,2) NOT NULL DEFAULT 0,
        unpaid_power NUMERIC(12,2) NOT NULL DEFAULT 0,
        cleaning_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
        damage_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
        charge_notes TEXT NOT NULL DEFAULT '',
        net_refund NUMERIC(12,2) NOT NULL DEFAULT 0,
        refund_mpesa_code TEXT NOT NULL DEFAULT '',
        refund_date TEXT NOT NULL DEFAULT '',
        tenant_signature_name TEXT NOT NULL DEFAULT '',
        tenant_signature_data TEXT NOT NULL DEFAULT '',
        tenant_signed_at TEXT NOT NULL DEFAULT '',
        staff_signature_name TEXT NOT NULL DEFAULT '',
        staff_signature_data TEXT NOT NULL DEFAULT '',
        staff_signed_at TEXT NOT NULL DEFAULT '',
        started_by_name TEXT NOT NULL DEFAULT '',
        completed_by_name TEXT NOT NULL DEFAULT '',
        completed_at TEXT NOT NULL DEFAULT '',
        vacant_unit_id TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_move_out_live_tenant ON move_out_settlements(tenant_id) WHERE status <> 'cancelled'`,
      `CREATE INDEX IF NOT EXISTS idx_move_out_agency_status ON move_out_settlements(agency_id, status)`,
      `CREATE TABLE IF NOT EXISTS rent_ladder_events (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        billing_period TEXT NOT NULL,
        step TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'sending',
        detail TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_rent_ladder_step ON rent_ladder_events(agency_id, tenant_id, billing_period, step)`,
    ];
    for (const statement of v2Ddl) await client.query(statement);

    // Migration 0014 — commission types, due days, settlement windows. Each
    // backfill runs once: it only touches rows whose new column is still NULL.
    const termsDdl: string[] = [
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS commission_type_default TEXT NOT NULL DEFAULT 'percent'`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_grace_days_default INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_start_day_default INTEGER NOT NULL DEFAULT 15`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_end_day_default INTEGER NOT NULL DEFAULT 15`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_month_offset_default INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_due_day_default INTEGER`,
      `UPDATE agencies SET rent_due_day_default = COALESCE((
  SELECT r.rent_due_day FROM reminder_schedules r WHERE r.agency_id = agencies.id LIMIT 1
), 5) WHERE rent_due_day_default IS NULL`,
      `ALTER TABLE agencies ALTER COLUMN rent_due_day_default SET DEFAULT 5`,
      `ALTER TABLE agencies ALTER COLUMN rent_due_day_default SET NOT NULL`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_due_day INTEGER`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_grace_days INTEGER`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_start_day INTEGER`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_end_day INTEGER`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_month_offset INTEGER`,
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_type TEXT`,
      `UPDATE plots SET
  settlement_start_day = CASE WHEN plots.payout_day <> 15 THEN plots.payout_day END,
  settlement_end_day = CASE WHEN plots.payout_day <> 15 THEN plots.payout_day END,
  commission_type = CASE WHEN plots.commission_rate = a.default_commission_rate THEN '' ELSE 'percent' END
FROM agencies a WHERE a.id = plots.agency_id AND plots.commission_type IS NULL`,
      `ALTER TABLE plots ALTER COLUMN commission_type SET DEFAULT ''`,
      `ALTER TABLE plots ALTER COLUMN commission_type SET NOT NULL`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS commission_type TEXT NOT NULL DEFAULT 'percent'`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS settlement_end_date TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS settled_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS amount_due_to_agency DOUBLE PRECISION`,
      `UPDATE landlord_payout_batches SET
  amount_due_to_agency = CASE WHEN collection_mode = 'direct_to_landlord' THEN commission_amount + expenses_amount ELSE 0 END,
  net_landlord_payable = CASE WHEN collection_mode = 'direct_to_landlord' THEN 0 ELSE net_landlord_payable END,
  settled_amount = CASE WHEN status <> 'paid' THEN 0
    WHEN collection_mode = 'direct_to_landlord' THEN commission_amount + expenses_amount
    ELSE net_landlord_payable END,
  settlement_end_date = payout_due_date
WHERE amount_due_to_agency IS NULL`,
      `ALTER TABLE landlord_payout_batches ALTER COLUMN amount_due_to_agency SET DEFAULT 0`,
      `ALTER TABLE landlord_payout_batches ALTER COLUMN amount_due_to_agency SET NOT NULL`,
      `CREATE TABLE IF NOT EXISTS settlement_payments (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES landlord_payout_batches(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  reference_code TEXT NOT NULL,
  rail TEXT NOT NULL DEFAULT '',
  paid_date TEXT NOT NULL,
  recorded_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_settlement_payment_ref ON settlement_payments(batch_id, reference_code)`,
      `ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS management_fee_flat DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS collection_mode TEXT NOT NULL DEFAULT 'agency_collected_remit'`,
      `ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS settlement_label TEXT NOT NULL DEFAULT ''`,
    ];
    for (const statement of termsDdl) await client.query(statement);

    // Migration 0015 — dual water billing entry modes: Direct Amount/Arrears
    // (the default capture screen) vs the optional Meter Reading calculator.
    // Orthogonal to water_mode (shared master vs individual submeter); a
    // unit may override per tenant, and the open bill stamps the mode that
    // produced it. Idempotent backfills mirror drizzle/0015 exactly.
    const waterDualModeDdl: string[] = [
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_billing_mode TEXT NOT NULL DEFAULT 'direct'`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_billing_mode_override TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_current_mode TEXT NOT NULL DEFAULT ''`,
      `UPDATE plots SET water_billing_mode = 'metered'
  WHERE water_mode = 'individual_submeter'
    AND water_billing_mode = 'direct'
    AND EXISTS (
      SELECT 1 FROM utility_unit_bills b
      WHERE b.plot_id = plots.id AND b.kind = 'water'
        AND b.curr_reading IS NOT NULL
    )`,
      `UPDATE tenants t SET water_current_mode = CASE
    WHEN b.mode = 'shared_master_meter' THEN 'shared'
    WHEN b.curr_reading IS NOT NULL THEN 'metered'
    ELSE 'direct'
  END
  FROM utility_unit_bills b
  WHERE b.tenant_id = t.id AND b.kind = 'water'
    AND b.billing_period = t.water_billing_month
    AND t.water_current_mode = ''`,
      `CREATE INDEX IF NOT EXISTS idx_plots_water_billing_mode ON plots(water_billing_mode)`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_water_current_mode ON tenants(water_current_mode)`,
    ];
    for (const statement of waterDualModeDdl) await client.query(statement);

    // Migration 0016 — platform (agency) billing on Till 9597373: invoices
    // owed by partner agencies, payment intents, strictly-unique received
    // transactions and the raw callback log. Mirrors drizzle/0016 exactly;
    // `agencies` itself is reused and untouched.
    const platformBillingDdl: string[] = [
      `CREATE TABLE IF NOT EXISTS agency_invoices (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'subscription',
  description TEXT NOT NULL DEFAULT '',
  plan_tier TEXT NOT NULL DEFAULT '',
  months INTEGER NOT NULL DEFAULT 1,
  billing_period TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'PENDING',
  due_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  mpesa_receipt_number TEXT NOT NULL DEFAULT '',
  receipt_number TEXT NOT NULL DEFAULT '',
  receipt_generated_at TIMESTAMPTZ,
  payment_intent_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_invoices_reference ON agency_invoices(reference)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_invoices_agency_status ON agency_invoices(agency_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_invoices_due ON agency_invoices(status, due_at)`,
      `CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES agency_invoices(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'PENDING',
  method TEXT NOT NULL DEFAULT 'stk_push',
  phone TEXT NOT NULL DEFAULT '',
  payer_name TEXT NOT NULL DEFAULT '',
  business_short_code TEXT NOT NULL DEFAULT '9597373',
  bill_ref_number TEXT NOT NULL DEFAULT '',
  checkout_request_id TEXT NOT NULL DEFAULT '',
  merchant_request_id TEXT NOT NULL DEFAULT '',
  mpesa_receipt_number TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  result_code TEXT NOT NULL DEFAULT '',
  result_desc TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  last_queried_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_intents_reference ON payment_intents(reference)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_intents_agency_idempotency ON payment_intents(agency_id, idempotency_key) WHERE idempotency_key <> ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_intents_agency_checkout ON payment_intents(agency_id, checkout_request_id) WHERE checkout_request_id <> ''`,
      `CREATE INDEX IF NOT EXISTS idx_payment_intents_agency_status ON payment_intents(agency_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_payment_intents_invoice ON payment_intents(invoice_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_payment_intents_receipt ON payment_intents(agency_id, mpesa_receipt_number)`,
      `CREATE TABLE IF NOT EXISTS mpesa_transactions (
  id TEXT PRIMARY KEY,
  mpesa_receipt_number TEXT NOT NULL,
  agency_id TEXT REFERENCES agencies(id) ON DELETE SET NULL,
  invoice_id TEXT REFERENCES agency_invoices(id) ON DELETE SET NULL,
  payment_intent_id TEXT REFERENCES payment_intents(id) ON DELETE SET NULL,
  amount DOUBLE PRECISION NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  bill_ref_number TEXT NOT NULL DEFAULT '',
  business_short_code TEXT NOT NULL DEFAULT '',
  transaction_type TEXT NOT NULL DEFAULT 'c2b',
  trans_time TIMESTAMPTZ,
  match_status TEXT NOT NULL DEFAULT 'UNMATCHED',
  match_reason TEXT NOT NULL DEFAULT '',
  reconciled_by_name TEXT NOT NULL DEFAULT '',
  reconciled_at TIMESTAMPTZ,
  notes TEXT NOT NULL DEFAULT '',
  raw_payload TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_transactions_receipt ON mpesa_transactions(mpesa_receipt_number)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_transactions_status ON mpesa_transactions(match_status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_transactions_agency ON mpesa_transactions(agency_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_transactions_phone ON mpesa_transactions(phone)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_transactions_billref ON mpesa_transactions(bill_ref_number)`,
      `CREATE TABLE IF NOT EXISTS mpesa_callbacks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'stk_callback',
  checkout_request_id TEXT NOT NULL DEFAULT '',
  merchant_request_id TEXT NOT NULL DEFAULT '',
  mpesa_receipt_number TEXT NOT NULL DEFAULT '',
  bill_ref_number TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  result_code TEXT NOT NULL DEFAULT '',
  result_desc TEXT NOT NULL DEFAULT '',
  business_short_code TEXT NOT NULL DEFAULT '',
  raw_payload TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  token_valid BOOLEAN NOT NULL DEFAULT FALSE,
  processed BOOLEAN NOT NULL DEFAULT FALSE,
  payment_intent_id TEXT REFERENCES payment_intents(id) ON DELETE SET NULL,
  mpesa_transaction_id TEXT REFERENCES mpesa_transactions(id) ON DELETE SET NULL,
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_callbacks_receipt ON mpesa_callbacks(mpesa_receipt_number)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_callbacks_checkout ON mpesa_callbacks(checkout_request_id)`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_callbacks_kind_created ON mpesa_callbacks(kind, created_at)`,
    ];
    for (const statement of platformBillingDdl) await client.query(statement);

    // Migration 0017 — webhook verification/raw-body observability, STK
    // timeout sweeps, recurring monthly invoices with grace/reminders,
    // append-only reconciliation audit trail and PAID-based entitlements.
    // Mirrors drizzle/0017_platform_billing_hardening.sql exactly.
    const platformBillingHardeningDdl: string[] = [
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS rejected BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'verified'`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS https_valid BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS request_method TEXT NOT NULL DEFAULT 'POST'`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS raw_body_sha256 TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE mpesa_callbacks ADD COLUMN IF NOT EXISTS schema_valid BOOLEAN NOT NULL DEFAULT TRUE`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_callbacks_verification ON mpesa_callbacks(rejected, verification_status, created_at)`,
      `ALTER TABLE payment_intents ADD COLUMN IF NOT EXISTS timed_out_at TIMESTAMPTZ`,
      `ALTER TABLE payment_intents ADD COLUMN IF NOT EXISTS timeout_reason TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_payment_intents_status_expires ON payment_intents(status, expires_at)`,
      `ALTER TABLE agency_invoices ADD COLUMN IF NOT EXISTS grace_ends_at TIMESTAMPTZ`,
      `ALTER TABLE agency_invoices ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE agency_invoices ADD COLUMN IF NOT EXISTS last_reminded_at TIMESTAMPTZ`,
      `ALTER TABLE agency_invoices ADD COLUMN IF NOT EXISTS auto_generated BOOLEAN NOT NULL DEFAULT FALSE`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_invoices_agency_period ON agency_invoices(agency_id, billing_period) WHERE kind = 'subscription' AND billing_period <> ''`,
      `ALTER TABLE mpesa_transactions ADD COLUMN IF NOT EXISTS matched_by TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE mpesa_transactions ADD COLUMN IF NOT EXISTS matched_at TIMESTAMPTZ`,
      `ALTER TABLE mpesa_transactions ADD COLUMN IF NOT EXISTS reconciliation_note TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE mpesa_transactions ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ`,
      `ALTER TABLE mpesa_transactions ADD COLUMN IF NOT EXISTS reversal_reason TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_mpesa_transactions_matched_at ON mpesa_transactions(matched_at)`,
      `CREATE TABLE IF NOT EXISTS reconciliation_audit_log (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  mpesa_receipt_number TEXT NOT NULL,
  action TEXT NOT NULL,
  matched_by TEXT NOT NULL DEFAULT '',
  matched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reconciliation_note TEXT NOT NULL DEFAULT '',
  audit_reason TEXT NOT NULL DEFAULT '',
  previous_match_status TEXT NOT NULL DEFAULT '',
  new_match_status TEXT NOT NULL DEFAULT '',
  invoice_id TEXT NOT NULL DEFAULT '',
  previous_invoice_id TEXT NOT NULL DEFAULT '',
  agency_id TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE INDEX IF NOT EXISTS idx_reconciliation_audit_tx ON reconciliation_audit_log(transaction_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_reconciliation_audit_created ON reconciliation_audit_log(created_at)`,
      `CREATE OR REPLACE FUNCTION prevent_reconciliation_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation_audit_log is append-only';
END;
$$ LANGUAGE plpgsql`,
      `DROP TRIGGER IF EXISTS trg_reconciliation_audit_immutable ON reconciliation_audit_log`,
      `CREATE TRIGGER trg_reconciliation_audit_immutable BEFORE UPDATE OR DELETE ON reconciliation_audit_log FOR EACH ROW EXECUTE FUNCTION prevent_reconciliation_audit_mutation()`,
      `CREATE TABLE IF NOT EXISTS agency_entitlements (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES agency_invoices(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_entitlements_source ON agency_entitlements(agency_id, invoice_id, feature_key)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_entitlements_agency ON agency_entitlements(agency_id, status)`,
      `CREATE TABLE IF NOT EXISTS agency_feature_usage (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  entitlement_id TEXT REFERENCES agency_entitlements(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_feature_usage_agency ON agency_feature_usage(agency_id, feature_key)`,
      `CREATE TABLE IF NOT EXISTS billing_reminders (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES agency_invoices(id) ON DELETE CASCADE,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  channel TEXT NOT NULL,
  recipient TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  provider_ref TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_reminders_stage_channel ON billing_reminders(invoice_id, stage, channel)`,
      `CREATE INDEX IF NOT EXISTS idx_billing_reminders_agency ON billing_reminders(agency_id, created_at)`,
    ];
    for (const statement of platformBillingHardeningDdl) await client.query(statement);

// Migration 0018 — remaining security controls: global CheckoutRequestID /
    // MerchantRequestID uniqueness, hashed-phone C2B fallback, append-only
    // audit identity, refresh-token rotation columns and canonical branding.
    // Mirrors drizzle/0018_platform_billing_security.sql.
    const platformBillingSecurityDdl: string[] = [
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_checkout_global" ON "payment_intents"("checkout_request_id") WHERE "checkout_request_id" <> ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_merchant_global" ON "payment_intents"("merchant_request_id") WHERE "merchant_request_id" <> ''`,
      `ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "phone_hash" TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_phone_hash" ON "mpesa_transactions"("phone_hash","match_status")`,
      `ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "owner_phone_hash" TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS "idx_agencies_owner_phone_hash" ON "agencies"("owner_phone_hash")`,
      `UPDATE "agencies" AS a
  SET "owner_phone_hash" = encode(sha256(
    (CASE
      WHEN n.d ~ '^254[17][0-9]{8}$' THEN n.d
      WHEN n.d ~ '^0[17][0-9]{8}$' THEN '254' || substring(n.d from 2)
      WHEN n.d ~ '^[17][0-9]{8}$' THEN '254' || n.d
      ELSE ''
    END)::bytea
  ), 'hex')
  FROM (
    SELECT id,
      regexp_replace(regexp_replace(coalesce("owner_phone", ''), '[^0-9]', '', 'g'), '^00254', '254') AS d
    FROM "agencies"
  ) AS n
  WHERE a.id = n.id AND a."owner_phone_hash" = ''`,
      `UPDATE "mpesa_transactions" AS t
  SET "phone_hash" = encode(sha256(
    (CASE
      WHEN n.d ~ '^254[17][0-9]{8}$' THEN n.d
      WHEN n.d ~ '^0[17][0-9]{8}$' THEN '254' || substring(n.d from 2)
      WHEN n.d ~ '^[17][0-9]{8}$' THEN '254' || n.d
      ELSE ''
    END)::bytea
  ), 'hex')
  FROM (
    SELECT id,
      regexp_replace(regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g'), '^00254', '254') AS d
    FROM "mpesa_transactions"
  ) AS n
  WHERE t.id = n.id AND t."phone_hash" = ''`,
      `ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "actor_id" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "reason" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "ip" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "timestamp" TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
      `CREATE INDEX IF NOT EXISTS "idx_reconciliation_audit_actor" ON "reconciliation_audit_log"("actor_id","timestamp")`,
      `ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_token_hash" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_expires_at" TIMESTAMPTZ`,
      `ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_rotated_at" TIMESTAMPTZ`,
      `ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "family_id" TEXT NOT NULL DEFAULT ''`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_auth_sessions_refresh_hash" ON "auth_sessions"("refresh_token_hash") WHERE "refresh_token_hash" <> ''`,
      `CREATE INDEX IF NOT EXISTS "idx_auth_sessions_family" ON "auth_sessions"("family_id")`,
      `UPDATE "agencies" SET "display_name" = 'Ambua Nest Realty' WHERE "display_name" ILIKE '%Eldoret House Finder%'`,
      `UPDATE "agencies" SET "receipt_thank_you_note" = REPLACE("receipt_thank_you_note", ' (Eldoret House Finder)', '') WHERE "receipt_thank_you_note" ILIKE '%Eldoret House Finder%'`,
    ];
    for (const statement of platformBillingSecurityDdl) await client.query(statement);

    // Migration 0019 — commission receipts
    // (COMMISSION_RECEIVED) with match status, review flags, landlord/property
    // hints and replay hash. Mirrors drizzle/0019_commission_receipts.sql.
    const commissionReceiptsDdl: string[] = [
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS entry_type TEXT NOT NULL DEFAULT 'COMMISSION_RECEIVED'`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS match_status TEXT NOT NULL DEFAULT 'matched'`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS review_reason TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS due_amount DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS landlord_hint TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS property_hint TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE commission_proofs ADD COLUMN IF NOT EXISTS message_hash TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_commission_proofs_plot_period ON commission_proofs(agency_id, plot_id, billing_period)`,
      `CREATE INDEX IF NOT EXISTS idx_commission_proofs_hash ON commission_proofs(agency_id, message_hash)`,
    ];
    for (const statement of commissionReceiptsDdl) await client.query(statement);

    // Migration 0020 — Eldoret Video House-Hunting Marketplace & WhatsApp
    // auto-matcher. Mirrors drizzle/0020_video_marketplace.sql.
    const marketplaceDdl: string[] = [
      `CREATE TABLE IF NOT EXISTS marketplace_agents (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL DEFAULT '',
        full_name TEXT NOT NULL,
        agency_name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL,
        whatsapp_phone TEXT NOT NULL DEFAULT '',
        id_or_brs_ref TEXT NOT NULL DEFAULT '',
        eldoret_areas TEXT[] NOT NULL DEFAULT '{}',
        verification_status TEXT NOT NULL DEFAULT 'pending',
        verification_note TEXT NOT NULL DEFAULT '',
        verified_by TEXT NOT NULL DEFAULT '',
        verified_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_marketplace_agents_phone ON marketplace_agents(phone)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_marketplace_agents_identity ON marketplace_agents(agency_id, user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_marketplace_agents_status ON marketplace_agents(verification_status)`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_marketplace_agents_status'
            AND conrelid = to_regclass('public.marketplace_agents')
        ) THEN
          ALTER TABLE marketplace_agents
            ADD CONSTRAINT chk_marketplace_agents_status
            CHECK (verification_status IN ('pending', 'verified', 'suspended'));
        END IF;
      END $$`,
      `CREATE TABLE IF NOT EXISTS property_listings (
        id TEXT PRIMARY KEY,
        listing_code TEXT NOT NULL,
        agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        unit_type TEXT NOT NULL,
        eldoret_area TEXT NOT NULL,
        monthly_rent_kes INTEGER NOT NULL,
        deposit_kes INTEGER NOT NULL DEFAULT 0,
        video_url TEXT NOT NULL DEFAULT '',
        thumbnail_url TEXT NOT NULL DEFAULT '',
        photo_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
        amenities JSONB NOT NULL DEFAULT '[]'::jsonb,
        availability_status TEXT NOT NULL DEFAULT 'available',
        moderation_status TEXT NOT NULL DEFAULT 'pending',
        moderation_note TEXT NOT NULL DEFAULT '',
        last_confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        views_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_property_listings_code ON property_listings(listing_code)`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_agent ON property_listings(agent_id)`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_feed ON property_listings(moderation_status, availability_status, eldoret_area, unit_type, monthly_rent_kes)`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_created ON property_listings(created_at)`,
      // Migration 0021 — two-way TikTok integration (additive, replayable).
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS tiktok_handle TEXT NULL`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS tiktok_video_url TEXT NULL`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS tiktok_video_id TEXT NULL`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_marketplace_agents_tiktok_handle'
            AND conrelid = to_regclass('public.marketplace_agents')
        ) THEN
          ALTER TABLE marketplace_agents
            ADD CONSTRAINT chk_marketplace_agents_tiktok_handle
            CHECK (tiktok_handle IS NULL OR tiktok_handle ~ '^[A-Za-z0-9._]{2,24}$');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_tiktok_video_id'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_tiktok_video_id
            CHECK (tiktok_video_id IS NULL OR tiktok_video_id ~ '^[0-9]{10,25}$');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_single_media'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_single_media
            CHECK (NOT (video_url <> '' AND tiktok_video_id IS NOT NULL));
        END IF;
      END $$`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_tiktok ON property_listings(tiktok_video_id) WHERE tiktok_video_id IS NOT NULL`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_unit_type'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_unit_type
            CHECK (unit_type IN ('bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_availability'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_availability
            CHECK (availability_status IN ('available', 'reserved', 'taken'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_moderation'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_moderation
            CHECK (moderation_status IN ('pending', 'live', 'rejected', 'archived'));
        END IF;
      END $$`,
      `CREATE TABLE IF NOT EXISTS house_requests (
        id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL DEFAULT '',
        client_phone TEXT NOT NULL,
        unit_type TEXT NOT NULL DEFAULT '',
        preferred_areas TEXT[] NOT NULL DEFAULT '{}',
        max_budget_kes INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'web',
        listing_code TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS preferred_areas TEXT[] NOT NULL DEFAULT '{}'::text[]`,
      `CREATE INDEX IF NOT EXISTS idx_house_requests_status ON house_requests(status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_house_requests_phone ON house_requests(client_phone)`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_house_requests_status'
            AND conrelid = to_regclass('public.house_requests')
        ) THEN
          ALTER TABLE house_requests
            ADD CONSTRAINT chk_house_requests_status
            CHECK (status IN ('open', 'matched', 'closed'));
        END IF;
      END $$`,
      `CREATE TABLE IF NOT EXISTS whatsapp_inbound_log (
        message_id TEXT PRIMARY KEY,
        from_phone TEXT NOT NULL,
        raw_text TEXT NOT NULL DEFAULT '',
        parsed_intent JSONB NOT NULL DEFAULT '{}'::jsonb,
        matched_listing_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        reply_status TEXT NOT NULL DEFAULT 'pending',
        reply_error TEXT NOT NULL DEFAULT '',
        replied_at TIMESTAMPTZ NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_inbound_from ON whatsapp_inbound_log(from_phone, received_at)`,
    ];
    for (const statement of marketplaceDdl) await client.query(statement);
    // Repair partial/legacy request tables before 0024's preferred_areas backfill.
    for (const statement of HOUSE_REQUEST_DDL) await client.query(statement);

    // Migration 0022 — dedicated Scout Portal and the server-side Anti-Scam
    // Audit Gate. Mirrors drizzle/0022_scout_portal_anti_scam.sql. These are
    // additive columns/tables; the 0021 single-media CHECK is not replaced.
    const scoutPortalDdl: string[] = [
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'manager'`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS trusted_bypass BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS allowed_secondary_handles TEXT[] NOT NULL DEFAULT '{}'::text[]`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS primary_county TEXT NOT NULL DEFAULT 'Uasin Gishu'`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS primary_city TEXT NOT NULL DEFAULT 'Eldoret'`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS operating_estates TEXT[] NOT NULL DEFAULT '{}'::text[]`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS approved_listings_count INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS scout_terms_accepted_at TIMESTAMPTZ NULL`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS scout_access_code_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS county TEXT NOT NULL DEFAULT 'Uasin Gishu'`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT 'Eldoret'`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS call_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS whatsapp_phone TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS audit_status TEXT NOT NULL DEFAULT 'clean'`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS risk_score INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS audit_flags JSONB NOT NULL DEFAULT '[]'::jsonb`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS oembed_metadata JSONB NOT NULL DEFAULT '{}'::jsonb`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS audited_at TIMESTAMPTZ NULL`,
      `DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_marketplace_agents_status'
            AND conrelid = to_regclass('public.marketplace_agents')
            AND pg_get_constraintdef(oid) NOT LIKE '%flagged%'
        ) THEN
          ALTER TABLE marketplace_agents DROP CONSTRAINT chk_marketplace_agents_status;
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_marketplace_agents_status'
            AND conrelid = to_regclass('public.marketplace_agents')
        ) THEN
          ALTER TABLE marketplace_agents
            ADD CONSTRAINT chk_marketplace_agents_status
            CHECK (verification_status IN ('pending', 'verified', 'flagged', 'suspended'));
        END IF;
      END $$`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_marketplace_agents_account_type'
            AND conrelid = to_regclass('public.marketplace_agents')
        ) THEN
          ALTER TABLE marketplace_agents
            ADD CONSTRAINT chk_marketplace_agents_account_type
            CHECK (account_type IN ('scout_only', 'manager', 'admin'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_audit_status'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_audit_status
            CHECK (audit_status IN ('clean', 'flagged_review', 'blocked'));
        END IF;
      END $$`,
      `CREATE TABLE IF NOT EXISTS listing_phone_history (
        id TEXT PRIMARY KEY,
        listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
        phone_type TEXT NOT NULL DEFAULT 'call',
        old_phone TEXT NOT NULL DEFAULT '',
        new_phone TEXT NOT NULL,
        changed_by TEXT NOT NULL,
        source TEXT NOT NULL,
        changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_listing_phone_history_listing ON listing_phone_history(listing_id, changed_at)`,
      `CREATE INDEX IF NOT EXISTS idx_listing_phone_history_agent ON listing_phone_history(agent_id, changed_at)`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_audit ON property_listings(audit_status, moderation_status)`,
      `CREATE TABLE IF NOT EXISTS marketplace_audit_settings (
        id TEXT PRIMARY KEY DEFAULT 'default',
        denylist_handles JSONB NOT NULL DEFAULT '[]'::jsonb,
        denylist_names JSONB NOT NULL DEFAULT '[]'::jsonb,
        rent_bands JSONB NOT NULL DEFAULT '{}'::jsonb,
        first_post_probation_listings INTEGER NOT NULL DEFAULT 2,
        phone_change_window_days INTEGER NOT NULL DEFAULT 7,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `INSERT INTO marketplace_audit_settings (
        id, denylist_handles, denylist_names, rent_bands, first_post_probation_listings, phone_change_window_days
      ) VALUES (
        'default',
        '["cribhunterseldoret", "cribhuntereldoret", "cribhunters"]'::jsonb,
        '["Crib Hunters Eldoret", "Crib Hunter Eldoret"]'::jsonb,
        '{}'::jsonb, 2, 7
      ) ON CONFLICT (id) DO NOTHING`,
      `UPDATE marketplace_agents
        SET account_type = 'admin', trusted_bypass = TRUE, updated_at = NOW()
        WHERE id = 'ambua-nest-primary-agent'`,
    ];
    for (const statement of scoutPortalDdl) await client.query(statement);

    // Migration 0023 — the real Eldoret house-hunter workflow: an optional
    // per-listing viewing fee in KES. Mirrors drizzle/0023_viewing_fee.sql.
    // Nullable, so existing listings keep the plain "Viewing fee charges apply"
    // notice and no legacy table is touched. Every statement runs through the
    // savepoint wrapper, so a stale constraint can never poison the boot.
    const viewingFeeDdl: string[] = [
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS viewing_fee_kes INTEGER NULL`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_viewing_fee'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_viewing_fee
            CHECK (viewing_fee_kes IS NULL OR viewing_fee_kes >= 0);
        END IF;
      END $$`,
    ];
    for (const statement of viewingFeeDdl) await client.query(statement);

    // Migration 0024 — Scout password auth + one-time phone verification.
    // Mirrors drizzle/0024_scout_password_auth.sql. The legacy access-code
    // column remains for old rows, but no plaintext code or password is stored.
    const scoutPasswordAuthDdl: string[] = [
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS registration_code_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS registration_code_expires_at TIMESTAMPTZ NULL`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS registration_code_consumed_at TIMESTAMPTZ NULL`,
      `CREATE TABLE IF NOT EXISTS registration_verifications (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
        phone TEXT NOT NULL,
        whatsapp_phone TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT 'registration',
        code_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ NULL,
        idempotency_key TEXT NOT NULL,
        sms_status TEXT NOT NULL DEFAULT 'pending',
        whatsapp_status TEXT NOT NULL DEFAULT 'pending',
        sms_provider_id TEXT NOT NULL DEFAULT '',
        whatsapp_provider_id TEXT NOT NULL DEFAULT '',
        sms_sent_at TIMESTAMPTZ NULL,
        whatsapp_sent_at TIMESTAMPTZ NULL,
        sms_error TEXT NOT NULL DEFAULT '',
        whatsapp_error TEXT NOT NULL DEFAULT '',
        sms_attempts INTEGER NOT NULL DEFAULT 0,
        whatsapp_attempts INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `ALTER TABLE registration_verifications ADD COLUMN IF NOT EXISTS sms_sent_at TIMESTAMPTZ NULL`,
      `ALTER TABLE registration_verifications ADD COLUMN IF NOT EXISTS whatsapp_sent_at TIMESTAMPTZ NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_registration_verifications_idempotency ON registration_verifications(idempotency_key)`,
      `CREATE INDEX IF NOT EXISTS idx_registration_verifications_agent_purpose ON registration_verifications(agent_id, purpose, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_registration_verifications_phone_purpose ON registration_verifications(phone, purpose, created_at)`,
    ];
    for (const statement of scoutPasswordAuthDdl) await client.query(statement);

    // Migration 0030 — one-time scout activation links. Mirrors
    // drizzle/0030_scout_activation_links.sql. Only a SHA-256 of the token is
    // stored; the hash and expiry are cleared on use. phone_verified_at comes
    // from 0024 above and is repeated here so this block stands alone.
    const scoutActivationDdl: string[] = [
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS activation_token_hash TEXT NULL`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS activation_expires_at TIMESTAMPTZ NULL`,
      `CREATE INDEX IF NOT EXISTS idx_marketplace_agents_activation_token_hash ON marketplace_agents(activation_token_hash)`,
    ];
    for (const statement of scoutActivationDdl) await client.query(statement);

    // Migration 0024 — Client Requests Board, Hybrid Phone Unlock, Admin
    // Penalties & Live-Only Automated TikTok Cross-Posting. Mirrors
    // drizzle/0024_client_requests_board.sql exactly. Additive & replayable:
    // every ALTER / CREATE / INDEX uses IF NOT EXISTS.
    //
    // The `house_requests` SELECTs generated from src/db/schema.ts reference
    // `request_code`, `area`, `requester_phone` and `budget_max_kes`. Without
    // these columns the admin house-requests query fails with SQLSTATE 42703
    // ("column ... does not exist"), which is what made the verification queue
    // show "The request failed. Try again." with 0 counts after the deploy that
    // shipped the 0024 schema.
    const clientRequestsBoardDdl: string[] = [
      `ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "request_code" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "area" TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "budget_max_kes" INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "requester_phone" TEXT NOT NULL DEFAULT ''`,
      // Backfill new columns from legacy columns on existing rows.
      `UPDATE "house_requests" SET "requester_phone" = "client_phone" WHERE "requester_phone" = '' AND "client_phone" <> ''`,
      `UPDATE "house_requests" SET "budget_max_kes" = "max_budget_kes" WHERE "budget_max_kes" = 0 AND "max_budget_kes" > 0`,
      `UPDATE "house_requests" SET "area" = COALESCE("preferred_areas"[1], '') WHERE "area" = '' AND array_length("preferred_areas", 1) > 0 AND COALESCE("preferred_areas"[1], '') <> 'all'`,
      `CREATE INDEX IF NOT EXISTS "idx_house_requests_status_area_unit" ON "house_requests" ("status", "area", "unit_type")`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_house_requests_code" ON "house_requests" ("request_code") WHERE "request_code" <> ''`,
      // Scout pitch responses to open house requests.
      `CREATE TABLE IF NOT EXISTS "house_request_responses" (
        "id" TEXT PRIMARY KEY,
        "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
        "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "pitch_note" TEXT NOT NULL DEFAULT '',
        "listing_code" TEXT NOT NULL DEFAULT '',
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_responses_request" ON "house_request_responses" ("request_id", "created_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_responses_scout" ON "house_request_responses" ("scout_id", "created_at")`,
      // 24h scouting claims (max 2 active claims per request).
      `CREATE TABLE IF NOT EXISTS "house_request_claims" (
        "id" TEXT PRIMARY KEY,
        "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
        "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "expires_at" TIMESTAMPTZ NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'active'
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_claims_lookup" ON "house_request_claims" ("request_id", "scout_id", "expires_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_claims_active" ON "house_request_claims" ("request_id", "status", "expires_at")`,
      `DO $$\nBEGIN\n  IF NOT EXISTS (\n    SELECT 1 FROM pg_constraint\n    WHERE conname = 'chk_house_request_claims_status'\n      AND conrelid = to_regclass('public.house_request_claims')\n  ) THEN\n    ALTER TABLE "house_request_claims"\n      ADD CONSTRAINT "chk_house_request_claims_status"\n      CHECK ("status" IN ('active', 'expired', 'released', 'fulfilled'));\n  END IF;\nEND $$`,
      // Audit log of every requester phone unlock.
      `CREATE TABLE IF NOT EXISTS "house_request_phone_unlocks" (
        "id" TEXT PRIMARY KEY,
        "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
        "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "method" TEXT NOT NULL,
        "listing_code" TEXT NOT NULL DEFAULT '',
        "unlocked_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_phone_unlocks_scout_time" ON "house_request_phone_unlocks" ("scout_id", "unlocked_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_house_request_phone_unlocks_request" ON "house_request_phone_unlocks" ("request_id", "unlocked_at")`,
      `DO $$\nBEGIN\n  IF NOT EXISTS (\n    SELECT 1 FROM pg_constraint\n    WHERE conname = 'chk_house_request_phone_unlocks_method'\n      AND conrelid = to_regclass('public.house_request_phone_unlocks')\n  ) THEN\n    ALTER TABLE "house_request_phone_unlocks"\n      ADD CONSTRAINT "chk_house_request_phone_unlocks_method"\n      CHECK ("method" IN ('matching_listing', 'scouting_claim', 'admin'));\n  END IF;\nEND $$`,
      // Per-scout lead penalties (strikes & temporary unlock suspensions).
      `CREATE TABLE IF NOT EXISTS "scout_lead_penalties" (
        "id" TEXT PRIMARY KEY,
        "scout_id" TEXT NOT NULL UNIQUE REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "strike_count" INTEGER NOT NULL DEFAULT 0,
        "unlocks_suspended_until" TIMESTAMPTZ NULL,
        "last_reason" TEXT NOT NULL DEFAULT '',
        "updated_by" TEXT NOT NULL DEFAULT '',
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      // Connected TikTok accounts for live-only automated cross-posting.
      `CREATE TABLE IF NOT EXISTS "scout_tiktok_accounts" (
        "id" TEXT PRIMARY KEY,
        "scout_id" TEXT NOT NULL UNIQUE REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "tiktok_open_id" TEXT NOT NULL DEFAULT '',
        "tiktok_handle" TEXT NOT NULL DEFAULT '',
        "access_token_encrypted" TEXT NOT NULL DEFAULT '',
        "refresh_token_encrypted" TEXT NOT NULL DEFAULT '',
        "auto_cross_post" BOOLEAN NOT NULL DEFAULT FALSE,
        "connected_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      // TikTok direct video publish tracking (polled by /api/cron/tiktok-status).
      `CREATE TABLE IF NOT EXISTS "listing_tiktok_publishes" (
        "id" TEXT PRIMARY KEY,
        "listing_id" TEXT NOT NULL REFERENCES "property_listings"("id") ON DELETE CASCADE,
        "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
        "publish_id" TEXT NOT NULL DEFAULT '',
        "status" TEXT NOT NULL DEFAULT 'pending',
        "tiktok_video_id" TEXT NOT NULL DEFAULT '',
        "tiktok_video_url" TEXT NOT NULL DEFAULT '',
        "error_message" TEXT NOT NULL DEFAULT '',
        "last_checked_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_listing_tiktok_publishes_status" ON "listing_tiktok_publishes" ("status", "updated_at")`,
      `CREATE INDEX IF NOT EXISTS "idx_listing_tiktok_publishes_listing" ON "listing_tiktok_publishes" ("listing_id", "created_at")`,
      `DO $$\nBEGIN\n  IF NOT EXISTS (\n    SELECT 1 FROM pg_constraint\n    WHERE conname = 'chk_listing_tiktok_publishes_status'\n      AND conrelid = to_regclass('public.listing_tiktok_publishes')\n  ) THEN\n    ALTER TABLE "listing_tiktok_publishes"\n      ADD CONSTRAINT "chk_listing_tiktok_publishes_status"\n      CHECK ("status" IN ('pending', 'processing', 'published', 'failed'));\n  END IF;\nEND $$`,
    ];
    for (const statement of clientRequestsBoardDdl) await client.query(statement);

    // Migration 0025 — Managed-by indicator, Scout ratings & reviews, and the
    // two-tier client blacklist. Mirrors drizzle/0025_marketplace_trust_reviews.sql
    // exactly. Additive and replayable: every column/table/index is IF NOT EXISTS
    // and every CHECK is added only when its conname + conrelid guard is absent.
    const trustDdl: string[] = [
      // Property management indicator. `plots` is the agency's property record;
      // `property_listings` carries its own copy because marketplace listings are
      // not linked to a plot row.
      `ALTER TABLE plots ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'AGENT'`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_plots_managed_by'
            AND conrelid = to_regclass('public.plots')
        ) THEN
          ALTER TABLE plots
            ADD CONSTRAINT chk_plots_managed_by
            CHECK (managed_by IN ('AGENT', 'LANDLORD'));
        END IF;
      END $$`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'AGENT'`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_managed_by'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_managed_by
            CHECK (managed_by IN ('AGENT', 'LANDLORD'));
        END IF;
      END $$`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_managed_by ON property_listings (managed_by, moderation_status)`,
      // Aggregates kept on the scout profile, recomputed from APPROVED reviews.
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS rating_avg DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS review_count INTEGER NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS scout_reviews (
        id TEXT PRIMARY KEY,
        scout_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
        reviewer_name TEXT NOT NULL DEFAULT '',
        contact_ref TEXT NOT NULL DEFAULT '',
        phone_hash TEXT NOT NULL,
        rating INTEGER NOT NULL,
        comment TEXT NOT NULL DEFAULT '',
        verified_match BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'HIDDEN',
        hold_reason TEXT NOT NULL DEFAULT '',
        moderated_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_scout_reviews_scout_phone ON scout_reviews (scout_id, phone_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_scout_reviews_phone_time ON scout_reviews (phone_hash, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_scout_reviews_scout_status ON scout_reviews (scout_id, status, created_at)`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_scout_reviews_rating'
            AND conrelid = to_regclass('public.scout_reviews')
        ) THEN
          ALTER TABLE scout_reviews
            ADD CONSTRAINT chk_scout_reviews_rating
            CHECK (rating BETWEEN 1 AND 5);
        END IF;
      END $$`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_scout_reviews_status'
            AND conrelid = to_regclass('public.scout_reviews')
        ) THEN
          ALTER TABLE scout_reviews
            ADD CONSTRAINT chk_scout_reviews_status
            CHECK (status IN ('APPROVED', 'HIDDEN'));
        END IF;
      END $$`,
      // Two-tier client blacklist. reported_by_scout_id is deliberately not a
      // foreign key: flagged evidence must survive a scout profile being removed.
      `CREATE TABLE IF NOT EXISTS client_blacklist (
        id TEXT PRIMARY KEY,
        phone_normalized TEXT NOT NULL,
        phone_hash TEXT NOT NULL,
        reason TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        incident_ref TEXT NOT NULL DEFAULT '',
        reported_by_scout_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        resolved_at TIMESTAMPTZ NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_client_blacklist_phone_status ON client_blacklist (phone_hash, status)`,
      `CREATE INDEX IF NOT EXISTS idx_client_blacklist_status_created ON client_blacklist (status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_client_blacklist_reporter_time ON client_blacklist (reported_by_scout_id, created_at)`,
      // One open flag per scout per client: a scout cannot stack duplicates.
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_blacklist_pending_reporter ON client_blacklist (phone_hash, reported_by_scout_id) WHERE status = 'PENDING_REVIEW'`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_client_blacklist_reason'
            AND conrelid = to_regclass('public.client_blacklist')
        ) THEN
          ALTER TABLE client_blacklist
            ADD CONSTRAINT chk_client_blacklist_reason
            CHECK (reason IN ('UNPAID_VIEWING_FEE', 'NO_SHOW_CANCELLATION', 'MISBEHAVIOR', 'OTHER'));
        END IF;
      END $$`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_client_blacklist_status'
            AND conrelid = to_regclass('public.client_blacklist')
        ) THEN
          ALTER TABLE client_blacklist
            ADD CONSTRAINT chk_client_blacklist_status
            CHECK (status IN ('PENDING_REVIEW', 'ACTIVE', 'DISPUTED', 'CLEARED'));
        END IF;
      END $$`,
    ];
    for (const statement of trustDdl) await client.query(statement);

    // Migration 0026 — Growth features (request pitches, video-first media
    // metadata, visibility scopes, freshness dates, expanded unit
    // categories, move-in directory). Mirrors
    // drizzle/0026_growth_features.sql. Additive and replayable: columns,
    // tables and indexes use IF NOT EXISTS, every CHECK is added only when
    // its conname + conrelid guard is absent, and backfills are deterministic
    // so a replay converges to the same state. The legacy lowercase status
    // and unit_type vocabularies stay valid — the new uppercase/category
    // columns sit alongside them.
    const growthDdl: string[] = [
      // House requests: HMAC phone lookup, estate/budget mirrors, category,
      // 30-day expiry and a client idempotency key. Raw phones stay in the
      // legacy columns for the existing unlock flow; new code keys off the
      // digest and never returns raw numbers publicly.
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS phone_hmac TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS estate TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS budget_kes INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL`,
      `ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT ''`,
      `UPDATE house_requests SET estate = area WHERE estate = '' AND area <> ''`,
      `UPDATE house_requests SET budget_kes = GREATEST(budget_max_kes, max_budget_kes) WHERE budget_kes <> GREATEST(budget_max_kes, max_budget_kes)`,
      `UPDATE house_requests SET unit_category = CASE unit_type WHEN 'bedsitter' THEN 'BEDSITTER' WHEN '1br' THEN '1BR' WHEN '2br' THEN '2BR' WHEN '3br_plus' THEN '3BR' WHEN 'commercial_shop' THEN 'SHOP' ELSE 'OTHER' END WHERE unit_category = ''`,
      `UPDATE house_requests SET expires_at = created_at + INTERVAL '30 days' WHERE expires_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_house_requests_phone_hmac ON house_requests(phone_hmac)`,
      `CREATE INDEX IF NOT EXISTS idx_house_requests_expiry ON house_requests(status, expires_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_house_requests_idempotency ON house_requests(idempotency_key) WHERE idempotency_key <> ''`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_house_requests_unit_category'
            AND conrelid = to_regclass('public.house_requests')
        ) THEN
          ALTER TABLE house_requests
            ADD CONSTRAINT chk_house_requests_unit_category
            CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
        END IF;
      END $$`,
      // Scout pitch board (spec table name). Legacy responses stay untouched.
      `CREATE TABLE IF NOT EXISTS house_request_pitches (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES house_requests(id) ON DELETE CASCADE,
        scout_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
        listing_id TEXT NOT NULL DEFAULT '',
        listing_code TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_house_request_pitches_request ON house_request_pitches(request_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_house_request_pitches_scout ON house_request_pitches(scout_id, created_at)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_house_request_pitches_idempotency ON house_request_pitches(idempotency_key) WHERE idempotency_key <> ''`,
      // Listings: media kind, spec-named TikTok URL mirror, canonical unit
      // category, visibility scope and the freshness verification stamp.
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'IMAGE'`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS tiktok_url TEXT NULL`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS visibility_scope TEXT NOT NULL DEFAULT 'PUBLIC'`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ NULL`,
      `UPDATE property_listings SET last_verified_at = COALESCE(last_confirmed_at, updated_at, created_at) WHERE last_verified_at IS NULL`,
      `UPDATE property_listings SET unit_category = CASE unit_type WHEN 'bedsitter' THEN 'BEDSITTER' WHEN '1br' THEN '1BR' WHEN '2br' THEN '2BR' WHEN '3br_plus' THEN '3BR' WHEN 'commercial_shop' THEN 'SHOP' ELSE 'OTHER' END WHERE unit_category = ''`,
      `UPDATE property_listings SET tiktok_url = tiktok_video_url WHERE tiktok_url IS NULL AND tiktok_video_url IS NOT NULL`,
      `UPDATE property_listings SET media_kind = CASE WHEN video_url <> '' OR tiktok_video_id IS NOT NULL THEN 'VIDEO' ELSE 'IMAGE' END`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_media_kind'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_media_kind
            CHECK (media_kind IN ('VIDEO', 'IMAGE'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_visibility_scope'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_visibility_scope
            CHECK (visibility_scope IN ('VERIFIED_SCOUTS', 'PUBLIC', 'PRIVATE'));
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_property_listings_unit_category'
            AND conrelid = to_regclass('public.property_listings')
        ) THEN
          ALTER TABLE property_listings
            ADD CONSTRAINT chk_property_listings_unit_category
            CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
        END IF;
      END $$`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_visibility_fresh ON property_listings(visibility_scope, moderation_status, last_verified_at)`,
      // Move-in services directory (v1 placeholders; admin verifies + edits).
      `CREATE TABLE IF NOT EXISTS move_in_services (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        area_coverage TEXT NOT NULL DEFAULT '',
        pricing_note TEXT NOT NULL DEFAULT '',
        verified BOOLEAN NOT NULL DEFAULT FALSE,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_move_in_services_category_active ON move_in_services(category, active, verified)`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_move_in_services_category'
            AND conrelid = to_regclass('public.move_in_services')
        ) THEN
          ALTER TABLE move_in_services
            ADD CONSTRAINT chk_move_in_services_category
            CHECK (category IN ('MOVERS', 'CLEANING', 'GAS_WATER', 'PEST_CONTROL', 'WIFI_CCTV'));
        END IF;
      END $$`,
      `INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
       VALUES ('movein-eld-movers-placeholder', 'Eldoret Movers (Placeholder)', 'MOVERS', '', 'Langas, Pioneer, Kapsoya, Elgon View, Town/CBD', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      `INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
       VALUES ('movein-eld-cleaning-placeholder', 'Eldoret Cleaning (Placeholder)', 'CLEANING', '', 'Langas, Pioneer, Kapsoya, Elgon View, Town/CBD', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      `INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
       VALUES ('movein-eld-gaswater-placeholder', 'Gas & Water Delivery (Placeholder)', 'GAS_WATER', '', 'Langas, Pioneer, Kapsoya, Racecourse', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      `INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
       VALUES ('movein-eld-pest-placeholder', 'Pest Control (Placeholder)', 'PEST_CONTROL', '', 'Eldoret town-wide', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      `INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
       VALUES ('movein-eld-wificctv-placeholder', 'WiFi & CCTV Installation (Placeholder)', 'WIFI_CCTV', '', 'Eldoret town-wide', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
       ON CONFLICT (id) DO NOTHING`,
    ];
    for (const statement of growthDdl) await client.query(statement);

    // 0027 — client house-match consent, push subscriptions, publication triggers and delivery queue.
    for (const statement of HOUSE_ALERT_DDL) await client.query(statement);

    // 0029 — public viewing bookings + scout/agent push subscriptions.
    for (const statement of VIEWING_BOOKING_DDL) await client.query(statement);

    // 0031 — FCM push subscriptions + WhatsApp broadcast subscribers.
    for (const statement of NOTIFICATION_DDL) await client.query(statement);

    // 0032 — vendors/fundis directory, workspace + per-property repair routing
    // and three-party dispatch state. Additive only: no Till, commission,
    // viewing-fee or receipt column is touched.
    for (const statement of VENDOR_DISPATCH_DDL) await client.query(statement);

    // 0033 — split rent vs penalty/agency payment rails and the public founder
    // profile. Additive only: no ledger, commission, viewing-fee, receipt or
    // Till column is touched; the seeds are guarded by schema_meta markers.
    for (const statement of SPLIT_RAILS_DDL) await client.query(statement);

    // 0034 — one-time seed of the shipped founder portrait
    // (/images/founder-beavon-atambo.png). Data only; the UI falls back to the
    // founder's initials whenever the URL is empty or the image fails to load.
    for (const statement of FOUNDER_PORTRAIT_DDL) await client.query(statement);

    // Beavon Atambo / Ambua Nest Realty (+254 722 712 935) is the verified
    // primary agency profile on the marketplace. Optional: a stale schema must
    // never block the boot transaction.
    await runOptionalStatement(
      client,
      "marketplace primary agent seed",
      `
        INSERT INTO marketplace_agents (
          id, agency_id, user_id, full_name, agency_name, phone, whatsapp_phone,
          id_or_brs_ref, eldoret_areas, verification_status, verified_by, verified_at,
          account_type, trusted_bypass, primary_county, primary_city, operating_estates
        )
        SELECT
          'ambua-nest-primary-agent', a.id, '', 'Beavon Atambo', 'Ambua Nest Realty',
          '254722712935', '254722712935', 'PRIMARY-AGENCY',
          ARRAY['Pioneer','Langas','Kapsoya','Racecourse','West Indies','Annex','Elgon View','Kisumu Road','Kimumu','Kahoya','Action','Town/CBD'],
          'verified', 'system', NOW(), 'admin', TRUE, 'Uasin Gishu', 'Eldoret',
          ARRAY['Pioneer','Langas','Kapsoya','Racecourse','West Indies','Annex','Elgon View','Kisumu Road','Kimumu','Kahoya','Action','Town/CBD']
        FROM agencies a
        WHERE a.is_platform_owner = TRUE
        ORDER BY a.is_primary DESC, a.created_at ASC
        LIMIT 1
        ON CONFLICT (id) DO UPDATE
          SET verification_status = 'verified',
              account_type = 'admin',
              trusted_bypass = TRUE,
              phone = EXCLUDED.phone,
              whatsapp_phone = EXCLUDED.whatsapp_phone,
              updated_at = NOW()
      `
    );

    // ---- Assistant OTP challenges (0035) --------------------------------
    // Public-site visitors who want their own balances/reports must prove they
    // hold the phone number: we text a 4-digit code over WhatsApp and mint a
    // session only after it is returned. The code is stored as an HMAC keyed by
    // ASSISTANT_OTP_SECRET (a 10,000-value space is otherwise reversible from
    // a database dump). Idempotent and additive: no existing table is touched.
    const assistantOtpDdl: string[] = [
      `CREATE TABLE IF NOT EXISTS assistant_otp_challenges (
        id text PRIMARY KEY NOT NULL,
        agency_id text NOT NULL,
        phone text NOT NULL,
        code_hash text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 5,
        status text NOT NULL DEFAULT 'pending',
        role text NOT NULL DEFAULT 'guest',
        tenant_id text NOT NULL DEFAULT '',
        landlord_name text NOT NULL DEFAULT '',
        actor_name text NOT NULL DEFAULT '',
        session_token_hash text NOT NULL DEFAULT '',
        expires_at timestamp with time zone NOT NULL,
        session_expires_at timestamp with time zone,
        created_at timestamp with time zone NOT NULL DEFAULT now(),
        updated_at timestamp with time zone NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_assistant_otp_phone ON assistant_otp_challenges (phone)`,
      `CREATE INDEX IF NOT EXISTS idx_assistant_otp_session ON assistant_otp_challenges (session_token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_assistant_otp_status ON assistant_otp_challenges (status)`,
      // Housekeeping: a challenge older than 30 days is never usable again.
      `DELETE FROM assistant_otp_challenges WHERE created_at < now() - interval '30 days'`,
    ];
    for (const statement of assistantOtpDdl) {
      await runOptionalStatement(client, "assistant otp challenges", statement);
    }

    // ---- Listing status tracking (0036) ---------------------------------
    // Timestamps + actor fields for the taken <-> available transition, plus
    // a public `view_count` column separate from the admin-side `views_count`.
    // Additive and replayable: every statement uses IF NOT EXISTS.
    const listingStatusDdl: string[] = [
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ NULL`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ NULL`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS taken_by_actor TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS reopened_by_actor TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS status_actor_role TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_view_count ON property_listings (view_count)`,
      `CREATE INDEX IF NOT EXISTS idx_property_listings_taken_at ON property_listings (taken_at) WHERE taken_at IS NOT NULL`,
    ];
    for (const statement of listingStatusDdl) {
      await runOptionalStatement(client, "listing status tracking", statement);
    }

    // ---- Per-agency WhatsApp channels + tenant-bound OTP step-up (0037) ---
    // `agency_whatsapp_channels` is the strict routing table: the inbound
    // `phone_number_id` (globally unique) resolves the agency, `waba_id` is the
    // secondary key, and the token is AES-256-GCM ciphertext keyed only by
    // WHATSAPP_TOKEN_ENC_KEY. `is_sandbox_only` marks a test channel that must
    // never deliver a live invoice, balance or receipt.
    //
    // `whatsapp_otp_challenges` is bound to (agency_id, phone_e164, tenant_id)
    // and stores an HMAC of the code keyed by WHATSAPP_OTP_HMAC_KEY. Additive
    // and replayable: every statement uses IF NOT EXISTS and no existing
    // table, column or constraint is altered.
    const whatsappChannelsDdl: string[] = [
      `CREATE TABLE IF NOT EXISTS agency_whatsapp_channels (
        id text PRIMARY KEY NOT NULL,
        agency_id text NOT NULL,
        waba_id text NOT NULL DEFAULT '',
        phone_number_id text NOT NULL,
        display_phone text NOT NULL DEFAULT '',
        encrypted_access_token text NOT NULL DEFAULT '',
        key_version integer NOT NULL DEFAULT 1,
        is_active boolean NOT NULL DEFAULT TRUE,
        is_sandbox_only boolean NOT NULL DEFAULT FALSE,
        created_at timestamp with time zone NOT NULL DEFAULT now(),
        updated_at timestamp with time zone NOT NULL DEFAULT now()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_wa_channels_phone_number_id ON agency_whatsapp_channels (phone_number_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_wa_channels_agency ON agency_whatsapp_channels (agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agency_wa_channels_waba ON agency_whatsapp_channels (waba_id) WHERE waba_id <> ''`,
      `CREATE TABLE IF NOT EXISTS whatsapp_otp_challenges (
        id text PRIMARY KEY NOT NULL,
        agency_id text NOT NULL,
        phone_e164 text NOT NULL,
        tenant_id text NOT NULL DEFAULT '',
        code_hash text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 5,
        status text NOT NULL DEFAULT 'pending',
        locked_at timestamp with time zone,
        expires_at timestamp with time zone NOT NULL,
        created_at timestamp with time zone NOT NULL DEFAULT now(),
        updated_at timestamp with time zone NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_otp_binding ON whatsapp_otp_challenges (agency_id, phone_e164, tenant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_otp_status ON whatsapp_otp_challenges (status, expires_at)`,
      `ALTER TABLE tenants ADD COLUMN IF NOT EXISTS whatsapp_bsuid TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_tenants_whatsapp_bsuid ON tenants (whatsapp_bsuid) WHERE whatsapp_bsuid <> ''`,
      // Housekeeping: nothing older than 30 days is usable again.
      `DELETE FROM whatsapp_otp_challenges WHERE created_at < now() - interval '30 days'`,
    ];
    for (const statement of whatsappChannelsDdl) {
      await runOptionalStatement(client, "agency whatsapp channels", statement);
    }

    // ---- WebAuthn Passkeys / Fingerprint & Face Scan (0038) --------------
    // One row per registered platform authenticator. Only the credential id
    // and COSE public key are stored; no private material ever reaches the
    // server. Additive and replayable (every statement is IF NOT EXISTS).
    const webauthnCredentialsDdl: string[] = [
      `CREATE TABLE IF NOT EXISTS webauthn_credentials (
        id text PRIMARY KEY NOT NULL,
        actor_id text NOT NULL,
        agency_id text NOT NULL,
        credential_id text NOT NULL,
        public_key text NOT NULL,
        counter integer NOT NULL DEFAULT 0,
        transports text[] NOT NULL DEFAULT '{}'::text[],
        device_name text NOT NULL DEFAULT 'This device',
        session_scope text NOT NULL DEFAULT 'admin',
        created_at timestamp with time zone NOT NULL DEFAULT now()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_webauthn_credentials_credential_id
        ON webauthn_credentials (credential_id)`,
      `CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_actor
        ON webauthn_credentials (actor_id, agency_id)`,
      `CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_scope
        ON webauthn_credentials (session_scope)`,
    ];
    for (const statement of webauthnCredentialsDdl) {
      await runOptionalStatement(client, "webauthn credentials", statement);
    }

    // Record which bootstrap build completed. Never fatal: the marker is a
    // diagnostic, not a functional dependency.
    await runOptionalStatement(
      client,
      "bootstrap version marker",
      `
        INSERT INTO schema_meta (key, value, updated_at)
        VALUES ('bootstrap_version', $1, NOW())
        ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value, updated_at = NOW()
      `,
      [BOOTSTRAP_VERSION]
    );

    // Probe the transaction one last time before committing, so a broken
    // transaction can never be reported as a successful bootstrap.
    await client.query("SELECT 1");

    await client.commit();
    globalForBootstrap.__ambuaNestDbReady = true;
    globalForBootstrap.__ambuaNestBootstrapLastError = null;
    globalForBootstrap.__ambuaNestBootstrapReadyAt = new Date().toISOString();
    console.log(
      `[Ambua Nest Bootstrap] committed — build ${BOOTSTRAP_VERSION} applied successfully`
    );
  } catch (error) {
    await client.rollback();
    globalForBootstrap.__ambuaNestDbReady = false;
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureDatabaseReady(force = false): Promise<void> {
  if (!force && globalForBootstrap.__ambuaNestDbReady) {
    return;
  }

  if (!force && globalForBootstrap.__ambuaNestDbReadyPromise) {
    return globalForBootstrap.__ambuaNestDbReadyPromise;
  }

  const promise = (async () => {
    try {
      await runSchemaMigrations();
    } catch (firstError) {
      // Replay once from a clean transaction. The failed attempt was already
      // rolled back, so this is a genuinely fresh start: transient connection
      // blips, a Render restart mid-DDL and "the database was still starting
      // up" all recover on their own instead of leaving the site stuck.
      const delayMs = isTransientDatabaseError(firstError) ? 1000 : 250;
      console.warn(
        `[Ambua Nest Bootstrap] attempt 1 failed (build ${BOOTSTRAP_VERSION}); replaying once in ${delayMs}ms:`,
        firstError instanceof Error ? firstError.message : firstError
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await runSchemaMigrations();
    }
  })().catch((err) => {
    globalForBootstrap.__ambuaNestDbReadyPromise = undefined;
    globalForBootstrap.__ambuaNestDbReady = false;
    globalForBootstrap.__ambuaNestBootstrapLastError =
      err instanceof Error ? err.message : String(err);
    console.error(
      `[Ambua Nest Bootstrap] build ${BOOTSTRAP_VERSION} FAILED after a replay:`,
      globalForBootstrap.__ambuaNestBootstrapLastError
    );
    throw err;
  });

  globalForBootstrap.__ambuaNestDbReadyPromise = promise;
  return promise;
}

/**
 * Connection-level failures worth retrying once (Render restarts, failovers,
 * "the database system is starting up"). DDL/logic errors are never retried.
 */
function isTransientDatabaseError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errObj = error as { code?: string; cause?: { code?: string } };
  const code = errObj.code ?? errObj.cause?.code ?? "";
  return (
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "ECONNRESET" ||
    code === "57P01" || // admin shutdown
    code === "57P02" || // crash shutdown
    code === "57P03" || // cannot connect now (starting up)
    code === "08000" ||
    code === "08003" ||
    code === "08006"
  );
}

function isSchemaMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errObj = error as { code?: string; cause?: { code?: string } };
  const code = errObj.code ?? errObj.cause?.code;
  return code === "42P01" || code === "42703";
}

function isHouseAlertSchemaError(error: unknown): boolean {
  if (isSchemaMissingError(error)) return true;
  if (!error || typeof error !== "object") return false;
  const errObj = error as { code?: string; cause?: { code?: string } };
  const code = errObj.code ?? errObj.cause?.code;
  return code === "42P10" || code === "42704"; // missing unique index / missing object
}

/** Targeted lazy repair for public requests/alerts, including indexes and constraints. */
export async function ensureHouseAlertSchema(force = false): Promise<void> {
  if (!force) {
    const probe = await pool.query<{ missing: string[] }>(HOUSE_ALERT_SCHEMA_PROBE);
    if (!probe.rows[0]?.missing?.length) return;
  }

  const raw = await pool.connect();
  const client = wrapClientInSavepoints(raw);
  try {
    await client.begin();
    // Use the same lock as the startup bootstrap so a cold start and a lazy repair cannot race.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))");
    if (!force) {
      const probe = await client.query(HOUSE_ALERT_SCHEMA_PROBE);
      if (!(probe.rows[0] as { missing?: string[] } | undefined)?.missing?.length) {
        await client.commit();
        return;
      }
      console.warn("[house-alerts] Repairing PostgreSQL schema:", (probe.rows[0] as { missing: string[] }).missing.join(", "));
    }
    for (const statement of HOUSE_REQUEST_DDL) await client.query(statement);
    for (const statement of HOUSE_ALERT_DDL) await client.query(statement);
    const verification = await client.query(HOUSE_ALERT_SCHEMA_PROBE);
    const missing = (verification.rows[0] as { missing?: string[] } | undefined)?.missing ?? [];
    if (missing.length) throw new Error(`[house-alerts] PostgreSQL schema still missing: ${missing.join(", ")}`);
    await client.commit();
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureHouseAlertDatabaseReady(): Promise<void> {
  try { await ensureDatabaseReady(); }
  catch { /* Startup logged it; targeted repair below can still recover an unrelated failure. */ }
  await ensureHouseAlertSchema();
}

/** Public feature routes repair their own schema even if a prior startup bootstrap failed. */
export async function withHouseAlertDatabaseReady<T>(operation: () => Promise<T>): Promise<T> {
  await ensureHouseAlertDatabaseReady();
  try { return await operation(); }
  catch (error) {
    if (!isHouseAlertSchemaError(error)) throw error;
    await ensureHouseAlertSchema(true);
    return operation();
  }
}

/** Targeted lazy repair for the notification layer, mirroring `ensureViewingBookingSchema`. */
export async function ensureNotificationSchema(force = false): Promise<void> {
  if (!force) {
    const probe = await pool.query<{ missing: string[] }>(NOTIFICATION_SCHEMA_PROBE);
    if (!probe.rows[0]?.missing?.length) return;
  }

  const raw = await pool.connect();
  const client = wrapClientInSavepoints(raw);
  try {
    await client.begin();
    // Use the same lock as the startup bootstrap so a cold start and a lazy repair cannot race.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))");
    if (!force) {
      const probe = await client.query(NOTIFICATION_SCHEMA_PROBE);
      if (!(probe.rows[0] as { missing?: string[] } | undefined)?.missing?.length) {
        await client.commit();
        return;
      }
      console.warn("[notifications] Repairing PostgreSQL schema:", (probe.rows[0] as { missing: string[] }).missing.join(", "));
    }
    for (const statement of NOTIFICATION_DDL) await client.query(statement);
    const verification = await client.query(NOTIFICATION_SCHEMA_PROBE);
    const missing = (verification.rows[0] as { missing?: string[] } | undefined)?.missing ?? [];
    if (missing.length) throw new Error(`[notifications] PostgreSQL schema still missing: ${missing.join(", ")}`);
    await client.commit();
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureNotificationDatabaseReady(): Promise<void> {
  try { await ensureDatabaseReady(); }
  catch { /* Startup logged it; targeted repair below can still recover an unrelated failure. */ }
  await ensureNotificationSchema();
}

/** Notification routes repair their own schema even if a prior startup bootstrap failed. */
export async function withNotificationDatabaseReady<T>(operation: () => Promise<T>): Promise<T> {
  await ensureNotificationDatabaseReady();
  try { return await operation(); }
  catch (error) {
    if (!isHouseAlertSchemaError(error)) throw error;
    await ensureNotificationSchema(true);
    return operation();
  }
}

/** Targeted lazy repair for viewing bookings, mirroring `ensureHouseAlertSchema`. */
export async function ensureViewingBookingSchema(force = false): Promise<void> {
  if (!force) {
    const probe = await pool.query<{ missing: string[] }>(VIEWING_BOOKING_SCHEMA_PROBE);
    if (!probe.rows[0]?.missing?.length) return;
  }

  const raw = await pool.connect();
  const client = wrapClientInSavepoints(raw);
  try {
    await client.begin();
    // Use the same lock as the startup bootstrap so a cold start and a lazy repair cannot race.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))");
    if (!force) {
      const probe = await client.query(VIEWING_BOOKING_SCHEMA_PROBE);
      if (!(probe.rows[0] as { missing?: string[] } | undefined)?.missing?.length) {
        await client.commit();
        return;
      }
      console.warn("[viewing-bookings] Repairing PostgreSQL schema:", (probe.rows[0] as { missing: string[] }).missing.join(", "));
    }
    for (const statement of VIEWING_BOOKING_DDL) await client.query(statement);
    const verification = await client.query(VIEWING_BOOKING_SCHEMA_PROBE);
    const missing = (verification.rows[0] as { missing?: string[] } | undefined)?.missing ?? [];
    if (missing.length) throw new Error(`[viewing-bookings] PostgreSQL schema still missing: ${missing.join(", ")}`);
    await client.commit();
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureViewingBookingDatabaseReady(): Promise<void> {
  try { await ensureDatabaseReady(); }
  catch { /* Startup logged it; targeted repair below can still recover an unrelated failure. */ }
  await ensureViewingBookingSchema();
}

/** Viewing-booking feature routes repair their own schema even if a prior startup bootstrap failed. */
export async function withViewingBookingDatabaseReady<T>(operation: () => Promise<T>): Promise<T> {
  await ensureViewingBookingDatabaseReady();
  try { return await operation(); }
  catch (error) {
    if (!isHouseAlertSchemaError(error)) throw error;
    await ensureViewingBookingSchema(true);
    return operation();
  }
}

/** Targeted lazy repair for the vendor-dispatch schema (migration 0032). */
export async function ensureVendorDispatchSchema(force = false): Promise<void> {
  if (!force) {
    const probe = await pool.query<{ missing: string[] }>(VENDOR_DISPATCH_SCHEMA_PROBE);
    if (!probe.rows[0]?.missing?.length) return;
  }

  const raw = await pool.connect();
  const client = wrapClientInSavepoints(raw);
  try {
    await client.begin();
    // Use the same lock as the startup bootstrap so a cold start and a lazy repair cannot race.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))");
    if (!force) {
      const probe = await client.query(VENDOR_DISPATCH_SCHEMA_PROBE);
      if (!(probe.rows[0] as { missing?: string[] } | undefined)?.missing?.length) {
        await client.commit();
        return;
      }
      console.warn("[vendors] Repairing PostgreSQL schema:", (probe.rows[0] as { missing: string[] }).missing.join(", "));
    }
    for (const statement of VENDOR_DISPATCH_DDL) await client.query(statement);
    const verification = await client.query(VENDOR_DISPATCH_SCHEMA_PROBE);
    const missing = (verification.rows[0] as { missing?: string[] } | undefined)?.missing ?? [];
    if (missing.length) throw new Error(`[vendors] PostgreSQL schema still missing: ${missing.join(", ")}`);
    await client.commit();
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureVendorDispatchDatabaseReady(): Promise<void> {
  try { await ensureDatabaseReady(); }
  catch { /* Startup logged it; targeted repair below can still recover an unrelated failure. */ }
  await ensureVendorDispatchSchema();
}

/** Vendor-dispatch routes repair their own schema even if a prior startup bootstrap failed. */
export async function withVendorDispatchDatabaseReady<T>(operation: () => Promise<T>): Promise<T> {
  await ensureVendorDispatchDatabaseReady();
  try { return await operation(); }
  catch (error) {
    if (!isSchemaMissingError(error)) throw error;
    await ensureVendorDispatchSchema(true);
    return operation();
  }
}

/** Targeted lazy repair for the split rails / founder profile schema (0033). */
export async function ensureSplitRailsSchema(force = false): Promise<void> {
  if (!force) {
    const probe = await pool.query<{ missing: string[] }>(SPLIT_RAILS_SCHEMA_PROBE);
    if (!probe.rows[0]?.missing?.length) return;
  }

  const raw = await pool.connect();
  const client = wrapClientInSavepoints(raw);
  try {
    await client.begin();
    // Same advisory lock as the startup bootstrap: a cold start and a lazy
    // repair must never race on the same columns.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ambua_nest_realty_bootstrap', 0))");
    if (!force) {
      const probe = await client.query(SPLIT_RAILS_SCHEMA_PROBE);
      if (!(probe.rows[0] as { missing?: string[] } | undefined)?.missing?.length) {
        await client.commit();
        return;
      }
      console.warn("[split-rails] Repairing PostgreSQL schema:", (probe.rows[0] as { missing: string[] }).missing.join(", "));
    }
    for (const statement of SPLIT_RAILS_DDL) await client.query(statement);
    const verification = await client.query(SPLIT_RAILS_SCHEMA_PROBE);
    const missing = (verification.rows[0] as { missing?: string[] } | undefined)?.missing ?? [];
    if (missing.length) throw new Error(`[split-rails] PostgreSQL schema still missing: ${missing.join(", ")}`);
    await client.commit();
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    raw.release();
  }
}

export async function ensureSplitRailsDatabaseReady(): Promise<void> {
  try { await ensureDatabaseReady(); }
  catch { /* Startup logged it; the targeted repair below can still recover. */ }
  await ensureSplitRailsSchema();
}

/** Split-rail routes repair their own schema even if a prior startup bootstrap failed. */
export async function withSplitRailsDatabaseReady<T>(operation: () => Promise<T>): Promise<T> {
  await ensureSplitRailsDatabaseReady();
  try { return await operation(); }
  catch (error) {
    if (!isSchemaMissingError(error)) throw error;
    await ensureSplitRailsSchema(true);
    return operation();
  }
}

export async function withDatabaseReady<T>(
  operation: () => Promise<T>
): Promise<T> {
  await ensureDatabaseReady();
  try {
    return await operation();
  } catch (error) {
    if (isSchemaMissingError(error)) {
      await ensureDatabaseReady(true);
      return await operation();
    }
    throw error;
  }
}
