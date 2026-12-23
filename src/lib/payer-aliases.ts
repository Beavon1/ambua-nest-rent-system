/**
 * Remembered third-party payers ("Mary pays for unit B4"). An admin verifies
 * each one while matching a payment; later payments from the same sender then
 * match on their own.
 */
import crypto from "crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { payerAliases, plots, tenants } from "@/db/schema";
import { normalizeKenyanPhone } from "./phone";

export interface AliasKey {
  key: string;
  type: "phone" | "name";
}

/**
 * The key a payment is remembered under. The phone wins whenever M-Pesa shows
 * it. A name is only used when the phone is missing or masked, and only when it
 * has at least two words, because a first name alone fits too many people.
 */
export function payerAliasKey(sender: {
  senderPhone?: string | null;
  senderName?: string | null;
}): AliasKey | null {
  const phone = normalizeKenyanPhone((sender.senderPhone ?? "").trim());
  if (phone) return { key: phone, type: "phone" };
  const words = (sender.senderName ?? "")
    .toUpperCase()
    .replace(/[^A-Z\s'-]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1);
  return words.length >= 2 ? { key: `NAME:${words.join(" ")}`, type: "name" } : null;
}

/** Tenancies this sender is remembered for. */
export async function aliasTenantIds(
  agencyId: string,
  sender: { senderPhone?: string | null; senderName?: string | null }
): Promise<string[]> {
  const alias = payerAliasKey(sender);
  if (!alias) return [];
  const rows = await db
    .select({ unitId: payerAliases.unitId })
    .from(payerAliases)
    .where(
      and(
        eq(payerAliases.agencyId, agencyId),
        eq(payerAliases.payerPhoneOrName, alias.key),
        eq(payerAliases.verified, true)
      )
    );
  return rows.map((row) => row.unitId);
}

/** All verified aliases as key → tenancy ids, for matching a whole batch. */
export async function aliasMap(agencyId: string): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ key: payerAliases.payerPhoneOrName, unitId: payerAliases.unitId })
    .from(payerAliases)
    .where(and(eq(payerAliases.agencyId, agencyId), eq(payerAliases.verified, true)));
  const map = new Map<string, string[]>();
  for (const row of rows) map.set(row.key, [...(map.get(row.key) ?? []), row.unitId]);
  return map;
}

export async function rememberPayer(input: {
  agencyId: string;
  tenantIds: string[];
  senderPhone: string;
  senderName: string;
  verifiedByName: string;
  sourceEventId: string;
}): Promise<AliasKey | null> {
  const alias = payerAliasKey(input);
  if (!alias || input.tenantIds.length === 0) return null;
  await db
    .insert(payerAliases)
    .values(
      [...new Set(input.tenantIds)].map((unitId) => ({
        id: `pal-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: input.agencyId,
        payerPhoneOrName: alias.key,
        aliasType: alias.type,
        payerLabel: (input.senderName || input.senderPhone).slice(0, 120),
        unitId,
        verifiedByName: input.verifiedByName.slice(0, 120),
        sourceEventId: input.sourceEventId,
      }))
    )
    .onConflictDoUpdate({
      target: [payerAliases.agencyId, payerAliases.payerPhoneOrName, payerAliases.unitId],
      set: { verified: true, verifiedByName: input.verifiedByName.slice(0, 120) },
    });
  return alias;
}

export async function recordAliasUse(
  agencyId: string,
  sender: { senderPhone?: string | null; senderName?: string | null },
  tenantId: string
): Promise<void> {
  const alias = payerAliasKey(sender);
  if (!alias) return;
  await db
    .update(payerAliases)
    .set({
      useCount: sql`${payerAliases.useCount} + 1`,
      lastUsedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(payerAliases.agencyId, agencyId),
        eq(payerAliases.payerPhoneOrName, alias.key),
        eq(payerAliases.unitId, tenantId)
      )
    )
    .catch(() => undefined);
}

export interface PayerAliasView {
  id: string;
  payerLabel: string;
  payerPhone: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  verifiedByName: string;
  useCount: number;
  lastUsedAt: string;
}

export async function listPayerAliases(
  agencyId: string,
  plotIds: string[]
): Promise<PayerAliasView[]> {
  if (plotIds.length === 0) return [];
  const rows = await db
    .select({ alias: payerAliases, tenant: tenants, plotName: plots.name })
    .from(payerAliases)
    .innerJoin(tenants, eq(tenants.id, payerAliases.unitId))
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .where(and(eq(payerAliases.agencyId, agencyId), inArray(plots.id, plotIds)))
    .orderBy(desc(payerAliases.createdAt))
    .limit(500);
  return rows.map(({ alias, tenant, plotName }) => ({
    id: alias.id,
    payerLabel: alias.payerLabel,
    payerPhone: alias.aliasType === "phone" ? alias.payerPhoneOrName : "",
    tenantId: tenant.id,
    tenantName: tenant.fullName,
    unitNumber: tenant.unitNumber,
    plotName,
    verifiedByName: alias.verifiedByName,
    useCount: alias.useCount,
    lastUsedAt: alias.lastUsedAt,
  }));
}
