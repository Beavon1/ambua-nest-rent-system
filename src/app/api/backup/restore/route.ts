import { NextRequest } from "next/server";
import { pool } from "@/db";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import { normalizeAmbuaBackupInput } from "@/lib/backup-v3";
import { normalizeMpesaCode } from "@/lib/format";
import { phoneForStorage } from "@/lib/phone";
import { isUnitIndexViolation } from "@/lib/unit-registry";
import { forbiddenResponse, requireRoles, resolveActorContext } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import type {
  AmbuaBackupV3,
  AmbuaBackupV3Agreement,
  AmbuaBackupV3Message,
  AmbuaBackupV3Payment,
  AmbuaBackupV3Plot,
  AmbuaBackupV3Remittance,
  AmbuaBackupV3Tenant,
  RestoreStats,
} from "@/lib/types";
import crypto from "crypto";
import { AGENCY_TERMS_KEYS, PLOT_TERMS_KEYS } from "@/lib/plot-terms-input";
import type { PoolClient } from "pg";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const CHUNK_SIZE = 100;

function keyStr(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase();
}

function makeSlugId(prefix: string, seed: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, 12);
  return `${prefix}-${hash}`;
}

interface ExistingMaps {
  agencyId: string;
  plotById: Map<string, { id: string; name: string }>;
  plotByName: Map<string, { id: string; name: string }>;
  tenantById: Map<string, { id: string; plotId: string; unitNumber: string; fullName: string }>;
  tenantByPlotUnitName: Map<string, { id: string; plotId: string }>;
  tenantByPlotUnit: Map<string, { id: string; plotId: string }>;
  tenantByPlotName: Map<string, { id: string; plotId: string }>;
  paymentById: Map<string, { id: string }>;
  paymentByMpesa: Map<string, { id: string }>;
  paymentBySignature: Map<string, { id: string }>;
  agreementById: Map<string, { id: string; isLocked: boolean }>;
  agreementByTenantStart: Map<string, { id: string; isLocked: boolean }>;
  remittanceById: Map<string, { id: string }>;
  remittanceByPlotPeriodRef: Map<string, { id: string }>;
  messageById: Map<string, { id: string }>;
}

async function loadExistingMaps(
  client: PoolClient,
  requestedAgencyId?: string
): Promise<ExistingMaps> {
  const agencyRes = requestedAgencyId
    ? await client.query<{ id: string }>(
        `SELECT id FROM agencies WHERE id = $1 LIMIT 1`,
        [requestedAgencyId]
      )
    : await client.query<{ id: string }>(
        `SELECT id FROM agencies ORDER BY is_primary DESC, created_at ASC LIMIT 1`
      );

  let agencyId = agencyRes.rows[0]?.id;
  if (!agencyId) {
    const fallbackRes = await client.query<{ id: string }>(
      `SELECT id FROM agencies ORDER BY is_primary DESC, created_at ASC LIMIT 1`
    );
    agencyId = fallbackRes.rows[0]?.id;
  }
  if (!agencyId) {
    agencyId = DEFAULT_AGENCY_ID;
    await client.query(
      `INSERT INTO agencies (id, name, default_commission_rate, currency, is_primary) VALUES ($1, 'Ambua Nest Realty', 5, 'KES', TRUE) ON CONFLICT (id) DO NOTHING`,
      [agencyId]
    );
  }

  // Strictly scoped to this single agencyId for full multi-agency privacy & isolation
  const [
    plotRes,
    tenantRes,
    paymentRes,
    agreementRes,
    remittanceRes,
    messageRes,
  ] = await Promise.all([
    client.query<{ id: string; name: string }>(
      `SELECT id, name FROM plots WHERE agency_id = $1`,
      [agencyId]
    ),
    client.query<{
      id: string;
      plot_id: string;
      unit_number: string;
      full_name: string;
    }>(
      `SELECT t.id, t.plot_id, t.unit_number, t.full_name FROM tenants t INNER JOIN plots p ON t.plot_id = p.id WHERE p.agency_id = $1`,
      [agencyId]
    ),
    client.query<{
      id: string;
      tenant_id: string;
      billing_period: string;
      payment_date: string;
      amount: number;
      mpesa_code: string;
      approval_stage: string;
      split_group_id: string;
    }>(
      `SELECT pay.id, pay.tenant_id, pay.billing_period, pay.payment_date, pay.amount, pay.mpesa_code, pay.approval_stage, pay.split_group_id FROM payments pay INNER JOIN plots p ON pay.plot_id = p.id WHERE p.agency_id = $1`,
      [agencyId]
    ),
    client.query<{
      id: string;
      tenant_id: string;
      start_date: string;
      is_locked: boolean;
    }>(
      `SELECT a.id, a.tenant_id, a.start_date, a.is_locked FROM agreements a INNER JOIN plots p ON a.plot_id = p.id WHERE p.agency_id = $1`,
      [agencyId]
    ),
    client.query<{
      id: string;
      plot_id: string;
      billing_period: string;
      reference_code: string;
      remittance_date: string;
    }>(
      `SELECT r.id, r.plot_id, r.billing_period, r.reference_code, r.remittance_date FROM remittances r INNER JOIN plots p ON r.plot_id = p.id WHERE p.agency_id = $1`,
      [agencyId]
    ),
    client.query<{ id: string }>(
      `SELECT m.id FROM tenant_messages m INNER JOIN plots p ON m.plot_id = p.id WHERE p.agency_id = $1`,
      [agencyId]
    ),
  ]);

  const plotById = new Map<string, { id: string; name: string }>();
  const plotByName = new Map<string, { id: string; name: string }>();
  for (const row of plotRes.rows) {
    plotById.set(row.id, row);
    plotByName.set(keyStr(row.name), row);
  }

  const tenantById = new Map<
    string,
    { id: string; plotId: string; unitNumber: string; fullName: string }
  >();
  const tenantByPlotUnitName = new Map<string, { id: string; plotId: string }>();
  const tenantByPlotUnit = new Map<string, { id: string; plotId: string }>();
  const tenantByPlotName = new Map<string, { id: string; plotId: string }>();

  for (const row of tenantRes.rows) {
    const item = {
      id: row.id,
      plotId: row.plot_id,
      unitNumber: row.unit_number,
      fullName: row.full_name,
    };
    tenantById.set(row.id, item);
    tenantByPlotUnitName.set(
      `${row.plot_id}::${keyStr(row.unit_number)}::${keyStr(row.full_name)}`,
      { id: row.id, plotId: row.plot_id }
    );
    tenantByPlotUnit.set(`${row.plot_id}::${keyStr(row.unit_number)}`, {
      id: row.id,
      plotId: row.plot_id,
    });
    tenantByPlotName.set(`${row.plot_id}::${keyStr(row.full_name)}`, {
      id: row.id,
      plotId: row.plot_id,
    });
  }

  const paymentById = new Map<string, { id: string }>();
  const paymentByMpesa = new Map<string, { id: string }>();
  const paymentBySignature = new Map<string, { id: string }>();
  for (const row of paymentRes.rows) {
    paymentById.set(row.id, { id: row.id });
    // Voided rows and split lines are only ever matched by their own id.
    if (row.approval_stage === "voided" || row.split_group_id) continue;
    const code = normalizeMpesaCode(row.mpesa_code);
    if (code) {
      paymentByMpesa.set(code, { id: row.id });
    }
    const sig = `${row.tenant_id}::${row.billing_period}::${row.payment_date}::${Math.round(
      Number(row.amount) * 100
    )}`;
    paymentBySignature.set(sig, { id: row.id });
  }

  const agreementById = new Map<string, { id: string; isLocked: boolean }>();
  const agreementByTenantStart = new Map<
    string,
    { id: string; isLocked: boolean }
  >();
  for (const row of agreementRes.rows) {
    const entry = { id: row.id, isLocked: Boolean(row.is_locked) };
    agreementById.set(row.id, entry);
    agreementByTenantStart.set(`${row.tenant_id}::${row.start_date}`, entry);
  }

  const remittanceById = new Map<string, { id: string }>();
  const remittanceByPlotPeriodRef = new Map<string, { id: string }>();
  for (const row of remittanceRes.rows) {
    remittanceById.set(row.id, { id: row.id });
    const key = `${row.plot_id}::${row.billing_period}::${keyStr(
      row.reference_code || row.remittance_date
    )}`;
    remittanceByPlotPeriodRef.set(key, { id: row.id });
  }

  const messageById = new Map<string, { id: string }>();
  for (const row of messageRes.rows) {
    messageById.set(row.id, { id: row.id });
  }

  return {
    agencyId,
    plotById,
    plotByName,
    tenantById,
    tenantByPlotUnitName,
    tenantByPlotUnit,
    tenantByPlotName,
    paymentById,
    paymentByMpesa,
    paymentBySignature,
    agreementById,
    agreementByTenantStart,
    remittanceById,
    remittanceByPlotPeriodRef,
    messageById,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** Writes the saved commission, due-day and collection settings by allowlisted key. */
async function restoreTerms(
  client: PoolClient,
  table: "agencies" | "plots",
  id: string,
  keys: readonly string[],
  terms: Record<string, string | number | null> | undefined
) {
  const present = keys.filter((key) => terms?.[key] !== undefined);
  if (!terms || present.length === 0) return;
  const columns = present.map(
    (key, index) => `${key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)} = $${index + 2}`
  );
  await client.query(`UPDATE ${table} SET ${columns.join(", ")} WHERE id = $1`, [
    id,
    ...present.map((key) => terms[key]),
  ]);
}

async function upsertAgency(
  client: PoolClient,
  agencyId: string,
  agency: AmbuaBackupV3["agency"] | undefined
) {
  if (!agency) return;
  await client.query(
    `
    UPDATE agencies
    SET
      name = COALESCE(NULLIF($2, ''), name),
      display_name = COALESCE(NULLIF($3, ''), display_name),
      default_commission_rate = COALESCE($4, default_commission_rate),
      currency = COALESCE(NULLIF($5, ''), currency),
      phone = CASE WHEN $6 <> '' THEN $6 ELSE phone END,
      secondary_phone = CASE WHEN $7 <> '' THEN $7 ELSE secondary_phone END,
      email = CASE WHEN $8 <> '' THEN $8 ELSE email END,
      address = CASE WHEN $9 <> '' THEN $9 ELSE address END,
      paybill_number = CASE WHEN $10 <> '' THEN $10 ELSE paybill_number END,
      account_prefix = CASE WHEN $11 <> '' THEN $11 ELSE account_prefix END,
      paybill_notes = CASE WHEN $12 <> '' THEN $12 ELSE paybill_notes END,
      receipt_thank_you_note = CASE WHEN $13 <> '' THEN $13 ELSE receipt_thank_you_note END,
      logo_url = CASE WHEN $14 <> '' THEN $14 ELSE logo_url END,
      logo_scale = COALESCE($15, logo_scale),
      stamp_mode = COALESCE(NULLIF($16, ''), stamp_mode),
      stamp_image_url = CASE WHEN $17 <> '' THEN $17 ELSE stamp_image_url END,
      stamp_title = CASE WHEN $18 <> '' THEN $18 ELSE stamp_title END,
      stamp_subtitle = CASE WHEN $19 <> '' THEN $19 ELSE stamp_subtitle END,
      stamp_footer = CASE WHEN $20 <> '' THEN $20 ELSE stamp_footer END,
      stamp_color = CASE WHEN $21 <> '' THEN $21 ELSE stamp_color END,
      stamp_border_style = COALESCE(NULLIF($22, ''), stamp_border_style),
      stamp_rotation = COALESCE($23, stamp_rotation),
      stamp_opacity = COALESCE($24, stamp_opacity),
      stamp_position = COALESCE(NULLIF($25, ''), stamp_position),
      stamp_scale = COALESCE($26, stamp_scale),
      updated_at = NOW()
    WHERE id = $1
    `,
    [
      agencyId,
      agency.name ?? "",
      agency.displayName ?? "",
      Number.isFinite(agency.defaultCommissionRate)
        ? agency.defaultCommissionRate
        : null,
      agency.currency ?? "",
      agency.phone ?? "",
      agency.secondaryPhone ?? "",
      agency.email ?? "",
      agency.address ?? "",
      agency.paybillNumber ?? "",
      agency.accountPrefix ?? "",
      agency.paybillNotes ?? "",
      agency.receiptThankYouNote ?? "",
      agency.logoUrl ?? "",
      typeof agency.logoScale === "number" ? agency.logoScale : null,
      agency.stampMode ?? "",
      agency.stampImageUrl ?? "",
      agency.stampTitle ?? "",
      agency.stampSubtitle ?? "",
      agency.stampFooter ?? "",
      agency.stampColor ?? "",
      agency.stampBorderStyle ?? "",
      typeof agency.stampRotation === "number" ? agency.stampRotation : null,
      typeof agency.stampOpacity === "number" ? agency.stampOpacity : null,
      agency.stampPosition ?? "",
      typeof agency.stampScale === "number" ? agency.stampScale : null,
    ]
  );
  await restoreTerms(client, "agencies", agencyId, AGENCY_TERMS_KEYS, agency.terms);
}

async function upsertPlotsBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingPlots: AmbuaBackupV3Plot[],
  plotIdMap: Record<string, string>,
  stats: RestoreStats
) {
  for (const batch of chunkArray(incomingPlots, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const p of batch) {
        const cleanName = (p.name ?? "").trim();
        if (!cleanName) continue;
        const nameKey = keyStr(cleanName);
        const existing =
          (p.id ? maps.plotById.get(p.id) : undefined) ??
          maps.plotByName.get(nameKey);

        const resolvedId =
          existing?.id ??
          (p.id && p.id.trim() ? p.id.trim() : makeSlugId("plot", nameKey));

        const landlordName =
          (p.landlordName ?? p.landlord ?? "Benedict Nyatangi").trim() ||
          "Benedict Nyatangi";
        const commissionRate = Number.isFinite(p.commissionRate ?? p.commission)
          ? Number(p.commissionRate ?? p.commission)
          : 5;
        const code =
          (p.code ?? "").trim() ||
          cleanName
            .replace(/[^a-zA-Z0-9]/g, "")
            .slice(0, 6)
            .toUpperCase();

        if (existing) {
          await client.query(
            `
            UPDATE plots
            SET
              name = $2,
              code = CASE WHEN $3 <> '' THEN $3 ELSE code END,
              location = CASE WHEN $4 <> '' THEN $4 ELSE location END,
              landlord_name = $5,
              landlord_phone = CASE WHEN $6 <> '' THEN $6 ELSE landlord_phone END,
              commission_rate = $7,
              total_units = GREATEST(total_units, $8),
              notes = CASE WHEN $9 <> '' THEN $9 ELSE notes END,
              updated_at = NOW()
            WHERE id = $1
            `,
            [
              resolvedId,
              cleanName,
              code,
              p.location ?? "",
              landlordName,
              p.landlordPhone ?? "",
              commissionRate,
              Math.max(0, Math.round(p.totalUnits ?? 0)),
              p.notes ?? "",
            ]
          );
          stats.plotsUpdated += 1;
        } else {
          await client.query(
            `
            INSERT INTO plots (
              id, agency_id, name, code, location, landlord_name, landlord_phone, commission_rate, total_units, notes
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              landlord_name = EXCLUDED.landlord_name,
              commission_rate = EXCLUDED.commission_rate,
              updated_at = NOW()
            `,
            [
              resolvedId,
              maps.agencyId,
              cleanName,
              code,
              p.location ?? "",
              landlordName,
              p.landlordPhone ?? "",
              commissionRate,
              Math.max(0, Math.round(p.totalUnits ?? 0)),
              p.notes ?? "",
            ]
          );
          stats.plotsInserted += 1;
        }

        // Backups from before these settings existed carry only the plot's own rate.
        await restoreTerms(
          client,
          "plots",
          resolvedId,
          PLOT_TERMS_KEYS,
          p.terms ?? { commissionType: "percent" }
        );

        maps.plotById.set(resolvedId, { id: resolvedId, name: cleanName });
        maps.plotByName.set(nameKey, { id: resolvedId, name: cleanName });
        if (p.id) plotIdMap[p.id] = resolvedId;
        plotIdMap[nameKey] = resolvedId;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

function resolvePlotId(
  maps: ExistingMaps,
  plotIdMap: Record<string, string>,
  incomingPlotId: string | undefined,
  incomingPlotName: string | undefined
): string | null {
  if (incomingPlotId) {
    if (plotIdMap[incomingPlotId]) return plotIdMap[incomingPlotId];
    if (maps.plotById.has(incomingPlotId)) return incomingPlotId;
  }
  if (incomingPlotName) {
    const nk = keyStr(incomingPlotName);
    if (plotIdMap[nk]) return plotIdMap[nk];
    const matched = maps.plotByName.get(nk);
    if (matched) return matched.id;
  }
  return null;
}

async function upsertTenantsBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingTenants: AmbuaBackupV3Tenant[],
  plotIdMap: Record<string, string>,
  tenantIdMap: Record<string, string>,
  stats: RestoreStats
) {
  const incomingIds = new Set(incomingTenants.map((t) => t.id).filter(Boolean));
  for (const batch of chunkArray(incomingTenants, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const t of batch) {
        const fullName = (t.fullName ?? "").trim();
        const unitNumber = (t.unitNumber ?? "").trim() || "Unit";
        if (!fullName) continue;

        let resolvedPlotId = resolvePlotId(
          maps,
          plotIdMap,
          t.plotId,
          t.plotName
        );

        if (!resolvedPlotId && t.plotName && t.plotName.trim()) {
          const fallbackName = t.plotName.trim();
          const newPlotId = makeSlugId("plot", keyStr(fallbackName));
          await client.query(
            `
            INSERT INTO plots (id, agency_id, name, code, landlord_name)
            VALUES ($1, $2, $3, $4, 'Benedict Nyatangi')
            ON CONFLICT (id) DO NOTHING
            `,
            [
              newPlotId,
              maps.agencyId,
              fallbackName,
              fallbackName
                .replace(/[^a-zA-Z0-9]/g, "")
                .slice(0, 6)
                .toUpperCase(),
            ]
          );
          maps.plotById.set(newPlotId, { id: newPlotId, name: fallbackName });
          maps.plotByName.set(keyStr(fallbackName), {
            id: newPlotId,
            name: fallbackName,
          });
          plotIdMap[keyStr(fallbackName)] = newPlotId;
          resolvedPlotId = newPlotId;
          stats.plotsInserted += 1;
        }

        if (!resolvedPlotId) {
          const firstPlot = maps.plotById.values().next().value;
          if (firstPlot) {
            resolvedPlotId = firstPlot.id;
            stats.warnings.push(
              `Tenant "${fullName}" (${unitNumber}) had no matching plot; assigned to "${firstPlot.name}".`
            );
          } else {
            stats.warnings.push(
              `Skipped tenant "${fullName}" (${unitNumber}): missing plot reference.`
            );
            continue;
          }
        }

        const unitKey = `${resolvedPlotId}::${keyStr(unitNumber)}`;
        const unitNameKey = `${resolvedPlotId}::${keyStr(unitNumber)}::${keyStr(fullName)}`;

        // A former and a current tenant can share a unit number. When the backup
        // lists both, each keeps their own record.
        const sameUnit = maps.tenantByPlotUnit.get(unitKey);
        const occupiedByOther =
          Boolean(t.id) && Boolean(sameUnit) && incomingIds.has(sameUnit?.id ?? "");
        const existing =
          (t.id ? maps.tenantById.get(t.id) : undefined) ??
          maps.tenantByPlotUnitName.get(unitNameKey) ??
          (occupiedByOther ? undefined : sameUnit);

        const resolvedId =
          existing?.id ??
          (t.id && t.id.trim()
            ? t.id.trim()
            : makeSlugId(
                "ten",
                `${resolvedPlotId}::${keyStr(unitNumber)}::${keyStr(fullName)}`
              ));

        const status =
          t.status === "vacated" || t.status === "notice" || t.status === "vacant"
            ? t.status
            : "active";
        const monthlyRent = Math.max(0, Number(t.monthlyRent) || 0);
        const depositAmount = Math.max(0, Number(t.depositAmount) || 0);
        const arrears = Number(t.arrearsBroughtForward) || 0;

        await client.query("SAVEPOINT restore_tenant");
        try {
          if (existing) {
            await client.query(
              `
              UPDATE tenants
              SET
                plot_id = $2,
                unit_number = $3,
                full_name = $4,
                phone = CASE WHEN $5 <> '' THEN $5 ELSE phone END,
                id_number = CASE WHEN $6 <> '' THEN $6 ELSE id_number END,
                monthly_rent = $7,
                deposit_amount = CASE WHEN $8 > 0 THEN $8 ELSE deposit_amount END,
                arrears_brought_forward = $9,
                status = $10,
                move_in_date = CASE WHEN $11 <> '' THEN $11 ELSE move_in_date END,
                notes = CASE WHEN $12 <> '' THEN $12 ELSE notes END,
                updated_at = NOW()
              WHERE id = $1
              `,
              [
                resolvedId,
                resolvedPlotId,
                unitNumber,
                fullName,
                phoneForStorage(t.phone),
                t.idNumber ?? "",
                monthlyRent,
                depositAmount,
                arrears,
                status,
                t.moveInDate ?? "",
                t.notes ?? "",
              ]
            );
            stats.tenantsUpdated += 1;
          } else {
            await client.query(
              `
              INSERT INTO tenants (
                id, plot_id, unit_number, full_name, phone, id_number, monthly_rent, deposit_amount, arrears_brought_forward, status, move_in_date, notes, agency_id
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
              ON CONFLICT (id) DO UPDATE SET
                full_name = EXCLUDED.full_name,
                unit_number = EXCLUDED.unit_number,
                phone = EXCLUDED.phone,
                monthly_rent = EXCLUDED.monthly_rent,
                status = EXCLUDED.status,
                updated_at = NOW()
              `,
              [
                resolvedId,
                resolvedPlotId,
                unitNumber,
                fullName,
                phoneForStorage(t.phone),
                t.idNumber ?? "",
                monthlyRent,
                depositAmount || monthlyRent,
                arrears,
                status,
                t.moveInDate ?? "",
                t.notes ?? "",
                maps.agencyId,
              ]
            );
            stats.tenantsInserted += 1;
          }
          await client.query("RELEASE SAVEPOINT restore_tenant");
        } catch (error) {
          // One live record per unit: keep the one already on file.
          if (!isUnitIndexViolation(error)) throw error;
          await client.query("ROLLBACK TO SAVEPOINT restore_tenant");
          stats.warnings.push(
            `Skipped tenant "${fullName}": Unit ${unitNumber} already has a live record on this plot.`
          );
          continue;
        }

        maps.tenantById.set(resolvedId, {
          id: resolvedId,
          plotId: resolvedPlotId,
          unitNumber,
          fullName,
        });
        maps.tenantByPlotUnitName.set(unitNameKey, {
          id: resolvedId,
          plotId: resolvedPlotId,
        });
        maps.tenantByPlotUnit.set(unitKey, {
          id: resolvedId,
          plotId: resolvedPlotId,
        });
        maps.tenantByPlotName.set(`${resolvedPlotId}::${keyStr(fullName)}`, {
          id: resolvedId,
          plotId: resolvedPlotId,
        });

        if (t.id) tenantIdMap[t.id] = resolvedId;
        tenantIdMap[unitKey] = resolvedId;
        tenantIdMap[unitNameKey] = resolvedId;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

function resolveTenantForRecord(
  maps: ExistingMaps,
  plotIdMap: Record<string, string>,
  tenantIdMap: Record<string, string>,
  rec: {
    tenantId?: string;
    plotId?: string;
    plotName?: string;
    unitNumber?: string;
    tenantName?: string;
  }
): { tenantId: string; plotId: string } | null {
  if (rec.tenantId) {
    const mappedId = tenantIdMap[rec.tenantId] ?? rec.tenantId;
    const found = maps.tenantById.get(mappedId);
    if (found) return { tenantId: found.id, plotId: found.plotId };
  }

  const resolvedPlotId = resolvePlotId(maps, plotIdMap, rec.plotId, rec.plotName);
  if (resolvedPlotId) {
    if (rec.unitNumber && rec.tenantName) {
      const match = maps.tenantByPlotUnitName.get(
        `${resolvedPlotId}::${keyStr(rec.unitNumber)}::${keyStr(rec.tenantName)}`
      );
      if (match) return { tenantId: match.id, plotId: match.plotId };
    }
    if (rec.unitNumber) {
      const match = maps.tenantByPlotUnit.get(
        `${resolvedPlotId}::${keyStr(rec.unitNumber)}`
      );
      if (match) return { tenantId: match.id, plotId: match.plotId };
    }
    if (rec.tenantName) {
      const match = maps.tenantByPlotName.get(
        `${resolvedPlotId}::${keyStr(rec.tenantName)}`
      );
      if (match) return { tenantId: match.id, plotId: match.plotId };
    }
  }

  if (rec.tenantName) {
    const targetName = keyStr(rec.tenantName);
    for (const tenant of maps.tenantById.values()) {
      if (keyStr(tenant.fullName) === targetName) {
        return { tenantId: tenant.id, plotId: tenant.plotId };
      }
    }
  }

  return null;
}

async function upsertPaymentsBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingPayments: AmbuaBackupV3Payment[],
  plotIdMap: Record<string, string>,
  tenantIdMap: Record<string, string>,
  stats: RestoreStats
) {
  // Originals first, so split lines can point at the id they were restored under.
  const ordered = [...incomingPayments].sort(
    (a, b) => Number(Boolean(a.splitParentId)) - Number(Boolean(b.splitParentId))
  );
  const restoredIds = new Map<string, string>();
  for (const batch of chunkArray(ordered, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const pay of batch) {
        const amount = Number(pay.amount) || 0;
        if (amount <= 0) {
          stats.paymentsSkipped += 1;
          continue;
        }

        const resolvedTenant = resolveTenantForRecord(
          maps,
          plotIdMap,
          tenantIdMap,
          pay
        );

        if (!resolvedTenant) {
          stats.paymentsSkipped += 1;
          stats.warnings.push(
            `Skipped payment (${pay.mpesaCode || amount}) — could not link to an existing tenant.`
          );
          continue;
        }

        const mpesaCode = normalizeMpesaCode(pay.mpesaCode);
        const sig = `${resolvedTenant.tenantId}::${pay.billingPeriod}::${pay.paymentDate}::${Math.round(
          amount * 100
        )}`;

        const matchById =
          Boolean(pay.id) && (pay.approvalStage === "voided" || Boolean(pay.splitGroupId));
        const existing =
          (pay.id ? maps.paymentById.get(pay.id) : undefined) ??
          (matchById
            ? undefined
            : (mpesaCode ? maps.paymentByMpesa.get(mpesaCode) : undefined) ??
              maps.paymentBySignature.get(sig));

        const resolvedId =
          existing?.id ??
          (pay.id && pay.id.trim()
            ? pay.id.trim()
            : makeSlugId("pay", mpesaCode || sig));
        if (pay.id) restoredIds.set(pay.id, resolvedId);
        const mapGroup = (id: string | undefined) =>
          id === undefined ? null : (restoredIds.get(id) ?? id);
        // null = the backup predates this column: keep what is stored.
        const ledger = [
          pay.approvalStage || null,
          pay.voidedAt ?? null,
          pay.voidReason ?? null,
          pay.voidedByName ?? null,
          pay.chargeType || null,
          pay.rentAmount ?? null,
          pay.waterAmount ?? null,
          pay.powerAmount ?? null,
          pay.penaltyAmount ?? null,
          pay.depositAmount ?? null,
          mapGroup(pay.splitGroupId),
          mapGroup(pay.splitParentId),
        ];

        if (existing) {
          await client.query(
            `
            UPDATE payments
            SET
              plot_id = $2,
              tenant_id = $3,
              amount = $4,
              mpesa_code = CASE WHEN $5 <> '' THEN $5 ELSE mpesa_code END,
              payment_method = CASE WHEN $6 <> '' THEN $6 ELSE payment_method END,
              payment_date = $7,
              billing_period = $8,
              notes = CASE WHEN $9 <> '' THEN $9 ELSE notes END,
              approval_stage = COALESCE($10, approval_stage),
              voided_at = COALESCE($11, voided_at),
              void_reason = COALESCE($12, void_reason),
              voided_by_name = COALESCE($13, voided_by_name),
              charge_type = COALESCE($14, charge_type),
              rent_amount = COALESCE($15, rent_amount),
              water_amount = COALESCE($16, water_amount),
              power_amount = COALESCE($17, power_amount),
              penalty_amount = COALESCE($18, penalty_amount),
              deposit_amount = COALESCE($19, deposit_amount),
              split_group_id = COALESCE($20, split_group_id),
              split_parent_id = COALESCE($21, split_parent_id),
              updated_at = NOW()
            WHERE id = $1
            `,
            [
              resolvedId,
              resolvedTenant.plotId,
              resolvedTenant.tenantId,
              amount,
              mpesaCode,
              pay.paymentMethod ?? "M-Pesa",
              pay.paymentDate,
              pay.billingPeriod,
              pay.notes ?? "",
              ...ledger,
            ]
          );
          stats.paymentsUpdated += 1;
        } else {
          await client.query(
            `
            INSERT INTO payments (
              id, plot_id, tenant_id, amount, mpesa_code, payment_method, payment_date, billing_period, notes,
              approval_stage, voided_at, void_reason, voided_by_name, charge_type, rent_amount, water_amount,
              power_amount, penalty_amount, deposit_amount, split_group_id, split_parent_id, agency_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
              COALESCE($10, 'final_approved'), COALESCE($11, ''), COALESCE($12, ''), COALESCE($13, ''),
              COALESCE($14, 'rent'), COALESCE($15, 0), COALESCE($16, 0), COALESCE($17, 0), COALESCE($18, 0),
              COALESCE($19, 0), COALESCE($20, ''), COALESCE($21, ''), $22)
            ON CONFLICT (id) DO UPDATE SET
              amount = EXCLUDED.amount,
              mpesa_code = CASE WHEN EXCLUDED.mpesa_code <> '' THEN EXCLUDED.mpesa_code ELSE payments.mpesa_code END,
              payment_date = EXCLUDED.payment_date,
              billing_period = EXCLUDED.billing_period,
              updated_at = NOW()
            `,
            [
              resolvedId,
              resolvedTenant.plotId,
              resolvedTenant.tenantId,
              amount,
              mpesaCode,
              pay.paymentMethod ?? "M-Pesa",
              pay.paymentDate,
              pay.billingPeriod,
              pay.notes ?? "",
              ...ledger,
              maps.agencyId,
            ]
          );
          stats.paymentsInserted += 1;
        }

        maps.paymentById.set(resolvedId, { id: resolvedId });
        if (!matchById) {
          if (mpesaCode) maps.paymentByMpesa.set(mpesaCode, { id: resolvedId });
          maps.paymentBySignature.set(sig, { id: resolvedId });
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

async function upsertAgreementsBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingAgreements: AmbuaBackupV3Agreement[],
  plotIdMap: Record<string, string>,
  tenantIdMap: Record<string, string>,
  stats: RestoreStats
) {
  for (const batch of chunkArray(incomingAgreements, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const agr of batch) {
        const resolvedTenant = resolveTenantForRecord(
          maps,
          plotIdMap,
          tenantIdMap,
          agr
        );
        if (!resolvedTenant) continue;

        const key = `${resolvedTenant.tenantId}::${agr.startDate}`;
        const existing =
          (agr.id ? maps.agreementById.get(agr.id) : undefined) ??
          maps.agreementByTenantStart.get(key);

        const resolvedId =
          existing?.id ??
          (agr.id && agr.id.trim() ? agr.id.trim() : makeSlugId("agr", key));

        if (existing) {
          // Strictly preserve Signed & Locked (Immutable) agreements without triggering DB error
          if (!existing.isLocked) {
            await client.query(
              `
              UPDATE agreements
              SET
                plot_id = $2,
                tenant_id = $3,
                start_date = $4,
                end_date = $5,
                monthly_rent = $6,
                deposit_amount = $7,
                status = $8,
                terms = CASE WHEN $9 <> '' THEN $9 ELSE terms END,
                signed_at = CASE WHEN $10 <> '' THEN $10 ELSE signed_at END,
                updated_at = NOW()
              WHERE id = $1 AND is_locked = FALSE
              `,
              [
                resolvedId,
                resolvedTenant.plotId,
                resolvedTenant.tenantId,
                agr.startDate,
                agr.endDate ?? "",
                agr.monthlyRent ?? 0,
                agr.depositAmount ?? 0,
                agr.status ?? "active",
                agr.terms ?? "",
                agr.signedAt ?? "",
              ]
            );
          }
          stats.agreementsUpdated += 1;
        } else {
          const signToken = `agr-${crypto.randomBytes(24).toString("base64url")}`;
          await client.query(
            `
            INSERT INTO agreements (
              id, plot_id, tenant_id, start_date, end_date, agreement_date, monthly_rent, deposit_amount, status, terms, signed_at, sign_token
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            ON CONFLICT (id) DO NOTHING
            `,
            [
              resolvedId,
              resolvedTenant.plotId,
              resolvedTenant.tenantId,
              agr.startDate,
              agr.endDate ?? "",
              agr.signedAt ?? agr.startDate,
              agr.monthlyRent ?? 0,
              agr.depositAmount ?? 0,
              agr.status ?? "active",
              agr.terms ?? "",
              agr.signedAt ?? agr.startDate,
              signToken,
            ]
          );
          stats.agreementsInserted += 1;
        }

        const entry = {
          id: resolvedId,
          isLocked: Boolean(existing?.isLocked),
        };
        maps.agreementById.set(resolvedId, entry);
        maps.agreementByTenantStart.set(key, entry);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

async function upsertRemittancesBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingRemittances: AmbuaBackupV3Remittance[],
  plotIdMap: Record<string, string>,
  stats: RestoreStats
) {
  if (!incomingRemittances.length) return;
  stats.remittancesInserted = stats.remittancesInserted ?? 0;
  stats.remittancesUpdated = stats.remittancesUpdated ?? 0;

  for (const batch of chunkArray(incomingRemittances, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const rem of batch) {
        const resolvedPlotId = resolvePlotId(
          maps,
          plotIdMap,
          rem.plotId,
          rem.plotName
        );
        if (!resolvedPlotId) continue;

        const key = `${resolvedPlotId}::${rem.billingPeriod}::${keyStr(
          rem.referenceCode || rem.remittanceDate
        )}`;
        const existing =
          (rem.id ? maps.remittanceById.get(rem.id) : undefined) ??
          maps.remittanceByPlotPeriodRef.get(key);

        const resolvedId =
          existing?.id ??
          (rem.id && rem.id.trim() ? rem.id.trim() : makeSlugId("rem", key));

        if (existing) {
          await client.query(
            `
            UPDATE remittances
            SET
              plot_id = $2,
              landlord_name = $3,
              billing_period = $4,
              gross_collected = $5,
              commission_rate = $6,
              commission_amount = $7,
              net_remitted = $8,
              remittance_date = $9,
              reference_code = $10,
              payment_method = $11,
              status = $12,
              stamp_label = $13,
              notes = $14,
              updated_at = NOW()
            WHERE id = $1
            `,
            [
              resolvedId,
              resolvedPlotId,
              rem.landlordName,
              rem.billingPeriod,
              rem.grossCollected,
              rem.commissionRate,
              rem.commissionAmount,
              rem.netRemitted,
              rem.remittanceDate,
              rem.referenceCode ?? "",
              rem.paymentMethod ?? "Bank Transfer",
              rem.status ?? "remitted",
              rem.stampLabel ?? "COLLECTED & REMITTED TO LANDLORD",
              rem.notes ?? "",
            ]
          );
          stats.remittancesUpdated += 1;
        } else {
          await client.query(
            `
            INSERT INTO remittances (
              id, plot_id, landlord_name, billing_period, gross_collected, commission_rate,
              commission_amount, net_remitted, remittance_date, reference_code, payment_method,
              status, stamp_label, notes
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (id) DO NOTHING
            `,
            [
              resolvedId,
              resolvedPlotId,
              rem.landlordName,
              rem.billingPeriod,
              rem.grossCollected,
              rem.commissionRate,
              rem.commissionAmount,
              rem.netRemitted,
              rem.remittanceDate,
              rem.referenceCode ?? "",
              rem.paymentMethod ?? "Bank Transfer",
              rem.status ?? "remitted",
              rem.stampLabel ?? "COLLECTED & REMITTED TO LANDLORD",
              rem.notes ?? "",
            ]
          );
          stats.remittancesInserted += 1;
        }

        maps.remittanceById.set(resolvedId, { id: resolvedId });
        maps.remittanceByPlotPeriodRef.set(key, { id: resolvedId });
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

async function upsertMessagesBatch(
  client: PoolClient,
  maps: ExistingMaps,
  incomingMessages: AmbuaBackupV3Message[],
  plotIdMap: Record<string, string>,
  tenantIdMap: Record<string, string>,
  stats: RestoreStats
) {
  if (!incomingMessages.length) return;
  stats.messagesInserted = stats.messagesInserted ?? 0;

  for (const batch of chunkArray(incomingMessages, CHUNK_SIZE)) {
    await client.query("BEGIN");
    try {
      for (const msg of batch) {
        const resolvedTenant = resolveTenantForRecord(
          maps,
          plotIdMap,
          tenantIdMap,
          msg
        );
        if (!resolvedTenant) continue;

        const resolvedId =
          msg.id && msg.id.trim()
            ? msg.id.trim()
            : makeSlugId(
                "msg",
                `${resolvedTenant.tenantId}::${msg.billingPeriod ?? ""}::${msg.body.slice(0, 60)}`
              );

        if (maps.messageById.has(resolvedId)) continue;

        await client.query(
          `
          INSERT INTO tenant_messages (
            id, plot_id, tenant_id, message_type, channel, billing_period, subject, body, recipient_phone
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (id) DO NOTHING
          `,
          [
            resolvedId,
            resolvedTenant.plotId,
            resolvedTenant.tenantId,
            msg.messageType ?? "reminder",
            msg.channel ?? "whatsapp",
            msg.billingPeriod ?? "",
            msg.subject ?? "",
            msg.body,
            msg.recipientPhone ?? "",
          ]
        );
        maps.messageById.set(resolvedId, { id: resolvedId });
        stats.messagesInserted += 1;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const denied = requireRoles(
      actor,
      ["admin"],
      "restore ambua-nest-v3 JSON backups"
    );
    if (denied) return denied;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse("Forbidden: field agents cannot restore full agency backups.");
    }

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const response = await withDatabaseReady(async () => {
      const client = await pool.connect();
      try {
        const stats: RestoreStats = {
          plotsInserted: 0,
          plotsUpdated: 0,
          tenantsInserted: 0,
          tenantsUpdated: 0,
          paymentsInserted: 0,
          paymentsUpdated: 0,
          paymentsSkipped: 0,
          agreementsInserted: 0,
          agreementsUpdated: 0,
          remittancesInserted: 0,
          remittancesUpdated: 0,
          messagesInserted: 0,
          warnings: [],
          durationMs: 0,
        };

        if (body && typeof body === "object" && body.mode === "chunk") {
          const stage = String(body.stage ?? "");
          const plotIdMap: Record<string, string> = body.plotIdMap ?? {};
          const tenantIdMap: Record<string, string> = body.tenantIdMap ?? {};
          const maps = await loadExistingMaps(client);

          if (stage === "agency_plots") {
            if (body.agency) {
              await upsertAgency(client, maps.agencyId, body.agency);
            }
            const incomingPlots: AmbuaBackupV3Plot[] = Array.isArray(body.plots)
              ? body.plots
              : [];
            await upsertPlotsBatch(client, maps, incomingPlots, plotIdMap, stats);
          } else if (stage === "tenants") {
            const incomingTenants: AmbuaBackupV3Tenant[] = Array.isArray(
              body.tenants
            )
              ? body.tenants
              : [];
            await upsertTenantsBatch(
              client,
              maps,
              incomingTenants,
              plotIdMap,
              tenantIdMap,
              stats
            );
          } else if (stage === "payments") {
            const incomingPayments: AmbuaBackupV3Payment[] = Array.isArray(
              body.payments
            )
              ? body.payments
              : [];
            await upsertPaymentsBatch(
              client,
              maps,
              incomingPayments,
              plotIdMap,
              tenantIdMap,
              stats
            );
          } else if (stage === "agreements") {
            const incomingAgreements: AmbuaBackupV3Agreement[] = Array.isArray(
              body.agreements
            )
              ? body.agreements
              : [];
            await upsertAgreementsBatch(
              client,
              maps,
              incomingAgreements,
              plotIdMap,
              tenantIdMap,
              stats
            );
          } else if (stage === "extras") {
            const incomingRemittances: AmbuaBackupV3Remittance[] = Array.isArray(
              body.remittances
            )
              ? body.remittances
              : [];
            const incomingMessages: AmbuaBackupV3Message[] = Array.isArray(
              body.messages
            )
              ? body.messages
              : [];
            await upsertRemittancesBatch(
              client,
              maps,
              incomingRemittances,
              plotIdMap,
              stats
            );
            await upsertMessagesBatch(
              client,
              maps,
              incomingMessages,
              plotIdMap,
              tenantIdMap,
              stats
            );
          } else if (stage === "finalize") {
            const summaryText =
              typeof body.summary === "string" && body.summary
                ? body.summary
                : "Completed chunked ambua-nest-v3 backup restore.";
            const totalProcessed = Number(body.recordsProcessed) || 0;
            await client.query(
              `INSERT INTO backup_logs (id, agency_id, action, format, summary, records_processed) VALUES ($1, $2, 'restore', 'ambua-nest-v3', $3, $4)`,
              [
                `log-res-${crypto.randomUUID().slice(0, 10)}`,
                maps.agencyId,
                summaryText,
                totalProcessed,
              ]
            );
          } else {
            throw new Error(`Unknown restore chunk stage: ${stage}`);
          }

          stats.durationMs = Date.now() - startedAt;
          return {
            ok: true,
            stage,
            stats,
            plotIdMap,
            tenantIdMap,
          };
        }

        const { normalized, warnings, detectedFormat } =
          normalizeAmbuaBackupInput(body);
        stats.warnings.push(...warnings);

        const maps = await loadExistingMaps(client, actor.agencyId);
        const plotIdMap: Record<string, string> = {};
        const tenantIdMap: Record<string, string> = {};

        await upsertAgency(client, maps.agencyId, normalized.agency);
        await upsertPlotsBatch(client, maps, normalized.plots, plotIdMap, stats);
        await upsertTenantsBatch(
          client,
          maps,
          normalized.tenants,
          plotIdMap,
          tenantIdMap,
          stats
        );
        await upsertPaymentsBatch(
          client,
          maps,
          normalized.payments,
          plotIdMap,
          tenantIdMap,
          stats
        );
        await upsertAgreementsBatch(
          client,
          maps,
          normalized.agreements,
          plotIdMap,
          tenantIdMap,
          stats
        );
        await upsertRemittancesBatch(
          client,
          maps,
          normalized.remittances ?? [],
          plotIdMap,
          stats
        );
        await upsertMessagesBatch(
          client,
          maps,
          normalized.messages ?? [],
          plotIdMap,
          tenantIdMap,
          stats
        );

        const totalProcessed =
          stats.plotsInserted +
          stats.plotsUpdated +
          stats.tenantsInserted +
          stats.tenantsUpdated +
          stats.paymentsInserted +
          stats.paymentsUpdated +
          stats.agreementsInserted +
          stats.agreementsUpdated +
          (stats.remittancesInserted ?? 0) +
          (stats.remittancesUpdated ?? 0);

        const summary = `Restored ${detectedFormat}: ${stats.plotsInserted} new / ${stats.plotsUpdated} merged plots, ${stats.tenantsInserted} new / ${stats.tenantsUpdated} merged tenants, ${stats.paymentsInserted} new / ${stats.paymentsUpdated} merged payments.`;

        await client.query(
          `INSERT INTO backup_logs (id, agency_id, action, format, summary, records_processed) VALUES ($1, $2, 'restore', 'ambua-nest-v3', $3, $4)`,
          [
            `log-res-${crypto.randomUUID().slice(0, 10)}`,
            maps.agencyId,
            summary,
            totalProcessed,
          ]
        );

        stats.durationMs = Date.now() - startedAt;
        return {
          ok: true,
          format: "ambua-nest-v3",
          stats,
          summary,
        };
      } finally {
        client.release();
      }
    });

    return Response.json(response);
  } catch (error) {
    console.error("[POST /api/backup/restore] Error:", error);
    return Response.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to restore ambua-nest-v3 backup",
      },
      { status: 400 }
    );
  }
}
