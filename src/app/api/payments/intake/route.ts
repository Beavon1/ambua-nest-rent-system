import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { plots } from "@/db/schema";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  createIntakeBatch,
  intakeSummary,
  isIntakeStatus,
  listIntakeRows,
  postIntakeRows,
} from "@/lib/payment-intake";
import { getCurrentPeriod } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Bulk paste, filtering and verification of M-Pesa / bank payment lines.
 *
 * Nothing is posted by the parse step: rows are labelled `verified`,
 * `duplicate`, `unmatched` or `mismatch_suspected`, and only a separate,
 * explicit post moves money. Every row is `agency_id`-scoped.
 *
 * Caretakers may paste for their own plots (their rows still land in the agency
 * queue for the office to verify).
 */
const bodySchema = z.object({
  action: z.enum(["parse", "post"]).default("parse"),
  raw: z.string().max(40000).optional().default(""),
  rowIds: z.array(z.string().trim().max(80)).optional().default([]),
  billingPeriod: z.string().trim().max(10).optional().default(""),
});

/**
 * The plots a landlord session owns, matched the same way every other landlord
 * view matches them (case-insensitive landlord name inside the agency). Returns
 * `undefined` for non-landlord actors, meaning "no restriction".
 */
async function landlordPlotScope(actor: {
  role: string;
  agencyId: string;
  landlordName: string;
}): Promise<string[] | undefined> {
  if (actor.role !== "landlord") return undefined;
  const name = (actor.landlordName || "").trim();
  if (!name) return [];
  const rows = await db
    .select({ id: plots.id })
    .from(plots)
    .where(
      and(
        eq(plots.agencyId, actor.agencyId),
        sql`lower(trim(${plots.landlordName})) = ${name.toLowerCase()}`
      )
    );
  return rows.map((row) => row.id);
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin", "caretaker", "landlord"], "view payment intake");
    if (roleErr) return roleErr;

    const status = request.nextUrl.searchParams.get("status") ?? "";
    const batchId = request.nextUrl.searchParams.get("batchId") ?? "";

    const [rows, summary, plotScope] = await withDatabaseReady(() =>
      Promise.all([
        landlordPlotScope(actor).then((plotIds) =>
          listIntakeRows({
            agencyId: actor.agencyId,
            status: isIntakeStatus(status) ? status : "",
            batchId,
            limit: 200,
            plotIds,
          })
        ),
        intakeSummary(actor.agencyId),
        landlordPlotScope(actor),
      ])
    );

    return Response.json(
      {
        rows,
        summary,
        canPost: actor.role === "admin" && staffCan(actor, "direct_write"),
        // Landlords may paste lines for their own plots; the match scope keeps
        // other landlords' tenants out of the result.
        canPaste: true,
        scopedToOwnPlots: Array.isArray(plotScope),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/payments/intake] Error:", error);
    return Response.json({ error: "Failed to load the payment intake queue" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker", "landlord"],
      "paste payment lines"
    );
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }

    if (parsed.data.action === "parse") {
      if (!parsed.data.raw.trim()) {
        return Response.json({ error: "Paste at least one line.", code: "INVALID_INPUT" }, { status: 400 });
      }
      const plotScope = await withDatabaseReady(() => landlordPlotScope(actor));
      const batch = await withDatabaseReady(() =>
        createIntakeBatch({
          agencyId: actor.agencyId,
          raw: parsed.data.raw,
          submittedByRole:
            actor.role === "caretaker"
              ? "caretaker"
              : actor.role === "landlord"
                ? "landlord"
                : "admin",
          submittedByName: actor.actorName || actor.role,
          billingPeriod: parsed.data.billingPeriod || getCurrentPeriod(),
          plotIds: plotScope,
        })
      );

      return Response.json(
        {
          ok: true,
          batchId: batch.batchId,
          total: batch.total,
          summary: batch.summary,
          rows: batch.rows,
          message:
            `${batch.total} line(s) parsed — ${batch.summary.verified} verified, ` +
            `${batch.summary.duplicate} duplicate, ${batch.summary.unmatched} unmatched, ` +
            `${batch.summary.mismatch_suspected} flagged.`,
        },
        { status: 201 }
      );
    }

    // Posting moves money: office staff only, and only verified rows.
    if (!(actor.role === "admin" && staffCan(actor, "direct_write"))) {
      return forbiddenResponse(
        "Forbidden: only office staff can post a pasted line to the ledger."
      );
    }
    if (!parsed.data.rowIds.length) {
      return Response.json({ error: "Select at least one verified line.", code: "INVALID_INPUT" }, { status: 400 });
    }

    const result = await withDatabaseReady(() =>
      postIntakeRows({
        agencyId: actor.agencyId,
        rowIds: parsed.data.rowIds,
        actorName: actor.actorName || "Agency admin",
        billingPeriod: parsed.data.billingPeriod || getCurrentPeriod(),
      })
    );

    return Response.json({
      ok: true,
      posted: result.posted,
      skipped: result.skipped,
      paymentIds: result.paymentIds,
      message: result.posted
        ? `${result.posted} verified line(s) posted to the ledger.`
        : "Nothing was posted — check the skipped reasons.",
    });
  } catch (error) {
    console.error("[POST /api/payments/intake] Error:", error);
    return Response.json({ error: "Failed to process the pasted lines" }, { status: 500 });
  }
}
