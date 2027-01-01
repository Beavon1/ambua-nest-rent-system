/**
 * Per-agency WhatsApp message templates.
 *
 * Meta requires an approved template to message someone outside the 24-hour
 * window (receipts, reminders, notices). Each agency's templates live on its own
 * WABA, so the local mirror is keyed by `(agency_id, name, language_code)` and
 * is refreshed only from that agency's own connection.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappTemplates } from "@/db/schema";
import { resolveWhatsAppConfig } from "./whatsapp-connection";
import {
  accessTokenFingerprint,
  auditAccessToken,
  normalizeAccessToken,
} from "./whatsapp-access-token";
import { describeGraphFailure } from "./whatsapp-send";
import { writeAuditLog } from "./audit";

export type TemplateCategory = "UTILITY" | "MARKETING" | "AUTHENTICATION";
export type TemplateState = "approved" | "pending" | "rejected" | "paused" | "unknown";

export interface TemplateView {
  id: string;
  name: string;
  languageCode: string;
  category: TemplateCategory;
  status: TemplateState;
  lastSyncedAt: string;
}

export function normalizeTemplateState(raw: string | null | undefined): TemplateState {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "approved" || value === "pending" || value === "rejected" || value === "paused") {
    return value;
  }
  return "unknown";
}

function normalizeCategory(raw: string | null | undefined): TemplateCategory {
  const value = (raw ?? "").trim().toUpperCase();
  if (value === "MARKETING" || value === "AUTHENTICATION") return value;
  return "UTILITY";
}

export async function listTemplates(agencyId: string): Promise<TemplateView[]> {
  const rows = await db
    .select()
    .from(whatsappTemplates)
    .where(eq(whatsappTemplates.agencyId, agencyId))
    .orderBy(asc(whatsappTemplates.name), asc(whatsappTemplates.languageCode));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    languageCode: row.languageCode,
    category: normalizeCategory(row.category),
    status: normalizeTemplateState(row.status),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : "",
  }));
}

interface GraphTemplate {
  name?: string;
  status?: string;
  category?: string;
  language?: string;
}

interface GraphResponse {
  data?: GraphTemplate[];
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
    fbtrace_id?: string;
  };
}

export interface TemplateSyncResult {
  ok: boolean;
  synced: number;
  error: string;
  code?: string;
  /** Graph failure detail (HTTP status, Meta error code, fbtrace_id). */
  httpStatus?: number;
  graphCode?: number;
  fbtraceId?: string;
  /**
   * Which store supplied the token: `channel` (migration 0037), `legacy`
   * (`whatsapp_connections`) or `platform` (deployment env). Returned so the
   * settings card can show the operator which credential is actually used.
   */
  tokenSource?: string;
  /** Log-safe token diagnosis; `""` when the value looks like a real token. */
  tokenWarning?: string;
}

/**
 * Pulls the template list from the agency's own WABA and mirrors it locally.
 * Never throws: the settings card shows the error text instead.
 */
export async function syncTemplates(input: {
  agencyId: string;
  actorName: string;
}): Promise<TemplateSyncResult> {
  const config = await resolveWhatsAppConfig(input.agencyId);
  if (!config.configured || config.source !== "agency") {
    return {
      ok: false,
      synced: 0,
      error:
        config.reason ||
        "Connect this agency's own WhatsApp Business number before syncing templates.",
      code: "NOT_CONNECTED",
    };
  }

  // The WABA must come from the same source as the token (see
  // `resolveWhatsAppConfig`): the connected channel row first, and the legacy
  // connection only when the legacy connection supplied the token. A stale
  // legacy WABA is never paired with a channel token.
  const wabaId = (config.wabaId ?? "").trim();
  if (!wabaId) {
    return {
      ok: false,
      synced: 0,
      error: "Add the WhatsApp Business Account (WABA) id before syncing templates.",
      code: "NO_WABA",
    };
  }

  // Already normalised by the resolver (no `Bearer ` prefix, quotes or
  // whitespace) and the version is a validated `vNN.N`.
  const accessToken = normalizeAccessToken(config.accessToken);
  const tokenId = accessTokenFingerprint(accessToken);
  const tokenAudit = auditAccessToken(accessToken, "sync");
  const tokenSource = config.tokenSource;
  const tokenWarning = tokenAudit.warning;

  /**
   * One line that answers the three questions support actually asks: which
   * store supplied the token (channel vs legacy vs platform), which WABA/phone
   * it is being used against, and which token (fingerprint + length + shape).
   * The token itself is never logged.
   */
  console.info("[whatsapp-templates] sync starting", {
    agencyId: input.agencyId,
    tokenSource,
    channelId: config.channelId || null,
    connectionId: config.connectionId || null,
    phoneNumberId: config.phoneNumberId,
    wabaId,
    apiVersion: config.apiVersion,
    tokenFingerprint: tokenId,
    tokenLength: tokenAudit.length,
    tokenShape: tokenAudit.shape,
    tokenWarning: tokenWarning || null,
  });

  let payload: GraphResponse = {};
  try {
    const url =
      `https://graph.facebook.com/${config.apiVersion}/${encodeURIComponent(wabaId)}` +
      `/message_templates?fields=name,status,category,language&limit=200`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    payload = (await response.json().catch(() => ({}))) as GraphResponse;
    if (!response.ok) {
      const described = describeGraphFailure({
        context: "WhatsApp template sync",
        httpStatus: response.status,
        json: payload,
        to: "",
      });
      // Exact Meta payload for support/debugging. It never contains the token.
      console.error("[whatsapp-templates] sync rejected by Graph", {
        httpStatus: response.status,
        apiVersion: config.apiVersion,
        tokenSource,
        wabaId,
        channelId: config.channelId || null,
        connectionId: config.connectionId || null,
        phoneNumberId: config.phoneNumberId,
        tokenFingerprint: tokenId,
        tokenLength: tokenAudit.length,
        tokenShape: tokenAudit.shape,
        tokenWarning: tokenWarning || null,
        graphError: payload.error ?? null,
      });
      // Read-only: a failed sync never touches the connection status, lastError
      // or the connected-channel banner.
      return {
        ok: false,
        synced: 0,
        error: described.error,
        code: "GRAPH_ERROR",
        httpStatus: described.httpStatus,
        graphCode: described.errorCode,
        fbtraceId: described.fbtraceId,
        tokenSource,
        tokenWarning,
      };
    }
  } catch (error) {
    console.error("[whatsapp-templates] sync network failure", {
      apiVersion: config.apiVersion,
      tokenSource,
      wabaId,
      channelId: config.channelId || null,
      connectionId: config.connectionId || null,
      tokenFingerprint: tokenId,
      tokenShape: tokenAudit.shape,
      tokenWarning: tokenWarning || null,
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      synced: 0,
      error:
        error instanceof Error
          ? error.message
          : "Could not reach the WhatsApp Graph API.",
      code: "NETWORK",
      tokenSource,
      tokenWarning,
    };
  }

  const templates = Array.isArray(payload.data) ? payload.data : [];
  const now = new Date();
  let synced = 0;

  for (const template of templates) {
    const name = (template.name ?? "").trim();
    if (!name) continue;
    const languageCode = (template.language ?? "en").trim() || "en";
    const status = normalizeTemplateState(template.status);
    const category = normalizeCategory(template.category);
    try {
      await db
        .insert(whatsappTemplates)
        .values({
          id: `wat-${name.slice(0, 24)}-${languageCode}`.replace(/[^a-zA-Z0-9_-]/g, ""),
          agencyId: input.agencyId,
          name,
          languageCode,
          category,
          status,
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            whatsappTemplates.agencyId,
            whatsappTemplates.name,
            whatsappTemplates.languageCode,
          ],
          set: { category, status, lastSyncedAt: now, updatedAt: now },
        });
      synced += 1;
    } catch (error) {
      console.error("[whatsapp-templates] upsert failed:", error);
    }
  }

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "admin",
    actorName: input.actorName,
    action: "whatsapp.templates_synced",
    entityType: "whatsapp_templates",
    entityId: input.agencyId,
    summary: `${input.actorName} synced ${synced} WhatsApp template(s).`,
    metadata: {
      tokenSource,
      wabaId,
      tokenFingerprint: tokenId,
      tokenShape: tokenAudit.shape,
    },
  });

  console.info("[whatsapp-templates] sync complete", {
    agencyId: input.agencyId,
    tokenSource,
    wabaId,
    synced,
    tokenFingerprint: tokenId,
  });

  return { ok: true, synced, error: "", tokenSource, tokenWarning };
}

/** True when this agency has at least one approved template for `name`. */
export async function hasApprovedTemplate(
  agencyId: string,
  name: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: whatsappTemplates.id })
    .from(whatsappTemplates)
    .where(
      and(
        eq(whatsappTemplates.agencyId, agencyId),
        eq(whatsappTemplates.name, name),
        eq(whatsappTemplates.status, "approved")
      )
    )
    .limit(1);
  return Boolean(row);
}
