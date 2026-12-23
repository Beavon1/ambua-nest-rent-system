import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  agreements,
  backupLogs,
  payments,
  plots,
  remittances,
  tenantMessages,
  tenants,
} from "@/db/schema";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import { asc, desc, eq, inArray } from "drizzle-orm";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import { forbiddenResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import type {
  AmbuaBackupV3,
  StampBorderStyle,
  StampMode,
  StampPosition,
} from "@/lib/types";

import { AGENCY_TERMS_KEYS, PLOT_TERMS_KEYS } from "@/lib/plot-terms-input";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const isDownload = request.nextUrl.searchParams.get("download") !== "0";
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(
      actor,
      ["admin"],
      "export agency JSON backups"
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot export full agency backups.");
    }
    const requestedAgencyId = actor.agencyId;

    const snapshot = await withDatabaseReady<AmbuaBackupV3>(async () => {
      const allAgencies = await db
        .select()
        .from(agencies)
        .orderBy(desc(agencies.isPrimary), asc(agencies.createdAt));

      const matchedAgency =
        (requestedAgencyId
          ? allAgencies.find((a) => a.id === requestedAgencyId)
          : undefined) ??
        allAgencies.find((a) => a.id === DEFAULT_AGENCY_ID) ??
        allAgencies[0];

      const activeAgencyId = matchedAgency?.id ?? DEFAULT_AGENCY_ID;

      const plotRows = await db
        .select()
        .from(plots)
        .where(eq(plots.agencyId, activeAgencyId))
        .orderBy(asc(plots.name));

      const plotIds = plotRows.map((p) => p.id);

      const [
        tenantRows,
        paymentRows,
        agreementRows,
        remittanceRows,
        messageRows,
      ] = await Promise.all([
        plotIds.length > 0
          ? db
              .select()
              .from(tenants)
              .where(inArray(tenants.plotId, plotIds))
              .orderBy(asc(tenants.unitNumber), asc(tenants.fullName))
          : Promise.resolve([]),
        plotIds.length > 0
          ? db
              .select()
              .from(payments)
              .where(inArray(payments.plotId, plotIds))
              .orderBy(desc(payments.paymentDate), desc(payments.createdAt))
          : Promise.resolve([]),
        plotIds.length > 0
          ? db
              .select()
              .from(agreements)
              .where(inArray(agreements.plotId, plotIds))
              .orderBy(desc(agreements.startDate), desc(agreements.createdAt))
          : Promise.resolve([]),
        plotIds.length > 0
          ? db
              .select()
              .from(remittances)
              .where(inArray(remittances.plotId, plotIds))
              .orderBy(
                desc(remittances.remittanceDate),
                desc(remittances.createdAt)
              )
          : Promise.resolve([]),
        plotIds.length > 0
          ? db
              .select()
              .from(tenantMessages)
              .where(inArray(tenantMessages.plotId, plotIds))
              .orderBy(desc(tenantMessages.createdAt))
          : Promise.resolve([]),
      ]);

      const agencyRow = matchedAgency ?? {
        id: DEFAULT_AGENCY_ID,
        name: "Ambua Nest Realty",
        displayName: "Ambua Nest Realty",
        defaultCommissionRate: 5,
        currency: "KES",
        phone: "+254 718 442 910",
        secondaryPhone: "",
        email: "management@ambuanestrealty.co.ke",
        address: "Eldoret, Kenya",
        paybillNumber: "522533",
        accountPrefix: "AMBUA",
        paybillNotes: "",
        receiptThankYouNote: "",
        logoUrl: "",
        logoScale: 100,
        stampMode: "generated",
        stampImageUrl: "",
        stampTitle: "AMBUA NEST REALTY",
        stampSubtitle: "ELDORET • OFFICIAL",
        stampFooter: "PAID & VERIFIED",
        stampColor: "#0F3D2E",
        stampBorderStyle: "double-circle",
        stampRotation: -8,
        stampOpacity: 0.88,
        stampPosition: "bottom-right",
        stampScale: 100,
      };

      const plotMap = new Map(plotRows.map((p) => [p.id, p]));
      const tenantMap = new Map(tenantRows.map((t) => [t.id, t]));

      const exportData: AmbuaBackupV3 = {
        format: "ambua-nest-v3",
        version: 3,
        exportedAt: new Date().toISOString(),
        agency: {
          id: agencyRow.id,
          name: agencyRow.name,
          displayName: agencyRow.displayName,
          defaultCommissionRate: agencyRow.defaultCommissionRate,
          terms: matchedAgency
            ? Object.fromEntries(AGENCY_TERMS_KEYS.map((key) => [key, matchedAgency[key]]))
            : undefined,
          currency: agencyRow.currency,
          phone: agencyRow.phone,
          secondaryPhone: agencyRow.secondaryPhone,
          email: agencyRow.email,
          address: agencyRow.address,
          paybillNumber: agencyRow.paybillNumber,
          accountPrefix: agencyRow.accountPrefix,
          paybillNotes: agencyRow.paybillNotes,
          receiptThankYouNote: agencyRow.receiptThankYouNote,
          logoUrl: agencyRow.logoUrl,
          logoScale: agencyRow.logoScale,
          stampMode: (agencyRow.stampMode === "image"
            ? "image"
            : "generated") as StampMode,
          stampImageUrl: agencyRow.stampImageUrl,
          stampTitle: agencyRow.stampTitle,
          stampSubtitle: agencyRow.stampSubtitle,
          stampFooter: agencyRow.stampFooter,
          stampColor: agencyRow.stampColor,
          stampBorderStyle: (agencyRow.stampBorderStyle ||
            "double-circle") as StampBorderStyle,
          stampRotation: agencyRow.stampRotation,
          stampOpacity: agencyRow.stampOpacity,
          stampPosition: (agencyRow.stampPosition ||
            "bottom-right") as StampPosition,
          stampScale: agencyRow.stampScale,
        },
        plots: plotRows.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          location: p.location,
          landlordName: p.landlordName,
          landlordPhone: p.landlordPhone,
          caretakerName: p.caretakerName,
          caretakerPhone: p.caretakerPhone,
          commissionRate: p.commissionRate,
          terms: Object.fromEntries(PLOT_TERMS_KEYS.map((key) => [key, p[key]])),
          totalUnits: p.totalUnits,
          notes: p.notes,
        })),
        tenants: tenantRows.map((t) => ({
          id: t.id,
          plotId: t.plotId,
          plotName: plotMap.get(t.plotId)?.name ?? "",
          unitNumber: t.unitNumber,
          fullName: t.fullName,
          phone: t.phone,
          idNumber: t.idNumber,
          monthlyRent: t.monthlyRent,
          depositAmount: t.depositAmount,
          arrearsBroughtForward: t.arrearsBroughtForward,
          status: t.status,
          moveInDate: t.moveInDate,
          notes: t.notes,
        })),
        payments: paymentRows.map((pay) => {
          const tenant = tenantMap.get(pay.tenantId);
          return {
            id: pay.id,
            plotId: pay.plotId,
            plotName: plotMap.get(pay.plotId)?.name ?? "",
            tenantId: pay.tenantId,
            tenantName: tenant?.fullName ?? "",
            unitNumber: tenant?.unitNumber ?? "",
            amount: pay.amount,
            mpesaCode: pay.mpesaCode,
            paymentMethod: pay.paymentMethod,
            paymentDate: pay.paymentDate,
            billingPeriod: pay.billingPeriod,
            notes: pay.notes,
            approvalStage: pay.approvalStage,
            voidedAt: pay.voidedAt,
            voidReason: pay.voidReason,
            voidedByName: pay.voidedByName,
            chargeType: pay.chargeType,
            rentAmount: pay.rentAmount,
            waterAmount: pay.waterAmount,
            powerAmount: pay.powerAmount,
            penaltyAmount: pay.penaltyAmount,
            depositAmount: pay.depositAmount,
            splitGroupId: pay.splitGroupId,
            splitParentId: pay.splitParentId,
          };
        }),
        agreements: agreementRows.map((agr) => {
          const tenant = tenantMap.get(agr.tenantId);
          return {
            id: agr.id,
            plotId: agr.plotId,
            plotName: plotMap.get(agr.plotId)?.name ?? "",
            tenantId: agr.tenantId,
            tenantName: tenant?.fullName ?? "",
            unitNumber: tenant?.unitNumber ?? "",
            startDate: agr.startDate,
            endDate: agr.endDate,
            monthlyRent: agr.monthlyRent,
            depositAmount: agr.depositAmount,
            status: agr.status,
            terms: agr.terms,
            signedAt: agr.signedAt,
          };
        }),
        remittances: remittanceRows.map((r) => ({
          id: r.id,
          plotId: r.plotId,
          plotName: plotMap.get(r.plotId)?.name ?? "",
          landlordName: r.landlordName,
          billingPeriod: r.billingPeriod,
          grossCollected: r.grossCollected,
          commissionRate: r.commissionRate,
          commissionAmount: r.commissionAmount,
          netRemitted: r.netRemitted,
          remittanceDate: r.remittanceDate,
          referenceCode: r.referenceCode,
          paymentMethod: r.paymentMethod,
          status: r.status,
          stampLabel: r.stampLabel,
          notes: r.notes,
        })),
        messages: messageRows.map((m) => {
          const tenant = tenantMap.get(m.tenantId);
          return {
            id: m.id,
            plotId: m.plotId,
            plotName: plotMap.get(m.plotId)?.name ?? "",
            tenantId: m.tenantId,
            tenantName: tenant?.fullName ?? "",
            unitNumber: tenant?.unitNumber ?? "",
            messageType: m.messageType,
            channel: m.channel,
            billingPeriod: m.billingPeriod,
            subject: m.subject,
            body: m.body,
            recipientPhone: m.recipientPhone,
          };
        }),
      };

      const totalRecords =
        exportData.plots.length +
        exportData.tenants.length +
        exportData.payments.length +
        exportData.agreements.length +
        (exportData.remittances?.length ?? 0);

      await db.insert(backupLogs).values({
        id: `log-exp-${crypto.randomUUID().slice(0, 10)}`,
        agencyId: activeAgencyId,
        action: "export",
        format: "ambua-nest-v3",
        summary: `Exported ${exportData.plots.length} plots, ${exportData.tenants.length} tenants, ${exportData.payments.length} payments, ${exportData.agreements.length} agreements, ${exportData.remittances?.length ?? 0} remittances.`,
        recordsProcessed: totalRecords,
      });

      return exportData;
    });

    const filename = `ambua-nest-v3-backup-${getTodayISO()}.json`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    };
    if (isDownload) {
      headers["Content-Disposition"] = `attachment; filename="${filename}"`;
    }

    return new Response(JSON.stringify(snapshot, null, 2), {
      status: 200,
      headers,
    });
  } catch (error) {
    console.error("[GET /api/backup/export] Error:", error);
    return Response.json(
      { error: "Failed to export backup" },
      { status: 500 }
    );
  }
}
