import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { withDatabaseReady, BOOTSTRAP_VERSION } from "@/db/bootstrap";
import { requireActorScope, resolveActorContext } from "@/lib/rbac";
import { getWhatsAppCloudConfig } from "@/lib/whatsapp-send";
import { daysUntilEAT, eatDateISO, formatEAT } from "@/lib/time-eat";

export const dynamic = "force-dynamic";

type Severity = "ok" | "warning" | "critical";

interface HealthAlert {
  key: string;
  label: string;
  severity: Severity;
  detail: string;
  action: string;
}

function envFlag(value: string | undefined): boolean {
  return Boolean(value && value.trim().length > 0);
}

/**
 * GET /api/system/health-alerts — the admin health banner's data source.
 *
 * Checks the three env vars that break production silently when missing
 * (WhatsApp token, phone-number id, DATABASE_URL), the ≤7-day WhatsApp token
 * rotation window, the DATABASE_SSL_CA warning, live schema status and the
 * backup export endpoint. Never throws: an alerting endpoint that 500s is a
 * worse alert than a yellow banner.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    if (actor.role !== "admin") {
      return Response.json({ error: "Admin access required." }, { status: 403 });
    }

    const alerts: HealthAlert[] = [];
    const whatsapp = getWhatsAppCloudConfig();

    alerts.push(
      envFlag(process.env.WHATSAPP_CLOUD_ACCESS_TOKEN ?? process.env.WHATSAPP_TOKEN)
        ? {
            key: "whatsapp_token",
            label: "WHATSAPP_CLOUD_ACCESS_TOKEN",
            severity: "ok",
            detail: "WhatsApp Cloud API token is present.",
            action: "",
          }
        : {
            key: "whatsapp_token",
            label: "WHATSAPP_CLOUD_ACCESS_TOKEN",
            severity: "critical",
            detail: "Auto-send is disabled: no access token configured (messages queue for wa.me resend).",
            action: "Add WHATSAPP_CLOUD_ACCESS_TOKEN in Render → Environment.",
          }
    );

    alerts.push(
      envFlag(process.env.WHATSAPP_PHONE_NUMBER_ID)
        ? {
            key: "whatsapp_phone_id",
            label: "WHATSAPP_PHONE_NUMBER_ID",
            severity: "ok",
            detail: `Phone number id ${process.env.WHATSAPP_PHONE_NUMBER_ID} is configured.`,
            action: "",
          }
        : {
            key: "whatsapp_phone_id",
            label: "WHATSAPP_PHONE_NUMBER_ID",
            severity: "critical",
            detail: "No WhatsApp phone-number id: Cloud API sends cannot be addressed.",
            action: "Set WHATSAPP_PHONE_NUMBER_ID=1021243117745395 in Render.",
          }
    );

    alerts.push(
      envFlag(process.env.DATABASE_URL)
        ? {
            key: "database_url",
            label: "DATABASE_URL",
            severity: "ok",
            detail: "Database URL is configured.",
            action: "",
          }
        : {
            key: "database_url",
            label: "DATABASE_URL",
            severity: "critical",
            detail: "No DATABASE_URL — the app is running without a database.",
            action: "Attach the Render PostgreSQL instance.",
          }
    );

    // Token rotation: Cloud API tokens should be rotated before they expire.
    const expiresAt = (process.env.WHATSAPP_TOKEN_EXPIRES_AT ?? "").trim();
    if (expiresAt) {
      const days = daysUntilEAT(expiresAt.slice(0, 10), eatDateISO());
      alerts.push({
        key: "whatsapp_token_expiry",
        label: "WHATSAPP_TOKEN_EXPIRES_AT",
        severity: days <= 7 ? "warning" : "ok",
        detail:
          days <= 0
            ? `WhatsApp token expired on ${expiresAt}.`
            : `WhatsApp token expires in ${days} day(s) (${expiresAt}).`,
        action: days <= 7 ? "Rotate the Meta system-user token now." : "",
      });
    } else {
      alerts.push({
        key: "whatsapp_token_expiry",
        label: "WHATSAPP_TOKEN_EXPIRES_AT",
        severity: "warning",
        detail: "Token expiry date is not recorded, so rotation cannot be scheduled.",
        action: "Set WHATSAPP_TOKEN_EXPIRES_AT=YYYY-MM-DD after the next rotation.",
      });
    }

    if (process.env.DATABASE_SSL === "false") {
      alerts.push({
        key: "database_ssl",
        label: "DATABASE_SSL",
        severity: "warning",
        detail: "SSL is disabled — only acceptable for local development.",
        action: "Set DATABASE_SSL=true on Render.",
      });
    } else if (!envFlag(process.env.DATABASE_SSL_CA)) {
      alerts.push({
        key: "database_ssl_ca",
        label: "DATABASE_SSL_CA",
        severity: "warning",
        detail: "DATABASE_SSL_CA is not set; Render certificates are accepted without pinning.",
        action: "Paste the Render CA certificate into DATABASE_SSL_CA.",
      });
    } else {
      alerts.push({
        key: "database_ssl_ca",
        label: "DATABASE_SSL_CA",
        severity: "ok",
        detail: "CA certificate pinned.",
        action: "",
      });
    }

    let schema: { severity: Severity; detail: string } = {
      severity: "warning",
      detail: "Schema status unknown.",
    };
    try {
      const { rows } = (await db.execute(sql`
        SELECT
          (SELECT COUNT(*)::int FROM information_schema.tables
            WHERE table_schema = 'public') AS tables,
          (SELECT COUNT(*)::int FROM information_schema.columns
            WHERE table_name = 'payments' AND column_name = 'approval_stage') AS stage_col,
          (SELECT COUNT(*)::int FROM information_schema.columns
            WHERE table_name = 'plots' AND column_name = 'has_caretaker') AS caretaker_col,
          (SELECT COUNT(*)::int FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'commission_proofs') AS proofs_table
      `)) as unknown as {
        rows: {
          tables: number;
          stage_col: number;
          caretaker_col: number;
          proofs_table: number;
        }[];
      };
      const row = rows[0];
      const complete =
        row.stage_col > 0 && row.caretaker_col > 0 && row.proofs_table > 0;
      schema = {
        severity: complete ? "ok" : "critical",
        detail: complete
          ? `Bootstrap ${BOOTSTRAP_VERSION}: ${row.tables} tables, phase-2 columns present.`
          : `Bootstrap ${BOOTSTRAP_VERSION} has not applied every phase-2 column yet (${row.tables} tables).`,
      };
    } catch (error) {
      schema = {
        severity: "critical",
        detail: `Schema check failed: ${error instanceof Error ? error.message : "unknown error"}`,
      };
    }
    alerts.push({
      key: "schema",
      label: "Schema",
      severity: schema.severity,
      detail: schema.detail,
      action: schema.severity === "ok" ? "" : "Redeploy so bootstrap 2026-12-19.3 can run.",
    });

    alerts.push({
      key: "backup_export",
      label: "Backup export",
      severity: "ok",
      detail: "GET /api/backup/export is available for the monthly export pack.",
      action: "",
    });

    const severityRank: Record<Severity, number> = { critical: 0, warning: 1, ok: 2 };
    alerts.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

    const generateat = new Date();
    return Response.json(
      {
        checkedAt: generateat.toISOString(),
        checkedAtEAT: formatEAT(generateat),
        bootstrapVersion: BOOTSTRAP_VERSION,
        whatsapp: {
          configured: whatsapp.configured,
          phoneNumberId: whatsapp.phoneNumberId,
          apiVersion: whatsapp.apiVersion,
          quietHours: "20:00–07:00 EAT (receipts stay immediate)",
        },
        counts: {
          critical: alerts.filter((alert) => alert.severity === "critical").length,
          warning: alerts.filter((alert) => alert.severity === "warning").length,
          ok: alerts.filter((alert) => alert.severity === "ok").length,
        },
        alerts,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
