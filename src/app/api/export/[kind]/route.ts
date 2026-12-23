import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agreements,
  mpesaIngestionEvents,
  payments,
  plots,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  forbiddenResponse,
  getAccessiblePlotIds,
  notFoundResponse,
  requireActorScope,
  resolveActorContext,
} from "@/lib/rbac";
import { buildCsv, csvResponse } from "@/lib/csv";
import { formatKenyanPhone } from "@/lib/phone";
import { formatPeriodLabel } from "@/lib/format";
import { writeAuditLog } from "@/lib/audit";
import { chargeLabel, isVoidedPayment } from "@/lib/payment-allocation";

export const dynamic = "force-dynamic";

const KINDS = ["tenants", "payments", "mpesa-ingestion", "statement"] as const;
type ExportKind = (typeof KINDS)[number];

/**
 * GET /api/export/[kind] — CSV exports.
 *
 *   tenants          landlord+ | caretaker | admin  (scoped to accessible plots)
 *   payments         landlord+ | admin              (scoped; caretaker → 403)
 *   mpesa-ingestion  admin only
 *   statement        one tenant's ledger (admin, the landlord of that plot, or
 *                    the tenant themselves) via ?tenantId=
 *
 * Every export is scoped with `getAccessiblePlotIds`, so a portal download can
 * never contain another owner's rows.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ kind: string }> }
) {
  try {
    const { kind: rawKind } = await context.params;
    if (!KINDS.includes(rawKind as ExportKind)) {
      return notFoundResponse("Unknown export type");
    }
    const kind = rawKind as ExportKind;

    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    if (kind === "mpesa-ingestion" && actor.role !== "admin") {
      return forbiddenResponse("Forbidden: only admins can export M-Pesa ingestion data.");
    }
    if (kind === "payments" && actor.role === "caretaker") {
      return forbiddenResponse("Forbidden: caretakers cannot export the rent ledger.");
    }
    if (kind === "payments" && actor.role === "tenant") {
      return forbiddenResponse("Forbidden: use the tenant statement export.");
    }
    // A tenant session must never be able to download the whole tenancy roll —
    // its only export is its own statement.
    if (kind === "tenants" && actor.role === "tenant") {
      return forbiddenResponse("Forbidden: use the tenant statement export.");
    }

    const payload = await withDatabaseReady(async () => {
      const allowedPlotIds = await getAccessiblePlotIds(actor);
      if (allowedPlotIds.length === 0) return { empty: true as const, csv: "" };

      const plotRows = await db
        .select()
        .from(plots)
        .where(inArray(plots.id, allowedPlotIds));
      const plotNameById = new Map(plotRows.map((plot) => [plot.id, plot.name]));

      if (kind === "mpesa-ingestion") {
        const rows = await db
          .select()
          .from(mpesaIngestionEvents)
          .where(eq(mpesaIngestionEvents.agencyId, actor.agencyId))
          .orderBy(desc(mpesaIngestionEvents.createdAt))
          .limit(5000);
        return {
          empty: false as const,
          csv: buildCsv(rows, [
            { key: "createdAt", label: "Received", value: (r) => r.createdAt.toISOString() },
            { key: "source", label: "Source" },
            { key: "mpesaReceiptNumber", label: "Receipt No" },
            { key: "amount", label: "Amount (KES)", value: (r) => Number(r.amount) || 0 },
            { key: "senderPhone", label: "Sender Phone", value: (r) => formatKenyanPhone(r.senderPhone) },
            { key: "senderName", label: "Sender Name" },
            { key: "accountReference", label: "Account Ref" },
            { key: "billingPeriod", label: "Rent Period", value: (r) => formatPeriodLabel(r.billingPeriod) },
            { key: "status", label: "Status" },
            { key: "matchStrategy", label: "Match Strategy" },
            { key: "matchConfidence", label: "Confidence" },
            { key: "reviewReasons", label: "Review Reasons" },
            { key: "tenantId", label: "Tenant ID" },
            { key: "plotId", label: "Plot ID", value: (r) => plotNameById.get(r.plotId) ?? r.plotId },
            { key: "paymentId", label: "Payment ID" },
            { key: "reviewedBy", label: "Reviewed By" },
            { key: "reviewedAt", label: "Reviewed At" },
            { key: "reviewNote", label: "Note" },
          ]),
        };
      }

      if (kind === "tenants") {
        const rows = await db
          .select()
          .from(tenants)
          .where(
            and(
              eq(tenants.agencyId, actor.agencyId),
              inArray(tenants.plotId, allowedPlotIds)
            )
          )
          .orderBy(asc(tenants.plotId), asc(tenants.unitNumber));
        return {
          empty: false as const,
          csv: buildCsv(rows, [
            { key: "plotId", label: "Plot", value: (r) => plotNameById.get(r.plotId) ?? "" },
            { key: "unitNumber", label: "Unit" },
            { key: "fullName", label: "Tenant" },
            { key: "phone", label: "Phone", value: (r) => formatKenyanPhone(r.phone) },
            { key: "idNumber", label: "ID Number" },
            { key: "monthlyRent", label: "Monthly Rent (KES)", value: (r) => Number(r.monthlyRent) || 0 },
            { key: "depositAmount", label: "Deposit (KES)", value: (r) => Number(r.depositAmount) || 0 },
            { key: "arrearsBroughtForward", label: "Arrears B/F (KES)", value: (r) => Number(r.arrearsBroughtForward) || 0 },
            { key: "status", label: "Status" },
            { key: "lockoutActive", label: "Lockout" },
            { key: "moveInDate", label: "Move-in" },
            { key: "notes", label: "Notes" },
          ]),
        };
      }

      if (kind === "payments") {
        const rows = await db
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.agencyId, actor.agencyId),
              inArray(payments.plotId, allowedPlotIds)
            )
          )
          .orderBy(desc(payments.paymentDate))
          .limit(5000);
        return {
          empty: false as const,
          csv: buildCsv(rows, [
            { key: "paymentDate", label: "Payment Date" },
            { key: "billingPeriod", label: "Rent Period", value: (r) => formatPeriodLabel(r.billingPeriod) },
            { key: "plotId", label: "Plot", value: (r) => plotNameById.get(r.plotId) ?? "" },
            { key: "tenantId", label: "Tenant ID" },
            { key: "amount", label: "Amount (KES)", value: (r) => Number(r.amount) || 0 },
            { key: "chargeType", label: "Category", value: (r) => chargeLabel(r) },
            {
              key: "approvalStage",
              label: "Ledger Status",
              value: (r) => (isVoidedPayment(r) ? "VOIDED" : "Live"),
            },
            { key: "voidReason", label: "Void Reason" },
            { key: "paymentMethod", label: "Method" },
            { key: "mpesaCode", label: "M-Pesa Code" },
            { key: "notes", label: "Notes" },
            { key: "whatsappReceiptStatus", label: "Receipt Status" },
          ]),
        };
      }

      // statement — one tenant's full ledger
      const tenantId = (request.nextUrl.searchParams.get("tenantId") ?? "").trim();
      if (!tenantId) return { error: "tenantId is required for a statement", status: 400 as const };

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!tenant || tenant.agencyId !== actor.agencyId) {
        return { error: "Tenant not found", status: 404 as const };
      }
      // Tenants may only download their own statement.
      if (actor.role === "tenant" && actor.tenantId !== tenant.id) {
        return { error: "Forbidden: you cannot export another tenant's statement", status: 403 as const };
      }
      if (!allowedPlotIds.includes(tenant.plotId)) {
        return { error: "Tenant not found", status: 404 as const };
      }

      const [plot] = await db.select().from(plots).where(eq(plots.id, tenant.plotId)).limit(1);
      const paymentRows = await db
        .select()
        .from(payments)
        .where(eq(payments.tenantId, tenant.id))
        .orderBy(asc(payments.paymentDate));
      const agreementRows = await db
        .select()
        .from(agreements)
        .where(eq(agreements.tenantId, tenant.id))
        .limit(1);

      // A statement lists money that counts: voided entries are left out.
      const lines = paymentRows.filter((p) => !isVoidedPayment(p)).map((p) => ({
        date: p.paymentDate,
        period: formatPeriodLabel(p.billingPeriod),
        reference: p.mpesaCode || p.id,
        category: chargeLabel(p),
        method: p.paymentMethod,
        amount: Number(p.amount) || 0,
        notes: p.notes,
      }));

      const total = lines.reduce((sum, line) => sum + line.amount, 0);
      const csv = buildCsv(
        [
          ...lines,
          {
            date: "TOTAL",
            period: "",
            reference: "",
            category: "",
            method: "",
            amount: total,
            notes: `Tenant: ${tenant.fullName} · ${plot?.name ?? ""} Unit ${tenant.unitNumber} · Monthly rent KES ${Number(tenant.monthlyRent) || 0}`,
          },
        ],
        [
          { key: "date", label: "Date" },
          { key: "period", label: "Rent Period" },
          { key: "reference", label: "Reference" },
          { key: "category", label: "Category" },
          { key: "method", label: "Method" },
          { key: "amount", label: "Amount (KES)" },
          { key: "notes", label: "Notes" },
        ]
      );

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "csv_exported",
        entityType: "tenant",
        entityId: tenant.id,
        summary: `Exported rent statement for ${tenant.fullName} (${plot?.name ?? ""} Unit ${tenant.unitNumber}) — ${paymentRows.length} payments${agreementRows.length ? ", 1 agreement on file" : ""}.`,
        metadata: { kind, total },
      });

      return { empty: false as const, csv };
    });

    if ("error" in payload) {
      return Response.json({ error: payload.error }, { status: payload.status });
    }
    if (payload.empty) {
      return csvResponse(kind, buildCsv([], [{ key: "info", label: "No records in scope" }]));
    }

    if (kind !== "statement") {
      await withDatabaseReady(() =>
        writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "csv_exported",
          entityType: "export",
          entityId: kind,
          summary: `Exported ${kind} CSV (${actor.role} scope).`,
          metadata: { kind, role: actor.role },
        })
      ).catch(() => undefined);
    }

    return csvResponse(kind === "statement" ? "rent-statement" : kind, payload.csv ?? "");
  } catch (error) {
    console.error("[GET /api/export/[kind]] Error:", error);
    return Response.json({ error: "Failed to build export" }, { status: 500 });
  }
}
