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
        error: error instanceof Error ? error.message : "Database unavailable",
      },
      { status: 500 }
    );
  }
}
