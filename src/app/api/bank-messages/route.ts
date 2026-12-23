import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  bankMessages,
  payments,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import { desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { parseBankMessage } from "@/lib/bank-parser";
import { formatKES, getCurrentPeriod, getTodayISO } from "@/lib/format";
import {
  isPlotAccessibleByActor,
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";
import { isVoidedPayment, paymentGroupId, roundMoney } from "@/lib/payment-allocation";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const createBankMessageSchema = z.object({
  agencyId: z.string().trim().optional(),
  plotId: z.string().trim().optional().default(""),
  landlordName: z
    .string()
    .trim()
    .max(160)
    .optional()
    .default("Benedict Nyatangi"),
  billingPeriod: z.string().trim().optional().default(""),
  rawMessage: z
    .string()
    .trim()
    .min(8, "Please paste a valid bank alert or SMS message")
    .max(4000),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const rows = await withDatabaseReady(async () => {
      if (actor.role === "caretaker" || actor.role === "tenant") return [];
      const list = await db
        .select()
        .from(bankMessages)
        .where(eq(bankMessages.agencyId, actor.agencyId))
        .orderBy(desc(bankMessages.createdAt));
      if (actor.role === "landlord" && actor.landlordName) {
        const target = actor.landlordName.toLowerCase();
        return list.filter((b) => b.landlordName.trim().toLowerCase() === target);
      }
      return list;
    });
    return Response.json({ bankMessages: rows });
  } catch (error) {
    console.error("[GET /api/bank-messages] Error:", error);
    return Response.json(
      { error: "Failed to load bank messages" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin", "landlord"],
      "submit landlord bank alert messages for verification"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsedInput = createBankMessageSchema.safeParse(body);
    if (!parsedInput.success) {
      return Response.json(
        {
          error:
            parsedInput.error.issues[0]?.message ?? "Invalid bank SMS payload",
        },
        { status: 400 }
      );
    }

    const cleanRawMessage = sanitizeMultilineText(parsedInput.data.rawMessage, 4000);
    const effectiveLandlordName =
      actor.role === "landlord"
        ? actor.landlordName || ""
        : sanitizePlainLine(parsedInput.data.landlordName, 160);
    if (actor.role === "landlord" && !effectiveLandlordName) {
      return Response.json(
        { error: "Landlord scope is missing from this session." },
        { status: 403 }
      );
    }
    const extracted = parseBankMessage(cleanRawMessage);

    const result = await withDatabaseReady(async () => {
      const agencyId = actor.agencyId || DEFAULT_AGENCY_ID;
      void agencies;

      // Deduplicate identical pasted bank alert within this agency
      const existingAll = await db
        .select()
        .from(bankMessages)
        .where(eq(bankMessages.agencyId, agencyId));
      if (existingAll.some((b) => b.messageHash === extracted.messageHash)) {
        return {
          error:
            "Duplicate bank alert blocked: this exact bank SMS was already verified and logged.",
          status: 409 as const,
        };
      }

      const agencyPlots = (
        await db.select().from(plots).where(eq(plots.agencyId, agencyId))
      ).filter((p) => isPlotAccessibleByActor(actor, p));
      const plotMap = new Map(agencyPlots.map((p) => [p.id, p]));
      const plotIds = agencyPlots.map((p) => p.id);
      if (parsedInput.data.plotId && !plotMap.has(parsedInput.data.plotId)) {
        return {
          error: "Forbidden: Selected plot is outside your accessible scope.",
          status: 403 as const,
        };
      }

      const [paymentRows, allTenants] = await Promise.all([
        plotIds.length > 0
          ? db
              .select()
              .from(payments)
              .where(inArray(payments.plotId, plotIds))
              .orderBy(desc(payments.paymentDate))
          : Promise.resolve([]),
        plotIds.length > 0
          ? db.select().from(tenants).where(inArray(tenants.plotId, plotIds))
          : Promise.resolve([]),
      ]);

      // The bank sees one transaction: voided rows are gone, and the lines of a
      // split are compared as their combined total.
      const transactions = new Map<string, (typeof paymentRows)[number]>();
      for (const row of paymentRows) {
        if (isVoidedPayment(row)) continue;
        const groupId = paymentGroupId(row);
        const seen = transactions.get(groupId);
        const amount = roundMoney((seen?.amount ?? 0) + (Number(row.amount) || 0));
        transactions.set(groupId, {
          ...(row.id === groupId || !seen ? row : seen),
          amount,
        });
      }
      const allPayments = [...transactions.values()];

      const tenantMap = new Map(allTenants.map((t) => [t.id, t]));
      const rawUpper = parsedInput.data.rawMessage.toUpperCase();

      // Cross-check strategy:
      // 1. Exact M-Pesa code / reference found in payments or mentioned anywhere in bank alert text
      let matchedPayment = allPayments.find(
        (p) =>
          p.mpesaCode &&
          ((extracted.extractedRef &&
            p.mpesaCode.toUpperCase() ===
              extracted.extractedRef.toUpperCase()) ||
            rawUpper.includes(p.mpesaCode.toUpperCase()))
      );

      let matchStatus: "verified_match" | "partial_match" | "unmatched" =
        "unmatched";
      let matchedSummary = "No direct payment match found yet — flagged for Agent & Caretaker review.";

      if (matchedPayment) {
        const t = tenantMap.get(matchedPayment.tenantId);
        const p = plotMap.get(matchedPayment.plotId);
        const amountAligned =
          extracted.extractedAmount <= 0 ||
          Math.abs(extracted.extractedAmount - matchedPayment.amount) < 1;

        matchStatus = amountAligned ? "verified_match" : "partial_match";
        matchedSummary = amountAligned
          ? `VERIFIED TRUE MATCH: Ref ${matchedPayment.mpesaCode} · ${formatKES(matchedPayment.amount)} — ${t?.fullName ?? "Tenant"} (${p?.name ?? ""} Unit ${t?.unitNumber ?? ""})`
          : `PARTIAL MATCH: Ref ${matchedPayment.mpesaCode} matched ${t?.fullName ?? "Tenant"} (${formatKES(matchedPayment.amount)} recorded vs ${formatKES(extracted.extractedAmount)} in bank alert).`;
      } else if (extracted.extractedAmount > 0) {
        // 2. Match by exact amount + optional sender name or plot filter
        const candidates = allPayments.filter(
          (p) =>
            Math.abs(p.amount - extracted.extractedAmount) < 1 &&
            (!parsedInput.data.plotId || p.plotId === parsedInput.data.plotId)
        );
        const senderLower = extracted.extractedSender.toLowerCase();
        const nameMatch = senderLower
          ? candidates.find((p) => {
              const t = tenantMap.get(p.tenantId);
              return (
                t &&
                (t.fullName.toLowerCase().includes(senderLower) ||
                  senderLower.includes(t.fullName.split(" ")[0].toLowerCase()))
              );
            })
          : undefined;

        matchedPayment = nameMatch ?? candidates[0];
        if (matchedPayment) {
          const t = tenantMap.get(matchedPayment.tenantId);
          const p = plotMap.get(matchedPayment.plotId);
          matchStatus = nameMatch ? "verified_match" : "partial_match";
          matchedSummary =
            matchStatus === "verified_match"
              ? `VERIFIED TRUE MATCH: ${formatKES(matchedPayment.amount)} from ${t?.fullName ?? "Tenant"} (${p?.name ?? ""} Unit ${t?.unitNumber ?? ""}, Ref ${matchedPayment.mpesaCode || "N/A"})`
              : `AMOUNT MATCH (${formatKES(matchedPayment.amount)}): Likely ${t?.fullName ?? "Tenant"} (${p?.name ?? ""} Unit ${t?.unitNumber ?? ""}, Date ${matchedPayment.paymentDate})`;
        }
      }

      const now = new Date();
      const today = getTodayISO();

      // Mark matched payment as bank-verified if verified_match
      if (matchedPayment && matchStatus === "verified_match") {
        await db
          .update(payments)
          .set({
            bankVerified: true,
            bankVerifiedAt: today,
            updatedAt: now,
          })
          .where(
            or(
              eq(payments.id, matchedPayment.id),
              eq(payments.splitGroupId, paymentGroupId(matchedPayment))
            )
          );
      }

      const billingPeriod =
        parsedInput.data.billingPeriod ||
        matchedPayment?.billingPeriod ||
        extracted.extractedDate.slice(0, 7) ||
        getCurrentPeriod();

      const id = `bnk-${crypto.randomUUID().slice(0, 12)}`;
      const [created] = await db
        .insert(bankMessages)
        .values({
          id,
          agencyId,
          plotId: parsedInput.data.plotId || matchedPayment?.plotId || "",
          landlordName: effectiveLandlordName,
          billingPeriod,
          bankName: extracted.bankName,
          rawMessage: cleanRawMessage,
          messageHash: extracted.messageHash,
          extractedAmount: extracted.extractedAmount,
          extractedRef: extracted.extractedRef,
          extractedDate: extracted.extractedDate,
          extractedSender: extracted.extractedSender,
          matchStatus,
          matchedPaymentId: matchedPayment?.id ?? "",
          matchedTenantId: matchedPayment?.tenantId ?? "",
          matchedSummary,
          caretakerNotified: true,
          agentNotified: true,
          createdAt: now,
        })
        .returning();

      // DUAL NOTIFICATION: Send & log notifications to BOTH Caretaker AND Agent!
      const notifTitle =
        matchStatus === "verified_match"
          ? `Bank Alert Verified (${extracted.bankName} · ${formatKES(extracted.extractedAmount)})`
          : matchStatus === "partial_match"
          ? `Bank Alert Partial Match (${extracted.bankName})`
          : `Unmatched Landlord Bank Alert (${extracted.bankName})`;

      const notifBody = `Landlord ${effectiveLandlordName} posted a ${extracted.bankName} alert (${formatKES(extracted.extractedAmount)}${extracted.extractedRef ? `, Ref ${extracted.extractedRef}` : ""}). ${matchedSummary}`;

      await db.insert(systemNotifications).values([
        {
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId,
          recipientRole: "agent",
          category: "bank_verification",
          title: notifTitle,
          message: notifBody,
          relatedId: created.id,
        },
        {
          id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
          agencyId,
          recipientRole: "caretaker",
          category: "bank_verification",
          title: notifTitle,
          message: notifBody,
          relatedId: created.id,
        },
      ]);

      return { bankMessage: created, status: 201 as const };
    });

    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json(result, { status: 201 });
  } catch (error) {
    console.error("[POST /api/bank-messages] Error:", error);
    return Response.json(
      { error: "Failed to verify bank message" },
      { status: 500 }
    );
  }
}
