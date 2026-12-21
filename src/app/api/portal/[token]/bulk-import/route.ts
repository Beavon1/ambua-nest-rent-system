import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolvePortalLink } from "@/lib/portal-link-server";
import {
  importLandlordBulk,
  parseLandlordBulk,
  resolveLandlordPlotScope,
} from "@/lib/landlord-bulk-import";

export const dynamic = "force-dynamic";

const importRowSchema = z.object({
  code: z.string().trim().max(40).optional().default(""),
  amount: z.number().min(0).max(2_000_000),
  paymentDate: z.string().trim().max(20).optional().default(""),
  senderName: z.string().trim().max(120).optional().default(""),
  rail: z.string().trim().max(30).optional().default("mpesa_send_money"),
  plotId: z.string().trim().min(1).max(80),
  tenantId: z.string().trim().min(1).max(80),
  rawLine: z.string().max(600).optional().default(""),
});

const bodySchema = z.object({
  action: z.enum(["parse", "import"]).default("parse"),
  raw: z.string().max(40000).optional().default(""),
  rows: z.array(importRowSchema).max(200).optional().default([]),
  billingPeriod: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/, "Billing period must be YYYY-MM")
    .optional(),
});

/**
 * POST /api/portal/[token]/bulk-import — landlord bulk SMS import.
 *
 * `parse`  → splits the pasted text into messages, deduplicates against every
 *            transaction code in the database and classifies each row
 *            (matched / needs unit / shop / already imported) for preview.
 * `import` → writes ONLY the checked rows into the rent ledger as
 *            landlord-verified payments; totals refresh with the next payload.
 *
 * Token-authenticated: the link's role and plot scope are the security
 * boundary — every row is re-validated server-side against that scope.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  return withDatabaseReady(async () => {
    const { token } = await params;
    const resolved = await resolvePortalLink(token);
    if (!resolved.ok) {
      return Response.json(
        { error: resolved.error, code: resolved.code },
        { status: resolved.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { link, role, plotIds, permissions } = resolved.value;
    if (role !== "landlord") {
      return Response.json(
        { error: "Only landlord links can bulk-import payments.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!permissions.financials) {
      return Response.json(
        { error: "This link does not have financial permissions.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the pasted messages.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // The link's plots UNION every agency plot owned by the same landlord
    // name — "all plots owned by that landlord", even recently added ones.
    const scope = await resolveLandlordPlotScope({
      agencyId: link.agencyId,
      linkPlotIds: plotIds,
      landlordName: link.recipientName,
    });
    if (!scope.length) {
      return Response.json(
        { error: "This link is not attached to any property yet.", code: "NO_PLOTS" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (parsed.data.action === "parse") {
      const result = await parseLandlordBulk({
        agencyId: link.agencyId,
        plotIds: scope,
        raw: parsed.data.raw,
      });
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }

    const result = await importLandlordBulk({
      agencyId: link.agencyId,
      plotIds: scope,
      actorName: (link.recipientName || "Landlord").slice(0, 120),
      rows: parsed.data.rows,
      billingPeriod: parsed.data.billingPeriod,
    });

    return Response.json(
      {
        imported: result.imported,
        importedAmount: result.importedAmount,
        skipped: result.skipped,
        message: result.imported
          ? `Imported ${result.imported} rent payment${result.imported === 1 ? "" : "s"} (${result.skipped.length ? `${result.skipped.length} skipped` : "all selected rows recorded"}).`
          : "No rows were imported — check the preview and try again.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
