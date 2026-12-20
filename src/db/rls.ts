import type { PoolClient } from "pg";

/** Tenant-owned application tables. Tables without agency_id are excluded deliberately. */
export const TENANT_SCOPED_TABLES = [
  "plots", "tenants", "payments", "agreements", "vacate_notices",
  "mpesa_submissions", "bank_messages", "reminder_schedules", "reminder_runs",
  "system_notifications", "remittances", "tenant_messages", "house_inspections",
  "inspection_photos", "management_letters", "audit_logs", "whatsapp_ai_logs",
  "backup_logs", "auth_sessions", "portal_access_codes", "auth_events",
  "mpesa_ingestion_events", "agency_invites", "portal_access_links",
  "maintenance_requests", "agency_users", "pending_approvals", "whatsapp_connections",
  "whatsapp_automation", "whatsapp_opt_outs", "whatsapp_outbound_queue",
  "whatsapp_templates", "agency_receiving_accounts", "stk_push_requests",
  "landlord_payout_batches", "payment_intake_rows", "receipt_stage_events",
  "signature_vault", "esign_documents", "esign_tokens", "esign_signatures",
  "eviction_notices", "water_reminders", "whatsapp_messages", "commission_proofs",
  "landlord_agreements", "receipt_verifications", "utility_bill_periods",
  "utility_unit_bills", "utility_payment_proofs", "utility_bill_dispatches",
  "utility_token_logs",
] as const;

/** Apply idempotent RLS to tenant tables present in this installation. */
export async function rlsAndIconDdl(client: Pick<PoolClient, "query">): Promise<void> {
  // Marker exists before this function is called by the bootstrap migration flow.
  await client.query(`CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  for (const table of TENANT_SCOPED_TABLES) {
    await client.query(`DO $rls$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ambua_runtime')
         AND to_regclass('public.${table}') IS NOT NULL
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' AND column_name='agency_id') THEN
        EXECUTE 'ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY';
        EXECUTE 'ALTER TABLE public.${table} FORCE ROW LEVEL SECURITY';
        IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='${table}' AND policyname='ambua_tenant_isolation') THEN
          EXECUTE 'CREATE POLICY ambua_tenant_isolation ON public.${table} TO ambua_runtime USING (agency_id = NULLIF(current_setting(''app.current_agency_id'', true), '''')) WITH CHECK (agency_id = NULLIF(current_setting(''app.current_agency_id'', true), ''''))';
        END IF;
      END IF;
    END $rls$`);
  }
  // Plot-bound credentials and tenant sessions receive additional row checks.
  await client.query(`DO $rls$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ambua_runtime') THEN
      IF to_regclass('public.portal_access_links') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='portal_access_links' AND policyname='ambua_plot_scope') THEN
        CREATE POLICY ambua_plot_scope ON public.portal_access_links TO ambua_runtime USING (plot_id = ANY(string_to_array(current_setting('app.allowed_plot_ids', true), ','))) WITH CHECK (plot_id = ANY(string_to_array(current_setting('app.allowed_plot_ids', true), ',')));
      END IF;
      IF to_regclass('public.portal_access_codes') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='portal_access_codes' AND policyname='ambua_portal_scope') THEN
        CREATE POLICY ambua_portal_scope ON public.portal_access_codes TO ambua_runtime USING (role = current_setting('app.portal_role', true)) WITH CHECK (role = current_setting('app.portal_role', true));
      END IF;
      IF to_regclass('public.auth_sessions') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='auth_sessions' AND policyname='ambua_session_link_scope') THEN
        CREATE POLICY ambua_session_link_scope ON public.auth_sessions TO ambua_runtime USING (portal_link_id IS NULL OR portal_link_id::text = ANY(string_to_array(current_setting('app.allowed_plot_ids', true), ','))) WITH CHECK (portal_link_id IS NULL OR portal_link_id::text = ANY(string_to_array(current_setting('app.allowed_plot_ids', true), ',')));
      END IF;
    END IF;
  END $rls$`);
  await client.query(`INSERT INTO schema_meta(key,value,updated_at) VALUES ('rls_enabled','true',NOW()) ON CONFLICT(key) DO UPDATE SET value='true', updated_at=NOW()`);
}
