import { NextRequest } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { plots, tenants, utilityUnitBills } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  buildTenantUtilityDispatch,
  chargeSummary,
  attachUtilityPaymentProof,
  loadUtilityTokenLogs,
  logUtilityToken,
  isPowerBillingMode,
  isWaterBillingMode,
  loadPlotUtilityPeriods,
  loadPlotUnitBills,
  loadUtilityDispatches,
  normalizePowerBillingMode,
  normalizeWaterBillingMode,
  receiptBreakdown,
  recordUtilityDispatch,
  responsibilityLabel,
  saveSharedUtilityBill,
  saveUnitUtilityReading,
  setPlotUtilityModes,
  setPowerBill,
  setWaterBillDirect,
  setPrepaidTokenReference,
  setUnitUtilityModes,
  setUtilityResponsibility,
  tenantBillSnapshot,
  isUtilityResponsibility,
  UTILITY_BILLING_MODE_LABELS,
  type TenantBillSnapshot,
  type UtilityKind,
} from "@/lib/utility-billing";
import { parseKplcBillSms, looksLikeKplcSms } from "@/lib/kplc-sms";
import { isWaterEntryMode, normalizeWaterEntryMode } from "@/lib/water-billing";
import { PROOF_STATUS_LABELS, type ProofStatus } from "@/lib/utility-payment-proof";
import { getCurrentPeriod, formatPeriodLabel } from "@/lib/format";
import { sendWindowedWhatsApp } from "@/lib/whatsapp-delivery";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * Power & water utility billing, per tenant and per plot.
 *
 * Utility money is deliberately kept *outside* the commission base: rent is the
 * only commissionable line, water and power are pass-through. This route is the
 * only place a power bill, a meter/token note, a metering mode, a shared-bill
 * split, an M-Pesa payment proof or a bill dispatch can be written, so
 * receipts, prompts and payout batches all read one source.
 *
 * Reads: any signed-in staff member of the agency (caretakers read meters),
 * scoped to plots the actor may access (`assertPlotScope`).
 * Writes: caretakers and office staff may set bills and readings (they read
 * the meters); changing *who is responsible* or the metering *mode* is an
 * office/owner act (`approve_records`), because both change what tenants are
 * billed. Prepaid-token units are reference-only everywhere.
 */
const bodySchema = z.object({
  action: z
    .enum([
      "set_power",
      "set_water_direct",
      "set_responsibility",
      "set_modes",
      "set_unit_modes",
      "save_shared_bill",
      "save_shared_token",
      "save_unit_reading",
      "set_prepaid_reference",
      "log_token",
      "parse_kplc_sms",
      "attach_payment_proof",
      "dispatch_bill",
      "dispatch_all",
    ])
    .default("set_power"),
  tenantId: z.string().trim().max(80).optional().default(""),
  plotId: z.string().trim().max(80).optional().default(""),
  amount: z.number().finite().nonnegative().optional(),
  billingMonth: z.string().trim().max(10).optional().default(""),
  billingPeriod: z.string().trim().max(10).optional().default(""),
  meterNo: z.string().trim().max(60).optional(),
  token: z.string().trim().max(120).optional(),
  accountNo: z.string().trim().max(60).optional(),
  kind: z.enum(["water", "power"]).optional(),
  responsibility: z.enum(["tenant", "landlord", "agency"]).optional(),
  // ---- metering modes ----------------------------------------------------
  waterMode: z.string().trim().max(40).optional(),
  powerMode: z.string().trim().max(40).optional(),
  // ---- water ENTRY mode (0015): direct | metered -------------------------
  waterBillingMode: z.string().trim().max(40).optional(),
  waterBillingModeOverride: z.string().trim().max(40).optional(),
  /** Direct set: remember the entry mode chosen for this bill on the unit. */
  entryMode: z.enum(["direct", "metered"]).optional(),
  saveAsUnitDefault: z.boolean().optional(),
  /** Direct set: Water Arrears B/F as billed (gross KES). */
  arrearsBf: z.number().finite().nonnegative().optional(),
  // ---- shared master bill ------------------------------------------------
  masterTotal: z.number().finite().nonnegative().optional(),
  masterPrevReading: z.number().finite().optional(),
  masterCurrReading: z.number().finite().optional(),
  splitMethod: z.enum(["equal", "custom"]).optional(),
  /** JSON map of tenantId → weight for the custom split. */
  weightsJson: z.string().max(6000).optional(),
  // ---- per-unit reading --------------------------------------------------
  prevReading: z.number().finite().optional(),
  currReading: z.number().finite().optional(),
  ratePerUnit: z.number().finite().nonnegative().optional(),
  // ---- shared: due date + raw KPLC/water SMS -----------------------------
  dueDate: z.string().trim().max(20).optional(),
  rawSms: z.string().trim().max(4000).optional(),
  // ---- shared prepaid token meter ----------------------------------------
  /** Which master meter a shared POWER capture belongs to. */
  powerSharedMode: z.enum(["shared_token_split", "shared_postpaid_split"]).optional(),
  tokenRef: z.string().trim().max(400).optional(),
  tokenUnits: z.number().finite().nonnegative().optional(),
  // ---- KPLC prepaid token log -------------------------------------------
  tokenNo: z.string().trim().max(60).optional(),
  unitsKwh: z.number().finite().nonnegative().optional(),
  purchasedAt: z.string().trim().max(20).optional(),
  notes: z.string().trim().max(400).optional(),
  // ---- payment proof -----------------------------------------------------
  expectedAmount: z.number().finite().nonnegative().optional(),
  // ---- dispatch ----------------------------------------------------------
  /** true = send via WhatsApp; false/absent = build + return for copy. */
  send: z.boolean().optional(),
});

function snapshotPayload(snapshot: TenantBillSnapshot) {
  return {
    ...snapshot,
    water: {
      ...snapshot.water,
      responsibilityLabel: responsibilityLabel(snapshot.water.responsibility),
    },
    power: {
      ...snapshot.power,
      responsibilityLabel: responsibilityLabel(snapshot.power.responsibility),
    },
  };
}

function proofStatusLabel(status: string): string {
  return (PROOF_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

function parseWeights(raw: string | undefined): Record<string, number> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const weights: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric >= 0) weights[key] = numeric;
    }
    return weights;
  } catch {
    return undefined;
  }
}

/**
 * Builds the itemized tenant bill message for every unit a capture just
 * touched, so saving/splitting a bill hands the office the exact WhatsApp text
 * immediately (the same builder the dispatch launcher uses — one code path,
 * so the preview can never drift from what gets sent).
 */
async function dispatchPreviews(
  agencyId: string,
  tenantIds: string[],
  billingPeriod: string
): Promise<
  Array<{
    tenantId: string;
    message: string;
    templateParameters: string[];
    totalDue: number;
  }>
> {
  const previews: Array<{
    tenantId: string;
    message: string;
    templateParameters: string[];
    totalDue: number;
  }> = [];
  for (const tenantId of tenantIds.slice(0, 120)) {
    const built = await buildTenantUtilityDispatch({
      agencyId,
      tenantId,
      billingPeriod,
    }).catch(() => null);
    if (!built?.ok || !built.dispatch) continue;
    previews.push({
      tenantId,
      message: built.dispatch.message,
      templateParameters: built.dispatch.templateParameters,
      totalDue: built.dispatch.totalDue,
    });
  }
  return previews;
}

/** The Utility template used outside the 24-hour window (env-overridable). */
function utilityTemplateName(): string {
  return (
    process.env.WHATSAPP_TEMPLATE_UTILITY_BILL?.trim() || "water_bill_reminder"
  );
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker", "landlord"],
      "view utility bills"
    );
    if (roleErr) return roleErr;

    const tenantId = request.nextUrl.searchParams.get("tenantId") ?? "";
    const plotId = request.nextUrl.searchParams.get("plotId") ?? "";
    const billingPeriod =
      request.nextUrl.searchParams.get("billingPeriod") || getCurrentPeriod();

    return await withDatabaseReady(async () => {
      if (tenantId) {
        const snapshot = await tenantBillSnapshot({
          agencyId: actor.agencyId,
          tenantId,
          billingPeriod,
        });
        if (!snapshot) {
          return Response.json(
            { error: "Tenant not found in this agency.", code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        // Role isolation: a caretaker/landlord only sees their own plots.
        const [plot] = await db
          .select()
          .from(plots)
          .where(and(eq(plots.id, snapshot.plotId), eq(plots.agencyId, actor.agencyId)))
          .limit(1);
        if (!plot) {
          return Response.json(
            { error: "Plot not found in this agency.", code: "NOT_FOUND" },
            { status: 404 }
          );
        }
        const scopeErr = assertPlotScope(actor, plot, "view utility bills");
        if (scopeErr) return scopeErr;

        const [unitBills, dispatches] = await Promise.all([
          db
            .select()
            .from(utilityUnitBills)
            .where(
              and(
                eq(utilityUnitBills.agencyId, actor.agencyId),
                eq(utilityUnitBills.tenantId, tenantId),
                eq(utilityUnitBills.billingPeriod, billingPeriod)
              )
            ),
          loadUtilityDispatches({
            agencyId: actor.agencyId,
            tenantIds: [tenantId],
            billingPeriod,
          }),
        ]);

        return Response.json(
          {
            snapshot: snapshotPayload(snapshot),
            unitBills,
            dispatch: dispatches[0] ?? null,
            canSetBills: actor.role !== "landlord",
            canSetModes:
              actor.role === "admin" && staffCan(actor, "approve_records"),
            canSetResponsibility:
              actor.role === "admin" && staffCan(actor, "approve_records"),
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      if (!plotId) {
        return Response.json(
          {
            error: "Pass ?tenantId=… for one bill, or ?plotId=… for a plot.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }

      // Plot first: the scope check must run before any unit data leaves.
      const [plot] = await db
        .select()
        .from(plots)
        .where(and(eq(plots.id, plotId), eq(plots.agencyId, actor.agencyId)))
        .limit(1);
      if (!plot) {
        return Response.json(
          { error: "Plot not found in this agency.", code: "NOT_FOUND" },
          { status: 404 }
        );
      }
      const scopeErr = assertPlotScope(actor, plot, "view utility bills");
      if (scopeErr) return scopeErr;

      // Plot view: every unit with its power/water picture, for the bill editor.
      const rows = await db
        .select({
          id: tenants.id,
          fullName: tenants.fullName,
          unitNumber: tenants.unitNumber,
          phone: tenants.phone,
          currentPowerBill: tenants.currentPowerBill,
          powerArrears: tenants.powerArrears,
          powerBillingMonth: tenants.powerBillingMonth,
          powerMeterNo: tenants.powerMeterNo,
          powerToken: tenants.powerToken,
          powerAccountNo: tenants.powerAccountNo,
          currentWaterBill: tenants.currentWaterBill,
          waterArrears: tenants.waterArrears,
          waterBillingMonth: tenants.waterBillingMonth,
          waterAccountNo: tenants.waterAccountNo,
          waterMeterNo: tenants.waterMeterNo,
          waterModeOverride: tenants.waterModeOverride,
          waterBillingModeOverride: tenants.waterBillingModeOverride,
          waterCurrentMode: tenants.waterCurrentMode,
          powerModeOverride: tenants.powerModeOverride,
        })
        .from(tenants)
        .where(
          and(
            eq(tenants.agencyId, actor.agencyId),
            eq(tenants.plotId, plotId),
            eq(tenants.status, "active")
          )
        )
        .orderBy(asc(tenants.unitNumber));

      const [periods, unitBills, dispatches, tokenLogs] = await Promise.all([
        loadPlotUtilityPeriods({ agencyId: actor.agencyId, plotId, billingPeriod }),
        loadPlotUnitBills({ agencyId: actor.agencyId, plotId, billingPeriod }),
        loadUtilityDispatches({
          agencyId: actor.agencyId,
          tenantIds: rows.map((row) => row.id),
          billingPeriod,
        }),
        loadUtilityTokenLogs({ agencyId: actor.agencyId, plotId, billingPeriod }),
      ]);

      const bills = await Promise.all(
        rows.map((row) =>
          tenantBillSnapshot({
            agencyId: actor.agencyId,
            tenantId: row.id,
            billingPeriod,
          })
        )
      );
      const unitBillByKey = new Map(
        unitBills.map((row) => [`${row.tenantId}:${row.kind}`, row])
      );
      const dispatchByTenant = new Map(dispatches.map((row) => [row.tenantId, row]));

      const units = bills
        .filter((bill): bill is TenantBillSnapshot => Boolean(bill))
        .map((snapshot) => {
          const row = rows.find((r) => r.id === snapshot.tenantId);
          const waterBill = unitBillByKey.get(`${snapshot.tenantId}:water`) ?? null;
          const powerBill = unitBillByKey.get(`${snapshot.tenantId}:power`) ?? null;
          const dispatch = dispatchByTenant.get(snapshot.tenantId) ?? null;
          return {
            ...snapshotPayload(snapshot),
            phone: row?.phone ?? "",
            water: {
              ...snapshotPayload(snapshot).water,
              meterOverride: row?.waterMeterNo ?? "",
              accountOverride: row?.waterAccountNo ?? "",
              modeOverride: row?.waterModeOverride ?? "",
              billingModeOverride: row?.waterBillingModeOverride ?? "",
              currentMode: row?.waterCurrentMode || snapshotPayload(snapshot).water.currentMode || "",
              unitBill: waterBill,
            },
            power: {
              ...snapshotPayload(snapshot).power,
              accountNo: row?.powerAccountNo ?? "",
              modeOverride: row?.powerModeOverride ?? "",
              unitBill: powerBill,
            },
            dispatch: dispatch
              ? {
                  status: dispatch.status,
                  dispatchCount: dispatch.dispatchCount,
                  dispatchedAt: dispatch.dispatchedAt,
                }
              : { status: "unsent", dispatchCount: 0, dispatchedAt: "" },
          };
        });

      return Response.json(
        {
          plot: {
            id: plot.id,
            name: plot.name,
            waterResponsibility: plot.waterResponsibility || "",
            powerResponsibility: plot.powerResponsibility || "",
            waterMode: normalizeWaterBillingMode(plot.waterMode),
            waterBillingMode: normalizeWaterEntryMode(plot.waterBillingMode),
            powerMode: normalizePowerBillingMode(plot.powerMode),
            waterPaybillBusinessNo: plot.waterPaybillBusinessNo || "",
            waterPaybillAccountNo: plot.waterPaybillAccountNo || "",
          },
          periods: { water: periods.water, power: periods.power },
          units,
          /** KPLC prepaid token purchases logged for this plot + period. */
          tokenLogs,
          billingPeriod,
          billingPeriodLabel: formatPeriodLabel(billingPeriod),
          modeLabels: UTILITY_BILLING_MODE_LABELS,
          canSetBills: actor.role !== "landlord",
          canSetModes:
            actor.role === "admin" && staffCan(actor, "approve_records"),
          canSetResponsibility:
            actor.role === "admin" && staffCan(actor, "approve_records"),
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    });
  } catch (error) {
    console.error("[GET /api/utilities] Error:", error);
    return Response.json({ error: "Failed to load utility bills" }, { status: 500 });
  }
}

/** Loads a tenant (agency-scoped) and enforces the actor's plot scope. */
async function scopedTenant(
  actor: Awaited<ReturnType<typeof resolveActorContext>>,
  tenantId: string
): Promise<
  | { response: Response }
  | { tenant: typeof tenants.$inferSelect; plot: typeof plots.$inferSelect }
> {
  const [row] = await db
    .select({ tenant: tenants, plot: plots })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, actor.agencyId)))
    .limit(1);
  if (!row) {
    return {
      response: Response.json(
        { error: "Tenant not found in this agency.", code: "NOT_FOUND" },
        { status: 404 }
      ),
    };
  }
  const scopeErr = assertPlotScope(actor, row.plot, "edit utility bills");
  if (scopeErr) return { response: scopeErr };
  return row;
}

/** Loads a plot (agency-scoped) and enforces the actor's plot scope. */
async function scopedPlot(
  actor: Awaited<ReturnType<typeof resolveActorContext>>,
  plotId: string,
  actionLabel: string
): Promise<{ response: Response } | { plot: typeof plots.$inferSelect }> {
  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, plotId), eq(plots.agencyId, actor.agencyId)))
    .limit(1);
  if (!plot) {
    return {
      response: Response.json(
        { error: "Plot not found in this agency.", code: "NOT_FOUND" },
        { status: 404 }
      ),
    };
  }
  const scopeErr = assertPlotScope(actor, plot, actionLabel);
  if (scopeErr) return { response: scopeErr };
  return { plot };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(
      actor,
      ["admin", "caretaker"],
      "edit utility bills"
    );
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    // Field agents collect and hand over money; they do not set bills.
    if (actor.staffRole === "field_agent") {
      return forbiddenResponse(
        "Field agents cannot edit utility bills. Ask the caretaker or the office."
      );
    }

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid request",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }
    const input = parsed.data;

    // Stateless parse helper: the KPLC SMS never leaves the browser unlogged —
    // it is parsed here so the UI can auto-fill, nothing is written.
    if (input.action === "parse_kplc_sms") {
      const raw = (input.rawSms ?? "").trim();
      if (!raw) {
        return Response.json(
          { error: "Paste a KPLC monthly bill SMS first.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      const parsedKplc = parseKplcBillSms(raw);
      const anyFound = Object.values(parsedKplc.found).some(Boolean);
      return Response.json({
        ok: true,
        looksLikeKplc: looksLikeKplcSms(raw),
        parsed: parsedKplc,
        warning: anyFound
          ? null
          : "No KPLC fields were recognised — fill the form manually.",
      });
    }

    if (input.action === "set_responsibility") {
      // Changing who pays a utility changes what every tenant is billed, so it
      // stays with the office/owner.
      if (actor.role !== "admin" || !staffCan(actor, "approve_records")) {
        return forbiddenResponse(
          "Only the agency owner or office can change who a utility is billed to."
        );
      }
      if (!input.plotId || !input.kind || !input.responsibility) {
        return Response.json(
          {
            error: "plotId, kind (water|power) and responsibility are required.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }
      if (!isUtilityResponsibility(input.responsibility)) {
        return Response.json(
          { error: "Unknown responsibility.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      const plotCheck = await scopedPlot(actor, input.plotId, "change utility responsibility");
      if ("response" in plotCheck) return plotCheck.response;

      const result = await withDatabaseReady(() =>
        setUtilityResponsibility({
          agencyId: actor.agencyId,
          plotId: input.plotId,
          kind: input.kind!,
          responsibility: input.responsibility!,
          actorName: actor.actorName,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to update responsibility", code: "NOT_FOUND" },
          { status: 404 }
        );
      }
      return Response.json({ ok: true, action: "set_responsibility" });
    }

    if (input.action === "set_modes") {
      // The metering mode decides HOW every unit is billed — owner/office only.
      if (actor.role !== "admin" || !staffCan(actor, "approve_records")) {
        return forbiddenResponse(
          "Only the agency owner or office can change utility metering modes."
        );
      }
      if (!input.plotId) {
        return Response.json(
          { error: "plotId is required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (
        (input.waterMode !== undefined && !isWaterBillingMode(input.waterMode)) ||
        (input.powerMode !== undefined && !isPowerBillingMode(input.powerMode)) ||
        (input.waterBillingMode !== undefined &&
          !isWaterEntryMode(input.waterBillingMode))
      ) {
        return Response.json(
          { error: "Unknown metering mode.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      const plotCheck = await scopedPlot(actor, input.plotId, "change metering modes");
      if ("response" in plotCheck) return plotCheck.response;

      const result = await withDatabaseReady(() =>
        setPlotUtilityModes({
          agencyId: actor.agencyId,
          plotId: input.plotId,
          waterMode: input.waterMode,
          powerMode: input.powerMode,
          waterBillingMode: input.waterBillingMode,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to update modes", code: "FAILED" },
          { status: 400 }
        );
      }
      return Response.json({ ok: true, action: "set_modes", plot: result.plot });
    }

    if (input.action === "set_unit_modes") {
      // Per-unit override of the metering mode — owner/office only, same gate
      // as the plot-level mode because it changes what that tenant is billed.
      if (actor.role !== "admin" || !staffCan(actor, "approve_records")) {
        return forbiddenResponse(
          "Only the agency owner or office can change utility metering modes."
        );
      }
      if (!input.tenantId) {
        return Response.json(
          { error: "tenantId is required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (
        input.waterMode !== undefined &&
        input.waterMode !== "" &&
        !isWaterBillingMode(input.waterMode)
      ) {
        return Response.json(
          { error: "Unknown water mode.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (
        input.powerMode !== undefined &&
        input.powerMode !== "" &&
        !isPowerBillingMode(input.powerMode)
      ) {
        return Response.json(
          { error: "Unknown power mode.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (
        input.waterBillingModeOverride !== undefined &&
        input.waterBillingModeOverride !== "" &&
        !isWaterEntryMode(input.waterBillingModeOverride)
      ) {
        return Response.json(
          { error: "Unknown water billing mode. Use direct or metered.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      const tenantCheck = await scopedTenant(actor, input.tenantId);
      if ("response" in tenantCheck) return tenantCheck.response;

      const result = await withDatabaseReady(() =>
        setUnitUtilityModes({
          agencyId: actor.agencyId,
          tenantId: input.tenantId,
          waterMode: input.waterMode,
          powerMode: input.powerMode,
          waterBillingMode: input.waterBillingModeOverride,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to update the unit mode", code: "FAILED" },
          { status: 400 }
        );
      }
      return Response.json({ ok: true, action: "set_unit_modes" });
    }

    if (input.action === "save_shared_bill" || input.action === "save_shared_token") {
      const sharedTokenCapture = input.action === "save_shared_token";
      if (!input.plotId || !input.kind) {
        return Response.json(
          { error: "plotId and kind (water|power) are required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      if (input.masterTotal === undefined || input.masterTotal <= 0) {
        return Response.json(
          { error: "masterTotal (the bill that arrived) is required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }

      if (sharedTokenCapture && input.kind !== "power") {
        return Response.json(
          {
            error: "A shared prepaid token meter is electricity only — water uses the shared master meter or submeters.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }

      const plotCheck = await scopedPlot(actor, input.plotId, "capture a shared utility bill");
      if ("response" in plotCheck) return plotCheck.response;

      const billingPeriod =
        input.billingPeriod || input.billingMonth || getCurrentPeriod();

      const result = await withDatabaseReady(() =>
        saveSharedUtilityBill({
          agencyId: actor.agencyId,
          plotId: input.plotId,
          kind: input.kind as UtilityKind,
          billingPeriod,
          masterTotal: input.masterTotal!,
          masterPrevReading: input.masterPrevReading ?? null,
          masterCurrReading: input.masterCurrReading ?? null,
          splitMethod: input.splitMethod,
          weights: parseWeights(input.weightsJson),
          kplcAccountNo: input.accountNo,
          kplcMeterNo: input.meterNo,
          tokenRef: input.tokenRef,
          tokenUnits: input.tokenUnits ?? null,
          powerSharedMode: sharedTokenCapture
            ? "shared_token_split"
            : input.powerSharedMode,
          dueDate: input.dueDate,
          rawSms: input.rawSms,
          source: input.rawSms ? "sms" : "manual",
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to save the shared bill", code: "FAILED" },
          { status: 400 }
        );
      }

      // Instant tenant messages for every unit that just received a share.
      const previews = await withDatabaseReady(() =>
        dispatchPreviews(
          actor.agencyId,
          (result.shares ?? []).map((share) => share.tenantId),
          billingPeriod
        )
      );

      return Response.json({
        ok: true,
        action: sharedTokenCapture ? "save_shared_token" : "save_shared_bill",
        period: result.period,
        shares: result.shares,
        formula: result.formula,
        excluded: result.excluded ?? [],
        dispatches: previews,
      });
    }

    if (input.action === "save_unit_reading") {
      if (!input.tenantId || !input.kind) {
        return Response.json(
          { error: "tenantId and kind (water|power) are required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      const tenantCheck = await scopedTenant(actor, input.tenantId);
      if ("response" in tenantCheck) return tenantCheck.response;

      const readingPeriod =
        input.billingPeriod || input.billingMonth || getCurrentPeriod();

      const result = await withDatabaseReady(() =>
        saveUnitUtilityReading({
          agencyId: actor.agencyId,
          tenantId: input.tenantId,
          kind: input.kind as UtilityKind,
          billingPeriod: readingPeriod,
          prevReading: input.prevReading ?? null,
          currReading: input.currReading ?? null,
          ratePerUnit: input.ratePerUnit,
          amount: input.amount,
          meterNo: input.meterNo,
          accountNo: input.accountNo,
          dueDate: input.dueDate,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to save the reading", code: "FAILED" },
          { status: 400 }
        );
      }
      // Instant tenant message for exactly this reading.
      const previews = await withDatabaseReady(() =>
        dispatchPreviews(actor.agencyId, [input.tenantId!], readingPeriod)
      );

      return Response.json({
        ok: true,
        action: "save_unit_reading",
        unitBill: result.unitBill,
        snapshot: result.snapshot ? snapshotPayload(result.snapshot) : null,
        dispatches: previews,
      });
    }

    if (input.action === "log_token") {
      if (!input.plotId) {
        return Response.json(
          { error: "plotId is required to log a token.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      const plotCheck = await scopedPlot(actor, input.plotId, "log a KPLC token");
      if ("response" in plotCheck) return plotCheck.response;

      if (input.tenantId) {
        const tenantCheck = await scopedTenant(actor, input.tenantId);
        if ("response" in tenantCheck) return tenantCheck.response;
        if (tenantCheck.tenant.plotId !== input.plotId) {
          return Response.json(
            { error: "That tenant is not on this plot.", code: "INVALID_INPUT" },
            { status: 400 }
          );
        }
      }

      const result = await withDatabaseReady(() =>
        logUtilityToken({
          agencyId: actor.agencyId,
          plotId: input.plotId,
          tenantId: input.tenantId || "",
          meterNo: input.meterNo ?? "",
          tokenNo: input.tokenNo ?? "",
          amount: input.amount,
          unitsKwh: input.unitsKwh,
          billingPeriod: input.billingPeriod || input.billingMonth,
          purchasedAt: input.purchasedAt,
          notes: input.notes,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to log the token", code: result.code ?? "FAILED" },
          { status: result.code === "NOT_FOUND" ? 404 : 400 }
        );
      }
      return Response.json({ ok: true, action: "log_token", token: result.token });
    }

    if (input.action === "set_prepaid_reference") {
      if (!input.tenantId) {
        return Response.json(
          { error: "tenantId is required.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      const tenantCheck = await scopedTenant(actor, input.tenantId);
      if ("response" in tenantCheck) return tenantCheck.response;

      const result = await withDatabaseReady(() =>
        setPrepaidTokenReference({
          agencyId: actor.agencyId,
          tenantId: input.tenantId,
          meterNo: input.meterNo ?? "",
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to save the reference", code: "FAILED" },
          { status: 400 }
        );
      }
      return Response.json({ ok: true, action: "set_prepaid_reference" });
    }

    if (input.action === "attach_payment_proof") {
      if (!input.tenantId || !input.kind || !input.rawSms) {
        return Response.json(
          {
            error: "tenantId, kind (water|power) and the pasted M-Pesa SMS are required.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }
      const tenantCheck = await scopedTenant(actor, input.tenantId);
      if ("response" in tenantCheck) return tenantCheck.response;

      const result = await withDatabaseReady(() =>
        attachUtilityPaymentProof({
          agencyId: actor.agencyId,
          tenantId: input.tenantId,
          kind: input.kind as UtilityKind,
          billingPeriod: input.billingPeriod || input.billingMonth || getCurrentPeriod(),
          rawSms: input.rawSms!,
          expectedAmount: input.expectedAmount ?? null,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );

      if (!result.ok) {
        const status = result.status as ProofStatus | undefined;
        return Response.json(
          {
            error: result.error ?? "Failed to attach the payment proof",
            code: result.code ?? "FAILED",
            status: status ?? null,
            statusLabel: status ? proofStatusLabel(status) : null,
          },
          { status: result.code === "DUPLICATE" ? 409 : 400 }
        );
      }

      return Response.json({
        ok: true,
        action: "attach_payment_proof",
        status: result.status,
        statusLabel: proofStatusLabel(result.status ?? "verified_full"),
        destinationLabel: result.destinationLabel ?? "",
        tokenNo: result.tokenNo ?? "",
        warning: result.warning ?? "",
        unitBill: result.unitBill,
      });
    }

    // ---- dispatch ---------------------------------------------------------
    if (input.action === "dispatch_bill" || input.action === "dispatch_all") {
      const billingPeriod =
        input.billingPeriod || input.billingMonth || getCurrentPeriod();
      const shouldSend = input.send === true;

      let targets: (typeof tenants.$inferSelect)[] = [];
      let plotForAudit = "";

      if (input.action === "dispatch_bill") {
        if (!input.tenantId) {
          return Response.json(
            { error: "tenantId is required.", code: "INVALID_INPUT" },
            { status: 400 }
          );
        }
        const tenantCheck = await scopedTenant(actor, input.tenantId);
        if ("response" in tenantCheck) return tenantCheck.response;
        targets = [tenantCheck.tenant];
        plotForAudit = tenantCheck.tenant.plotId;
      } else {
        if (!input.plotId) {
          return Response.json(
            { error: "plotId is required for a batch dispatch.", code: "INVALID_INPUT" },
            { status: 400 }
          );
        }
        const plotCheck = await scopedPlot(actor, input.plotId, "send utility bills");
        if ("response" in plotCheck) return plotCheck.response;
        plotForAudit = input.plotId;
        targets = await db
          .select()
          .from(tenants)
          .where(
            and(
              eq(tenants.agencyId, actor.agencyId),
              eq(tenants.plotId, input.plotId),
              eq(tenants.status, "active")
            )
          )
          .orderBy(asc(tenants.unitNumber));
      }

      const results: Array<{
        tenantId: string;
        tenantName: string;
        unitNumber: string;
        ok: boolean;
        delivery: "sent" | "queued" | "failed" | "copied" | "skipped";
        error: string;
        message: string;
        waLinkTo: string;
        status: string;
        totalDue: number;
      }> = [];

      for (const tenant of targets) {
        const built = await buildTenantUtilityDispatch({
          agencyId: actor.agencyId,
          tenantId: tenant.id,
          billingPeriod,
        });
        if (!built.ok || !built.dispatch) {
          results.push({
            tenantId: tenant.id,
            tenantName: tenant.fullName,
            unitNumber: tenant.unitNumber,
            ok: false,
            delivery: "skipped",
            error: built.error ?? "Nothing to send.",
            message: "",
            waLinkTo: "",
            status: "unsent",
            totalDue: 0,
          });
          continue;
        }

        let delivery: "sent" | "queued" | "failed" | "copied" = "copied";
        let error = "";
        let waLinkTo = "";

        if (shouldSend) {
          const windowed = await sendWindowedWhatsApp({
            agencyId: actor.agencyId,
            to: tenant.phone,
            body: built.dispatch.message,
            template: {
              name: utilityTemplateName(),
              language: "en",
              parameters: built.dispatch.templateParameters,
            },
            relatedType: "reminder",
            relatedId: tenant.id,
          });
          delivery =
            windowed.status === "sent"
              ? "sent"
              : windowed.status === "queued"
                ? "queued"
                : "failed";
          error = windowed.error;
          waLinkTo = windowed.waLinkTo;
          if (delivery === "failed" && !waLinkTo) {
            // Nothing reached the tenant and there is no manual fallback —
            // keep the status honest instead of marking it dispatched.
            results.push({
              tenantId: tenant.id,
              tenantName: tenant.fullName,
              unitNumber: tenant.unitNumber,
              ok: false,
              delivery: "failed",
              error: error || "WhatsApp delivery failed.",
              message: built.dispatch.message,
              waLinkTo: "",
              status: "unsent",
              totalDue: built.dispatch.totalDue,
            });
            continue;
          }
        }

        const delivered = delivery === "sent" || delivery === "queued";
        const row = await recordUtilityDispatch({
          agencyId: actor.agencyId,
          plotId: tenant.plotId,
          tenantId: tenant.id,
          billingPeriod,
          channel: shouldSend ? "whatsapp" : "copy",
          messageBody: built.dispatch.message,
          delivered,
        });

        results.push({
          tenantId: tenant.id,
          tenantName: tenant.fullName,
          unitNumber: tenant.unitNumber,
          ok: true,
          delivery,
          error,
          message: built.dispatch.message,
          waLinkTo,
          status: row?.status ?? "unsent",
          totalDue: built.dispatch.totalDue,
        });
      }

      const summary = {
        total: results.length,
        sent: results.filter((row) => row.delivery === "sent").length,
        queued: results.filter((row) => row.delivery === "queued").length,
        copied: results.filter((row) => row.delivery === "copied").length,
        failed: results.filter((row) => row.delivery === "failed").length,
        skipped: results.filter((row) => row.delivery === "skipped").length,
      };

      // writeAuditLog never throws — a trail failure must not break dispatch.
      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: actor.role,
        actorName: actor.actorName,
        action:
          input.action === "dispatch_all"
            ? "utility.bills_dispatched_bulk"
            : "utility.bill_dispatched",
        entityType: "plot",
        entityId: plotForAudit,
        summary:
          input.action === "dispatch_all"
            ? `Utility bill dispatch for ${billingPeriod}: ${summary.total} tenant(s) — ${summary.sent} sent, ${summary.queued} queued, ${summary.copied} copied, ${summary.failed} failed, ${summary.skipped} skipped.`
            : `Utility bill for ${results[0]?.tenantName ?? "tenant"} (${billingPeriod}) ${shouldSend ? "sent" : "prepared for copy"} — ${results[0]?.totalDue ?? 0} KES due.`,
        metadata: { billingPeriod, shouldSend, summary },
      });

      return Response.json({
        ok: true,
        action: input.action,
        billingPeriod,
        results,
        summary,
      });
    }

    // ---- Direct Amount water bill (0015) -----------------------------------
    // Types the monthly charge (and optionally the arrears B/F) straight onto
    // the tenant's account — no readings. Caretakers may set bills (same gate
    // as readings); remembering the chosen entry mode on the unit is a mode
    // change, so it stays with the office (`approve_records`).
    if (input.action === "set_water_direct") {
      if (!input.tenantId || input.amount === undefined) {
        return Response.json(
          {
            error: "tenantId and amount are required to set a direct water bill.",
            code: "INVALID_INPUT",
          },
          { status: 400 }
        );
      }
      const tenantCheck = await scopedTenant(actor, input.tenantId);
      if ("response" in tenantCheck) return tenantCheck.response;

      const billingMonth =
        input.billingMonth || input.billingPeriod || getCurrentPeriod();
      const result = await withDatabaseReady(() =>
        setWaterBillDirect({
          agencyId: actor.agencyId,
          tenantId: input.tenantId!,
          amount: input.amount!,
          arrearsBf: input.arrearsBf,
          billingMonth,
          entryMode: input.entryMode,
          prevReading: input.prevReading ?? null,
          currReading: input.currReading ?? null,
          ratePerUnit: input.ratePerUnit,
          actorName: actor.actorName,
          actorRole: actor.role,
        })
      );
      if (!result.ok) {
        return Response.json(
          { error: result.error ?? "Failed to set the water bill", code: "FAILED" },
          { status: 400 }
        );
      }

      let warning = "";
      if (input.saveAsUnitDefault && input.entryMode) {
        if (actor.role === "admin" && staffCan(actor, "approve_records")) {
          const saved = await withDatabaseReady(() =>
            setUnitUtilityModes({
              agencyId: actor.agencyId,
              tenantId: input.tenantId!,
              waterBillingMode: input.entryMode,
              actorName: actor.actorName,
              actorRole: actor.role,
            })
          );
          if (!saved.ok) warning = saved.error ?? "Bill saved, but the unit default mode was not saved.";
        } else {
          warning =
            "Bill saved. Only the agency owner or office can remember this as the unit's default water mode.";
        }
      }

      return Response.json({
        ok: true,
        action: "set_water_direct",
        snapshot: result.snapshot ? snapshotPayload(result.snapshot) : null,
        warning: warning || null,
      });
    }

    // set_power
    if (!input.tenantId || input.amount === undefined) {
      return Response.json(
        {
          error: "tenantId and amount are required to set a power bill.",
          code: "INVALID_INPUT",
        },
        { status: 400 }
      );
    }

    const tenantCheck = await scopedTenant(actor, input.tenantId);
    if ("response" in tenantCheck) return tenantCheck.response;

    const result = await withDatabaseReady(() =>
      setPowerBill({
        agencyId: actor.agencyId,
        tenantId: input.tenantId,
        amount: input.amount ?? 0,
        billingMonth: input.billingMonth || undefined,
        meterNo: input.meterNo,
        token: input.token,
        actorName: actor.actorName,
        actorRole: actor.role,
      })
    );

    if (!result.ok || !result.snapshot) {
      return Response.json(
        { error: result.error ?? "Failed to set the power bill", code: "FAILED" },
        { status: 400 }
      );
    }

    return Response.json({
      ok: true,
      action: "set_power",
      snapshot: snapshotPayload(result.snapshot),
      breakdown: chargeSummary(receiptBreakdown({ chargeType: "power", amount: input.amount })),
    });
  } catch (error) {
    console.error("[POST /api/utilities] Error:", error);
    return Response.json({ error: "Failed to save the utility bill" }, { status: 500 });
  }
}


