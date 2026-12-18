CREATE TABLE "agencies" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text DEFAULT 'ambua-nest' NOT NULL,
	"name" text DEFAULT 'Ambua Nest Realty' NOT NULL,
	"display_name" text DEFAULT 'Eldoret House Finder' NOT NULL,
	"default_commission_rate" double precision DEFAULT 5 NOT NULL,
	"currency" text DEFAULT 'KES' NOT NULL,
	"phone" text DEFAULT '+254 718 442 910' NOT NULL,
	"secondary_phone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT 'management@ambuanestrealty.co.ke' NOT NULL,
	"address" text DEFAULT 'Eldoret CBD, Uasin Gishu County, Kenya' NOT NULL,
	"paybill_number" text DEFAULT '522533' NOT NULL,
	"account_prefix" text DEFAULT 'AMBUA' NOT NULL,
	"paybill_notes" text DEFAULT 'Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name. Rent due by the 5th–10th monthly cycle.' NOT NULL,
	"receipt_thank_you_note" text DEFAULT 'Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty (Eldoret House Finder).' NOT NULL,
	"logo_url" text DEFAULT '' NOT NULL,
	"logo_scale" integer DEFAULT 100 NOT NULL,
	"stamp_mode" text DEFAULT 'generated' NOT NULL,
	"stamp_image_url" text DEFAULT '' NOT NULL,
	"stamp_title" text DEFAULT 'AMBUA NEST REALTY' NOT NULL,
	"stamp_subtitle" text DEFAULT 'ELDORET • OFFICIAL' NOT NULL,
	"stamp_footer" text DEFAULT 'PAID & VERIFIED' NOT NULL,
	"stamp_color" text DEFAULT '#064E3B' NOT NULL,
	"stamp_border_style" text DEFAULT 'double-circle' NOT NULL,
	"stamp_rotation" integer DEFAULT -8 NOT NULL,
	"stamp_opacity" double precision DEFAULT 0.88 NOT NULL,
	"stamp_position" text DEFAULT 'bottom-right' NOT NULL,
	"stamp_scale" integer DEFAULT 100 NOT NULL,
	"agent_signature_name" text DEFAULT 'Ambua Nest Managing Agent' NOT NULL,
	"agent_signature_title" text DEFAULT 'Authorized Managing Agent' NOT NULL,
	"agent_signature_url" text DEFAULT '' NOT NULL,
	"whatsapp_auto_send" boolean DEFAULT true NOT NULL,
	"plan_tier" text DEFAULT 'starter_1000' NOT NULL,
	"subscription_status" text DEFAULT 'active' NOT NULL,
	"trial_started_at" text DEFAULT '' NOT NULL,
	"trial_ends_at" text DEFAULT '' NOT NULL,
	"monthly_plan_price" double precision DEFAULT 1000 NOT NULL,
	"show_powered_by" boolean DEFAULT true NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"owner_name" text DEFAULT 'Ambua Nest Admin' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agreements" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text DEFAULT '' NOT NULL,
	"monthly_rent" double precision DEFAULT 0 NOT NULL,
	"deposit_amount" double precision DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"terms" text DEFAULT '' NOT NULL,
	"signed_at" text DEFAULT '' NOT NULL,
	"sign_token" text DEFAULT '' NOT NULL,
	"workflow_stage" text DEFAULT 'executed' NOT NULL,
	"requires_caretaker_approval" boolean DEFAULT false NOT NULL,
	"caretaker_approved_at" text DEFAULT '' NOT NULL,
	"caretaker_approved_by" text DEFAULT '' NOT NULL,
	"caretaker_notes" text DEFAULT '' NOT NULL,
	"agent_stamped_at" text DEFAULT '' NOT NULL,
	"agent_stamped_by" text DEFAULT '' NOT NULL,
	"landlord_stamped_at" text DEFAULT '' NOT NULL,
	"landlord_stamped_by" text DEFAULT '' NOT NULL,
	"landlord_stamp_label" text DEFAULT 'LANDLORD APPROVED' NOT NULL,
	"tenant_signed_at" text DEFAULT '' NOT NULL,
	"tenant_sign_method" text DEFAULT '' NOT NULL,
	"tenant_signature_name" text DEFAULT '' NOT NULL,
	"tenant_signature_data" text DEFAULT '' NOT NULL,
	"signed_file_name" text DEFAULT '' NOT NULL,
	"signed_file_url" text DEFAULT '' NOT NULL,
	"agreement_date" text DEFAULT '' NOT NULL,
	"rent_due_day" integer DEFAULT 10 NOT NULL,
	"rent_due_time" text DEFAULT '5:00 PM' NOT NULL,
	"lockout_penalty" double precision DEFAULT 1000 NOT NULL,
	"agreement_fee" double precision DEFAULT 1000 NOT NULL,
	"notice_period_days" integer DEFAULT 30 NOT NULL,
	"is_locked" boolean DEFAULT false NOT NULL,
	"locked_at" text DEFAULT '' NOT NULL,
	"locked_reason" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"version_history_json" text DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"actor_role" text DEFAULT 'admin' NOT NULL,
	"actor_name" text DEFAULT 'System' NOT NULL,
	"action" text NOT NULL,
	"entity_type" text DEFAULT 'system' NOT NULL,
	"entity_id" text DEFAULT '' NOT NULL,
	"summary" text NOT NULL,
	"metadata_json" text DEFAULT '{}' NOT NULL,
	"actor_portal" text DEFAULT 'admin' NOT NULL,
	"actor_scope" text DEFAULT '' NOT NULL,
	"before_json" text DEFAULT '' NOT NULL,
	"after_json" text DEFAULT '' NOT NULL,
	"ip_hash" text DEFAULT '' NOT NULL,
	"user_agent" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_events" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT '' NOT NULL,
	"role" text DEFAULT '' NOT NULL,
	"event" text NOT NULL,
	"actor_name" text DEFAULT '' NOT NULL,
	"scope_label" text DEFAULT '' NOT NULL,
	"outcome" text DEFAULT 'success' NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"ip_hash" text DEFAULT '' NOT NULL,
	"user_agent" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"role" text DEFAULT 'admin' NOT NULL,
	"agency_id" text NOT NULL,
	"landlord_name" text DEFAULT '' NOT NULL,
	"caretaker_name" text DEFAULT '' NOT NULL,
	"tenant_id" text DEFAULT '' NOT NULL,
	"actor_name" text DEFAULT '' NOT NULL,
	"user_agent" text DEFAULT '' NOT NULL,
	"ip_hash" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"action" text NOT NULL,
	"format" text DEFAULT 'ambua-nest-v3' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"records_processed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text DEFAULT '' NOT NULL,
	"landlord_name" text DEFAULT 'Benedict Nyatangi' NOT NULL,
	"billing_period" text DEFAULT '' NOT NULL,
	"bank_name" text DEFAULT '' NOT NULL,
	"raw_message" text NOT NULL,
	"message_hash" text DEFAULT '' NOT NULL,
	"extracted_amount" double precision DEFAULT 0 NOT NULL,
	"extracted_ref" text DEFAULT '' NOT NULL,
	"extracted_date" text DEFAULT '' NOT NULL,
	"extracted_sender" text DEFAULT '' NOT NULL,
	"match_status" text DEFAULT 'unmatched' NOT NULL,
	"matched_payment_id" text DEFAULT '' NOT NULL,
	"matched_tenant_id" text DEFAULT '' NOT NULL,
	"matched_summary" text DEFAULT '' NOT NULL,
	"caretaker_notified" boolean DEFAULT true NOT NULL,
	"agent_notified" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_inspections" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"agreement_id" text DEFAULT '' NOT NULL,
	"move_in_notes" text DEFAULT '' NOT NULL,
	"move_in_signed_at" text DEFAULT '' NOT NULL,
	"move_in_signed_by" text DEFAULT '' NOT NULL,
	"move_in_locked" boolean DEFAULT false NOT NULL,
	"move_in_locked_at" text DEFAULT '' NOT NULL,
	"move_out_notes" text DEFAULT '' NOT NULL,
	"move_out_signed_at" text DEFAULT '' NOT NULL,
	"move_out_signed_by" text DEFAULT '' NOT NULL,
	"move_out_locked" boolean DEFAULT false NOT NULL,
	"move_out_locked_at" text DEFAULT '' NOT NULL,
	"comparison_summary" text DEFAULT '' NOT NULL,
	"damage_deduction_estimate" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspection_photos" (
	"id" text PRIMARY KEY NOT NULL,
	"inspection_id" text NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"agreement_id" text DEFAULT '' NOT NULL,
	"phase" text DEFAULT 'move_in' NOT NULL,
	"area_label" text NOT NULL,
	"photo_url" text NOT NULL,
	"file_name" text DEFAULT '' NOT NULL,
	"condition_status" text DEFAULT 'good' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"uploaded_by_role" text DEFAULT 'admin' NOT NULL,
	"uploaded_by_name" text DEFAULT '' NOT NULL,
	"is_locked" boolean DEFAULT false NOT NULL,
	"locked_at" text DEFAULT '' NOT NULL,
	"captured_at" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "management_letters" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text DEFAULT '' NOT NULL,
	"landlord_name" text NOT NULL,
	"landlord_phone" text DEFAULT '' NOT NULL,
	"landlord_email" text DEFAULT '' NOT NULL,
	"property_name" text NOT NULL,
	"property_location" text DEFAULT '' NOT NULL,
	"unit_count" integer DEFAULT 0 NOT NULL,
	"commission_rate" double precision DEFAULT 5 NOT NULL,
	"custom_terms" text DEFAULT '' NOT NULL,
	"letter_subject" text NOT NULL,
	"letter_body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"sent_channel" text DEFAULT '' NOT NULL,
	"sent_at" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mpesa_ingestion_events" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"source" text DEFAULT 'paste' NOT NULL,
	"mpesa_receipt_number" text DEFAULT '' NOT NULL,
	"fallback_hash" text DEFAULT '' NOT NULL,
	"raw_message" text DEFAULT '' NOT NULL,
	"amount" double precision DEFAULT 0 NOT NULL,
	"sender_phone" text DEFAULT '' NOT NULL,
	"sender_name" text DEFAULT '' NOT NULL,
	"account_reference" text DEFAULT '' NOT NULL,
	"billing_period" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'needs_review' NOT NULL,
	"match_strategy" text DEFAULT 'none' NOT NULL,
	"match_confidence" integer DEFAULT 0 NOT NULL,
	"review_reasons" text DEFAULT '[]' NOT NULL,
	"tenant_id" text DEFAULT '' NOT NULL,
	"plot_id" text DEFAULT '' NOT NULL,
	"submission_id" text DEFAULT '' NOT NULL,
	"payment_id" text DEFAULT '' NOT NULL,
	"reviewed_by" text DEFAULT '' NOT NULL,
	"reviewed_at" text DEFAULT '' NOT NULL,
	"review_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mpesa_submissions" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"submitted_by_role" text DEFAULT 'caretaker' NOT NULL,
	"submitted_by_name" text DEFAULT 'Caretaker' NOT NULL,
	"raw_message" text NOT NULL,
	"message_hash" text NOT NULL,
	"mpesa_code" text DEFAULT '' NOT NULL,
	"parsed_amount" double precision DEFAULT 0 NOT NULL,
	"parsed_sender" text DEFAULT '' NOT NULL,
	"parsed_date" text DEFAULT '' NOT NULL,
	"billing_period" text NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"reviewed_by" text DEFAULT '' NOT NULL,
	"reviewed_at" text DEFAULT '' NOT NULL,
	"rejection_reason" text DEFAULT '' NOT NULL,
	"payment_id" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"amount" double precision NOT NULL,
	"mpesa_code" text DEFAULT '' NOT NULL,
	"raw_message_hash" text DEFAULT '' NOT NULL,
	"payment_method" text DEFAULT 'M-Pesa' NOT NULL,
	"payment_date" text NOT NULL,
	"billing_period" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"bank_verified" boolean DEFAULT false NOT NULL,
	"bank_verified_at" text DEFAULT '' NOT NULL,
	"whatsapp_receipt_status" text DEFAULT 'manual_ready' NOT NULL,
	"whatsapp_receipt_sent_at" text DEFAULT '' NOT NULL,
	"whatsapp_receipt_error" text DEFAULT '' NOT NULL,
	"whatsapp_receipt_message_id" text DEFAULT '' NOT NULL,
	"ingestion_event_id" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plots" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"name" text NOT NULL,
	"code" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"landlord_name" text DEFAULT 'Benedict Nyatangi' NOT NULL,
	"landlord_phone" text DEFAULT '' NOT NULL,
	"caretaker_name" text DEFAULT '' NOT NULL,
	"caretaker_phone" text DEFAULT '' NOT NULL,
	"commission_rate" double precision DEFAULT 5 NOT NULL,
	"total_units" integer DEFAULT 0 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_access_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"role" text DEFAULT 'tenant' NOT NULL,
	"code_hash" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"landlord_name" text DEFAULT '' NOT NULL,
	"caretaker_name" text DEFAULT '' NOT NULL,
	"tenant_id" text DEFAULT '' NOT NULL,
	"created_by" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"use_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminder_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"billing_period" text NOT NULL,
	"schedule_slot" text DEFAULT 'manual' NOT NULL,
	"trigger_mode" text DEFAULT 'manual' NOT NULL,
	"tenants_evaluated" integer DEFAULT 0 NOT NULL,
	"tenants_due" integer DEFAULT 0 NOT NULL,
	"tenants_skipped_paid" integer DEFAULT 0 NOT NULL,
	"messages_logged" integer DEFAULT 0 NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminder_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"send_last_day" boolean DEFAULT true NOT NULL,
	"send_day_5" boolean DEFAULT true NOT NULL,
	"send_day_10" boolean DEFAULT true NOT NULL,
	"stop_when_paid" boolean DEFAULT true NOT NULL,
	"default_channel" text DEFAULT 'whatsapp' NOT NULL,
	"template_last_day" text DEFAULT 'Hello {{tenantName}}, gentle end-of-month reminder from {{agencyName}}: rent for {{period}} ({{plotName}}, Unit {{unit}}) of {{amountDue}} is due. Pay via M-Pesa Paybill {{paybill}}, Account {{account}}.' NOT NULL,
	"template_day_5" text DEFAULT 'Hello {{tenantName}}, 5th-of-the-month rent reminder from {{agencyName}}: your balance for {{period}} ({{plotName}}, Unit {{unit}}) is {{amountDue}}. Kindly clear via Paybill {{paybill}} (Account {{account}}).' NOT NULL,
	"template_day_10" text DEFAULT 'Hello {{tenantName}}, final 10th-of-the-month rent reminder from {{agencyName}}: {{amountDue}} remains unpaid for {{period}} ({{plotName}}, Unit {{unit}}). Please settle urgently via Paybill {{paybill}} (Account {{account}}).' NOT NULL,
	"last_run_at" text DEFAULT '' NOT NULL,
	"last_run_slot" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remittances" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"plot_id" text NOT NULL,
	"landlord_name" text DEFAULT 'Benedict Nyatangi' NOT NULL,
	"billing_period" text NOT NULL,
	"gross_collected" double precision DEFAULT 0 NOT NULL,
	"commission_rate" double precision DEFAULT 5 NOT NULL,
	"commission_amount" double precision DEFAULT 0 NOT NULL,
	"net_remitted" double precision DEFAULT 0 NOT NULL,
	"remittance_date" text NOT NULL,
	"reference_code" text DEFAULT '' NOT NULL,
	"payment_method" text DEFAULT 'Bank Transfer' NOT NULL,
	"status" text DEFAULT 'remitted' NOT NULL,
	"stamp_label" text DEFAULT 'COLLECTED & REMITTED TO LANDLORD' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"recipient_role" text DEFAULT 'agent' NOT NULL,
	"category" text DEFAULT 'bank_verification' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"related_id" text DEFAULT '' NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"message_type" text DEFAULT 'reminder' NOT NULL,
	"channel" text DEFAULT 'whatsapp' NOT NULL,
	"billing_period" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"recipient_phone" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"plot_id" text NOT NULL,
	"unit_number" text NOT NULL,
	"full_name" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"id_number" text DEFAULT '' NOT NULL,
	"monthly_rent" double precision DEFAULT 0 NOT NULL,
	"deposit_amount" double precision DEFAULT 0 NOT NULL,
	"arrears_brought_forward" double precision DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"lockout_active" boolean DEFAULT false NOT NULL,
	"lockout_penalty_due" double precision DEFAULT 0 NOT NULL,
	"agreement_fee_paid" boolean DEFAULT false NOT NULL,
	"move_in_date" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vacate_notices" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"plot_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"sign_token" text NOT NULL,
	"notice_date" text NOT NULL,
	"vacate_date" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"deposit_notes" text DEFAULT '' NOT NULL,
	"arrears_snapshot" double precision DEFAULT 0 NOT NULL,
	"notice_body" text DEFAULT '' NOT NULL,
	"initiated_by" text DEFAULT 'tenant' NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"caretaker_dispatched_at" text DEFAULT '' NOT NULL,
	"caretaker_name" text DEFAULT '' NOT NULL,
	"tenant_signed_at" text DEFAULT '' NOT NULL,
	"tenant_signature_name" text DEFAULT '' NOT NULL,
	"tenant_signature_data" text DEFAULT '' NOT NULL,
	"signed_file_name" text DEFAULT '' NOT NULL,
	"signed_file_url" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_ai_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"sender_phone" text DEFAULT '' NOT NULL,
	"verified_role" text DEFAULT 'guest' NOT NULL,
	"verified_actor_name" text DEFAULT 'Guest' NOT NULL,
	"scope_summary" text DEFAULT '' NOT NULL,
	"inbound_message" text NOT NULL,
	"ai_reply" text NOT NULL,
	"intent" text DEFAULT 'general' NOT NULL,
	"handoff_required" boolean DEFAULT false NOT NULL,
	"privacy_blocked" boolean DEFAULT false NOT NULL,
	"channel" text DEFAULT 'simulator' NOT NULL,
	"provider" text DEFAULT 'rule_engine' NOT NULL,
	"whatsapp_message_id" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text DEFAULT 'ambua-nest-agency' NOT NULL,
	"direction" text DEFAULT 'outbound' NOT NULL,
	"wa_message_id" text DEFAULT '' NOT NULL,
	"related_type" text DEFAULT '' NOT NULL,
	"related_id" text DEFAULT '' NOT NULL,
	"recipient_phone" text DEFAULT '' NOT NULL,
	"template_name" text DEFAULT '' NOT NULL,
	"body_preview" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text DEFAULT '' NOT NULL,
	"provider" text DEFAULT 'cloud' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_messages" ADD CONSTRAINT "bank_messages_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inspections" ADD CONSTRAINT "house_inspections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inspections" ADD CONSTRAINT "house_inspections_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_inspections" ADD CONSTRAINT "house_inspections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_photos" ADD CONSTRAINT "inspection_photos_inspection_id_house_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."house_inspections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_photos" ADD CONSTRAINT "inspection_photos_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_photos" ADD CONSTRAINT "inspection_photos_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspection_photos" ADD CONSTRAINT "inspection_photos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "management_letters" ADD CONSTRAINT "management_letters_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mpesa_submissions" ADD CONSTRAINT "mpesa_submissions_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mpesa_submissions" ADD CONSTRAINT "mpesa_submissions_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mpesa_submissions" ADD CONSTRAINT "mpesa_submissions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plots" ADD CONSTRAINT "plots_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_runs" ADD CONSTRAINT "reminder_runs_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_schedules" ADD CONSTRAINT "reminder_schedules_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remittances" ADD CONSTRAINT "remittances_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_notifications" ADD CONSTRAINT "system_notifications_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_messages" ADD CONSTRAINT "tenant_messages_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_messages" ADD CONSTRAINT "tenant_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vacate_notices" ADD CONSTRAINT "vacate_notices_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vacate_notices" ADD CONSTRAINT "vacate_notices_plot_id_plots_id_fk" FOREIGN KEY ("plot_id") REFERENCES "public"."plots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vacate_notices" ADD CONSTRAINT "vacate_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_logs" ADD CONSTRAINT "whatsapp_ai_logs_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_agreements_plot_id" ON "agreements" USING btree ("plot_id");--> statement-breakpoint
CREATE INDEX "idx_agreements_tenant_id" ON "agreements" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_agreements_sign_token" ON "agreements" USING btree ("sign_token");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_agency" ON "audit_logs" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_entity" ON "audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_action" ON "audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_created" ON "audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_auth_events_agency" ON "auth_events" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_auth_events_event" ON "auth_events" USING btree ("event");--> statement-breakpoint
CREATE INDEX "idx_auth_events_created" ON "auth_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_auth_sessions_token_hash" ON "auth_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_auth_sessions_agency" ON "auth_sessions" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_auth_sessions_role" ON "auth_sessions" USING btree ("role");--> statement-breakpoint
CREATE INDEX "idx_auth_sessions_expires" ON "auth_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_backup_logs_agency" ON "backup_logs" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_bank_messages_agency" ON "bank_messages" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_bank_messages_hash" ON "bank_messages" USING btree ("message_hash");--> statement-breakpoint
CREATE INDEX "idx_house_inspections_agency_id" ON "house_inspections" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_house_inspections_tenant_id" ON "house_inspections" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_house_inspections_agreement_id" ON "house_inspections" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "idx_inspection_photos_inspection_id" ON "inspection_photos" USING btree ("inspection_id");--> statement-breakpoint
CREATE INDEX "idx_inspection_photos_tenant_id" ON "inspection_photos" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_inspection_photos_phase" ON "inspection_photos" USING btree ("phase");--> statement-breakpoint
CREATE INDEX "idx_mgmt_letters_agency" ON "management_letters" USING btree ("agency_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_mpesa_ing_agency_receipt" ON "mpesa_ingestion_events" USING btree ("agency_id","mpesa_receipt_number") WHERE "mpesa_ingestion_events"."mpesa_receipt_number" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_mpesa_ing_agency_hash" ON "mpesa_ingestion_events" USING btree ("agency_id","fallback_hash") WHERE "mpesa_ingestion_events"."fallback_hash" <> '';--> statement-breakpoint
CREATE INDEX "idx_mpesa_ing_agency_status" ON "mpesa_ingestion_events" USING btree ("agency_id","status");--> statement-breakpoint
CREATE INDEX "idx_mpesa_ing_tenant" ON "mpesa_ingestion_events" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_mpesa_ing_created" ON "mpesa_ingestion_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_mpesa_sub_agency" ON "mpesa_submissions" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_mpesa_sub_code" ON "mpesa_submissions" USING btree ("mpesa_code");--> statement-breakpoint
CREATE INDEX "idx_mpesa_sub_hash" ON "mpesa_submissions" USING btree ("message_hash");--> statement-breakpoint
CREATE INDEX "idx_mpesa_sub_status" ON "mpesa_submissions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_payments_agency_id" ON "payments" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_payments_plot_id" ON "payments" USING btree ("plot_id");--> statement-breakpoint
CREATE INDEX "idx_payments_tenant_id" ON "payments" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_payments_billing_period" ON "payments" USING btree ("billing_period");--> statement-breakpoint
CREATE INDEX "idx_payments_mpesa_code" ON "payments" USING btree ("mpesa_code");--> statement-breakpoint
CREATE INDEX "idx_payments_msg_hash" ON "payments" USING btree ("raw_message_hash");--> statement-breakpoint
CREATE INDEX "idx_plots_agency_id" ON "plots" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_plots_name" ON "plots" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_portal_codes_hash" ON "portal_access_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "idx_portal_codes_agency" ON "portal_access_codes" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_portal_codes_role" ON "portal_access_codes" USING btree ("role");--> statement-breakpoint
CREATE INDEX "idx_reminder_runs_agency" ON "reminder_runs" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_remittances_plot_id" ON "remittances" USING btree ("plot_id");--> statement-breakpoint
CREATE INDEX "idx_remittances_period" ON "remittances" USING btree ("billing_period");--> statement-breakpoint
CREATE INDEX "idx_sys_notif_agency" ON "system_notifications" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_sys_notif_role" ON "system_notifications" USING btree ("recipient_role");--> statement-breakpoint
CREATE INDEX "idx_tenant_messages_tenant_id" ON "tenant_messages" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_tenant_messages_plot_id" ON "tenant_messages" USING btree ("plot_id");--> statement-breakpoint
CREATE INDEX "idx_tenants_agency_id" ON "tenants" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_tenants_plot_id" ON "tenants" USING btree ("plot_id");--> statement-breakpoint
CREATE INDEX "idx_tenants_status" ON "tenants" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_vacate_notices_agency_id" ON "vacate_notices" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_vacate_notices_tenant_id" ON "vacate_notices" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_vacate_notices_sign_token" ON "vacate_notices" USING btree ("sign_token");--> statement-breakpoint
CREATE INDEX "idx_wa_ai_logs_agency" ON "whatsapp_ai_logs" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "idx_wa_ai_logs_role" ON "whatsapp_ai_logs" USING btree ("verified_role");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_wa_msg_agency_message" ON "whatsapp_messages" USING btree ("agency_id","wa_message_id") WHERE "whatsapp_messages"."wa_message_id" <> '';--> statement-breakpoint
CREATE INDEX "idx_wa_msg_agency_status" ON "whatsapp_messages" USING btree ("agency_id","status");--> statement-breakpoint
CREATE INDEX "idx_wa_msg_related" ON "whatsapp_messages" USING btree ("related_type","related_id");--> statement-breakpoint
CREATE INDEX "idx_wa_msg_created" ON "whatsapp_messages" USING btree ("created_at");