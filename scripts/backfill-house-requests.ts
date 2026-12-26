/**
 * Idempotent Day-1 Backfill Script for pre-existing tenant house requests.
 *
 * Safe to re-run multiple times without creating duplicates.
 * Normalizes:
 * - Kenyan 07XX / 01XX phones -> 254... via src/lib/phone.ts
 * - Eldoret estate names / aliases (cbd, mtrh, kona junction, uoe, ...) via canonicalArea()
 * - Assigns REQ-ELD- codes for rows missing one
 * - Sets status = "open" when empty
 *
 * Usage:
 *   npx tsx scripts/backfill-house-requests.ts
 */

import "dotenv/config";
import { asc, eq } from "drizzle-orm";
import { db } from "../src/db";
import { houseRequests } from "../src/db/schema";
import { ALL_AREAS_SELECTION, canonicalArea, isAllAreasSelection } from "../src/lib/marketplace/constants";
import { formatRequestCode } from "../src/lib/marketplace/house-requests";
import { normalizeKenyanPhone } from "../src/lib/phone";

async function main() {
  console.log("[backfill-house-requests] Reading existing house_requests...");

  const rows = await db
    .select()
    .from(houseRequests)
    .orderBy(asc(houseRequests.createdAt));

  let seq = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  // Track highest existing REQ-ELD- sequence to stay collision-free.
  for (const row of rows) {
    const match = /^REQ-ELD-(\d+)$/.exec(row.requestCode || "");
    if (match) {
      seq = Math.max(seq, Number(match[1]));
    }
  }

  for (const row of rows) {
    const rawPhone = row.requesterPhone || row.clientPhone || "";
    const normalizedPhone = normalizeKenyanPhone(rawPhone) || rawPhone;

    // `selectedAreas: ["all"]` rows must never leak the sentinel into the
    // `area` column (scouts filter on canonical labels).
    const storedAreas = Array.isArray(row.preferredAreas) ? row.preferredAreas : [];
    const selectedAll = storedAreas.some((a) => isAllAreasSelection(a));
    const explicitAreas = storedAreas
      .filter((a) => !isAllAreasSelection(a))
      .map((a) => canonicalArea(a) || a.trim())
      .filter(Boolean);
    const rawAreaCandidate =
      (row.area && !isAllAreasSelection(row.area) ? row.area : "") ||
      explicitAreas[0] ||
      "";
    const resolvedArea = canonicalArea(rawAreaCandidate) || rawAreaCandidate;

    const normalizedPreferredAreas = selectedAll
      ? [ALL_AREAS_SELECTION]
      : Array.from(new Set(explicitAreas.length ? explicitAreas : resolvedArea ? [resolvedArea] : []));

    const budgetMaxKes = row.budgetMaxKes || row.maxBudgetKes || 0;
    const status = row.status || "open";

    let requestCode = row.requestCode;
    if (!requestCode) {
      seq += 1;
      requestCode = formatRequestCode(seq);
    }

    const needsUpdate =
      row.requestCode !== requestCode ||
      row.requesterPhone !== normalizedPhone ||
      row.clientPhone !== normalizedPhone ||
      row.area !== resolvedArea ||
      row.budgetMaxKes !== budgetMaxKes ||
      row.status !== status ||
      JSON.stringify(row.preferredAreas) !==
        JSON.stringify(normalizedPreferredAreas);

    if (!needsUpdate) {
      skippedCount += 1;
      continue;
    }

    await db
      .update(houseRequests)
      .set({
        requestCode,
        clientPhone: normalizedPhone,
        requesterPhone: normalizedPhone,
        area: resolvedArea,
        preferredAreas: normalizedPreferredAreas,
        budgetMaxKes,
        maxBudgetKes: budgetMaxKes,
        status,
      })
      .where(eq(houseRequests.id, row.id));

    updatedCount += 1;
  }

  console.log(
    `[backfill-house-requests] Done. Total=${rows.length}, Updated=${updatedCount}, Unchanged=${skippedCount}`
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[backfill-house-requests] Failed:", err);
    process.exit(1);
  });
