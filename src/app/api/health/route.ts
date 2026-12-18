import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await withDatabaseReady(async () => {
      await db.execute(sql`SELECT 1`);
    });
    return Response.json({
      ok: true,
      database: "connected",
      tablesReady: true,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[/api/health] Error:", error);
    return Response.json(
      {
        ok: false,
        // Public endpoint: never echo driver/connection details (host names,
        // ports, credentials in a DSN). Operators get the detail in logs.
        error: "Database unavailable",
      },
      { status: 500 }
    );
  }
}
