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
  /**
   * Machine-readable outcome for a non-blocking Graph failure (for example
   * `templates_unavailable_for_account_id`). Absent on a clean success or a
   * real error.
   */
  status?: string;
  /** Alias of `synced` used by the sync contract/UI. */
  syncedCount?: number;
  /** Operator-facing warning shown instead of an error banner. */
  warning?: string;
  /** TRUE when the request completed without blocking the settings card. */
  nonBlocking?: boolean;
  /** The account id the sync attempted (support context, never a secret). */
  wabaId?: string;
  /** The phone number id the connection actually sends from. */
  phoneNumberId?: string;
  /** Manual template names kept locally after the fallback. */
  preservedTemplates?: string[];
}

/**
 * Meta `(#100)` shape returned when the stored account id is not a WhatsApp
 * Business Account node that exposes `message_templates`, e.g. a stale or
 * different id was saved in the connection/channel row.
 */
function isMessageTemplatesFieldMissing(payload: GraphResponse): boolean {
  const error = payload.error;
  const code = Number(error?.code ?? 0);
  const message = error?.message ?? "";
  return code === 100 && /nonexisting field\s*\(message_templates\)/i.test(message);
}

/**
 * Template names the operator configures by hand in WhatsApp Manager. When the
 * stored account id cannot expose `message_templates`, these are still kept in
 * the local mirror so the settings card and the queue's template status keep
 * working off the names the business actually approved.
 */
const MANUAL_TEMPLATE_FALLBACKS: ReadonlyArray<{
  name: string;
  category: TemplateCategory;
  note: string;
}> = [
  {
    name: "scout_login_otp",
    category: "AUTHENTICATION",
    note: "Manually configured Scout login OTP template; preserved when Meta cannot list templates.",
  },
  {
    name: "viewing_booking_alert",
    category: "UTILITY",
    note: "Manually configured viewing booking alert; preserved when Meta cannot list templates.",
  },
];

/**
 * Keeps the manually configured template names present in PostgreSQL.
 *
 * Existing rows are never overwritten — a previously synced approval status is
 * more truthful than the `unknown` we would insert — so only missing names are
 * added. A failure here is logged and swallowed: the non-blocking response is
 * still returned, because losing the local mirror must not turn a configuration
 * warning into a hard error.
 */
async function preserveManualTemplates(agencyId: string): Promise<string[]> {
  const now = new Date();
  const preserved: string[] = [];
  for (const fallback of MANUAL_TEMPLATE_FALLBACKS) {
    try {
      /**
       * `id` is the table's global primary key, so it must be agency-scoped:
       * the sync's name-derived id would collide with another workspace's row
       * for the same template name. The `(agency_id, name, language_code)`
       * unique index still guarantees one row per agency.
       */
      const id = `wat-${agencyId}-${fallback.name}-en`
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 120);
      await db
        .insert(whatsappTemplates)
        .values({
          id,
          agencyId,
          name: fallback.name,
          languageCode: "en",
          category: fallback.category,
          status: "unknown",
          note: fallback.note,
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
      preserved.push(fallback.name);
    } catch (error) {
      console.error("[whatsapp-templates] could not preserve a manual template", {
        agencyId,
        name: fallback.name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return preserved;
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
    if (!response.ok || payload.error) {
      const described = describeGraphFailure({
        context: "WhatsApp template sync",
        httpStatus: response.status,
        json: payload,
        to: "",
      });
      // Exact Meta payload for support/debugging. It never contains the token:
      // Graph echoes the response body, not the Authorization header.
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
        graphPayload: payload,
      });

      /**
       * Meta `(#100)` "nonexisting field (message_templates)" means the stored
       * account id is not a WhatsApp Business Account node that exposes
       * templates (a stale/other id was saved). That is a configuration
       * problem, not a delivery failure: the phone number id and the stored
       * encrypted token still work for saving the connection, outbound sending
       * and webhooks. So the sync must not fail the whole settings card with a
       * hard 400/500 error banner. Keep the manually configured template names
       * locally and tell the operator to verify them in WhatsApp Manager.
       */
      if (isMessageTemplatesFieldMissing(payload)) {
        const preservedTemplates = await preserveManualTemplates(input.agencyId);
        console.warn("[whatsapp-templates] templates unavailable for account id", {
          agencyId: input.agencyId,
          apiVersion: config.apiVersion,
          tokenSource,
          wabaId,
          phoneNumberId: config.phoneNumberId,
          tokenFingerprint: tokenId,
          preservedTemplates,
        });
        try {
          await writeAuditLog({
            agencyId: input.agencyId,
            actorRole: "admin",
            actorName: input.actorName,
            action: "whatsapp.templates_unavailable",
            entityType: "whatsapp_templates",
            entityId: input.agencyId,
            summary: `${input.actorName} attempted a template sync, but Meta did not expose message_templates on account ${wabaId}.`,
            metadata: {
              wabaId,
              phoneNumberId: config.phoneNumberId,
              tokenSource,
              tokenFingerprint: tokenId,
              preservedTemplates,
            },
          });
        } catch (error) {
          // The warning is the point; an audit-write failure must not turn it
          // into the hard 500 this path exists to avoid.
          console.error("[whatsapp-templates] unavailable-sync audit failed", {
            agencyId: input.agencyId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
        return {
          ok: true,
          nonBlocking: true,
          status: "templates_unavailable_for_account_id",
          synced: 0,
          syncedCount: 0,
          error: "",
          warning:
            "Meta did not expose message_templates on the stored account ID; verify template names manually in WhatsApp Manager.",
          httpStatus: described.httpStatus,
          graphCode: described.errorCode,
          fbtraceId: described.fbtraceId,
          tokenSource,
          tokenWarning,
          wabaId,
          phoneNumberId: config.phoneNumberId,
          preservedTemplates,
        };
      }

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
