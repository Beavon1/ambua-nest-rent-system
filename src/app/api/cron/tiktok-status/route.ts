import { and, eq, inArray, ne } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { listingTiktokPublishes, scoutTiktokAccounts } from "@/db/schema";
import { fetchTiktokPublishStatus } from "@/lib/integrations/tiktok-publish";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/cron/tiktok-status
 * Polls TikTok publish_id status for pending/processing cross-posts and
 * updates `listing_tiktok_publishes`.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = request.headers.get("authorization") ?? "";
    if (authHeader !== `Bearer ${cronSecret}`) {
      return Response.json(
        { error: "Unauthorized." },
        { status: 401, headers: NO_STORE }
      );
    }
  }

  const jobs = await db
    .select()
    .from(listingTiktokPublishes)
    .where(
      and(
        inArray(listingTiktokPublishes.status, ["pending", "processing"]),
        ne(listingTiktokPublishes.publishId, "")
      )
    )
    .limit(50);

  if (jobs.length === 0) {
    return Response.json({ checked: 0, updated: 0 }, { headers: NO_STORE });
  }

  const now = new Date();
  let updated = 0;

  for (const job of jobs) {
    const [account] = await db
      .select()
      .from(scoutTiktokAccounts)
      .where(eq(scoutTiktokAccounts.scoutId, job.scoutId))
      .limit(1);

    if (!account?.accessTokenEncrypted) {
      await db
        .update(listingTiktokPublishes)
        .set({
          status: "failed",
          errorMessage: "Scout TikTok account disconnected.",
          lastCheckedAt: now,
          updatedAt: now,
        })
        .where(eq(listingTiktokPublishes.id, job.id));
      updated += 1;
      continue;
    }

    const result = await fetchTiktokPublishStatus(
      account.accessTokenEncrypted,
      job.publishId
    );

    await db
      .update(listingTiktokPublishes)
      .set({
        status: result.status,
        ...(result.tiktokVideoId ? { tiktokVideoId: result.tiktokVideoId } : {}),
        ...(result.tiktokVideoUrl ? { tiktokVideoUrl: result.tiktokVideoUrl } : {}),
        errorMessage: result.errorMessage ?? "",
        lastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(listingTiktokPublishes.id, job.id));
    updated += 1;
  }

  return Response.json(
    { checked: jobs.length, updated },
    { headers: NO_STORE }
  );
}
