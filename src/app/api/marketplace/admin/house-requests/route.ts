import { NextRequest } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { houseRequests, whatsappInboundLog } from "@/db/schema";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/house-requests — open leads + recent WhatsApp matcher log. */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const status = (request.nextUrl.searchParams.get("status") ?? "open").trim();
      const requests = await db
        .select()
        .from(houseRequests)
        .where(status && status !== "all" ? eq(houseRequests.status, status) : undefined)
        .orderBy(desc(houseRequests.createdAt))
        .limit(200);
      const inbound = await db.select().from(whatsappInboundLog).orderBy(desc(whatsappInboundLog.receivedAt)).limit(50);
      return Response.json({ requests, inbound });
    });
  } catch (error) {
    return internalError(error);
  }
}

const patchSchema = z.object({ id: z.string().min(1), status: z.enum(["open", "matched", "closed"]) });

/** PATCH — update a house request's status. */
export async function PATCH(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const body = await request.json().catch(() => null);
      const { denied } = await requireMarketplaceAdmin(request, body);
      if (denied) return denied;
      const parsed = patchSchema.safeParse(body);
      if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
      const [updated] = await db.update(houseRequests).set({ status: parsed.data.status }).where(eq(houseRequests.id, parsed.data.id)).returning();
      if (!updated) return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json({ request: updated });
    });
  } catch (error) {
    return internalError(error);
  }
}
