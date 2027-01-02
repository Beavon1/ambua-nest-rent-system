import { db } from "@/db";
import { getBootstrapStatus, withDatabaseReady } from "@/db/bootstrap";
import { sql } from "drizzle-orm";
import { assertProductionSecurityEnv } from "@/lib/security-env";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await withDatabaseReady(async () => {
      await db.execute(sql`SELECT 1`);
    });
    const bootstrap = getBootstrapStatus();
    const securityEnv = assertProductionSecurityEnv();
    return Response.json({
      ok: true,
      database: "connected",
      tablesReady: true,
      // Variable names only — no secret values ever leave this endpoint.
      securityEnv: {
        ready: securityEnv.ready,
        challengeSecretSource: securityEnv.challengeSecretSource,
        missing: securityEnv.missing,
      },
      // Which bootstrap build actually ran. A deploy that still shows the old
      // version here means Render is serving a stale build — not a DB problem.
      bootstrapVersion: bootstrap.version,
      bootstrapReadyAt: bootstrap.readyAt,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[/api/health] Error:", error);
    const bootstrap = getBootstrapStatus();
    return Response.json(
      {
        ok: false,
        // Public endpoint: never echo driver/connection details (host names,
        // ports, credentials in a DSN). SQLSTATE + message are safe and make
        // "which bootstrap ran and why did it stop" answerable from a browser.
        error: "Database unavailable",
        bootstrapVersion: bootstrap.version,
        bootstrapError: bootstrap.lastError
          ? bootstrap.lastError.replace(/postgres(ql)?:\/\/\S+/gi, "[redacted]").slice(0, 300)
          : null,
      },
      { status: 500 }
    );
  }
}
