import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  doublePrecision,
  integer,
  boolean,
  timestamp,
  date,
  numeric,
  index,
  uniqueIndex,
  jsonb,
} from "drizzle-orm/pg-core";

export const agencies = pgTable("agencies", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().default("ambua-nest"),
  name: text("name").notNull().default("Ambua Nest Realty"),
  displayName: text("display_name").notNull().default("Ambua Nest Realty"),
  /** SHA-256 of the canonical 254XXXXXXXXX owner phone (PII-safe C2B lookup). */
  ownerPhoneHash: text("owner_phone_hash").notNull().default(""),
  defaultCommissionRate: doublePrecision("default_commission_rate")
    .notNull()
    .default(5),
  currency: text("currency").notNull().default("KES"),
  phone: text("phone").notNull().default("+254 718 442 910"),
  secondaryPhone: text("secondary_phone").notNull().default(""),
  email: text("email").notNull().default("management@ambuanestrealty.co.ke"),
  address: text("address")
    .notNull()
    .default("Eldoret CBD, Uasin Gishu County, Kenya"),
  paybillNumber: text("paybill_number").notNull().default("522533"),
  accountPrefix: text("account_prefix").notNull().default("AMBUA"),
  paybillNotes: text("paybill_notes")
    .notNull()
    .default(
      "Pay via M-Pesa Paybill 522533 · Account: Unit Number / Tenant Name. Rent due by the 5th–10th monthly cycle."
    ),
  receiptThankYouNote: text("receipt_thank_you_note")
    .notNull()
    .default(
      "Thank you for your timely rent payment! We appreciate you as a valued tenant of Ambua Nest Realty."
    ),
  // Agency / Mbwana Logo
  logoUrl: text("logo_url").notNull().default(""),
  logoScale: integer("logo_scale").notNull().default(100),
  // Official Mbwana Stamp
  stampMode: text("stamp_mode").notNull().default("generated"),
  stampImageUrl: text("stamp_image_url").notNull().default(""),
  stampTitle: text("stamp_title").notNull().default("AMBUA NEST REALTY"),
  stampSubtitle: text("stamp_subtitle").notNull().default("ELDORET • OFFICIAL"),
  stampFooter: text("stamp_footer").notNull().default("PAID & VERIFIED"),
  stampColor: text("stamp_color").notNull().default("#0F3D2E"),
  stampBorderStyle: text("stamp_border_style")
    .notNull()
    .default("double-circle"),
  stampRotation: integer("stamp_rotation").notNull().default(-8),
  stampOpacity: doublePrecision("stamp_opacity").notNull().default(0.88),
  stampPosition: text("stamp_position").notNull().default("bottom-right"),
  stampScale: integer("stamp_scale").notNull().default(100),
  // Automated Agent Signature & WhatsApp Auto-Receipt Defaults
  agentSignatureName: text("agent_signature_name")
    .notNull()
    .default("Ambua Nest Managing Agent"),
  agentSignatureTitle: text("agent_signature_title")
    .notNull()
    .default("Authorized Managing Agent"),
  agentSignatureUrl: text("agent_signature_url").notNull().default(""),
  whatsappAutoSend: boolean("whatsapp_auto_send").notNull().default(true),
  /**
   * Receipt approval stamp. When TRUE every A4 / 80mm receipt prints
   * `Approved by <reviewer>` beneath the approval trail. Defaults to FALSE so
   * tenants receive a clean rent slip until the agency opts in.
   */
  showApprovalStampOnReceipts: boolean("show_approval_stamp_on_receipts")
    .notNull()
    .default(false),
  // Multi-Tenant SaaS / White-Label Subscription Metadata
  planTier: text("plan_tier").notNull().default("starter_1000"),
  subscriptionStatus: text("subscription_status").notNull().default("active"),
  trialStartedAt: text("trial_started_at").notNull().default(""),
  trialEndsAt: text("trial_ends_at").notNull().default(""),
  monthlyPlanPrice: doublePrecision("monthly_plan_price")
    .notNull()
    .default(1000),
  showPoweredBy: boolean("show_powered_by").notNull().default(true),
  isPrimary: boolean("is_primary").notNull().default(false),
  ownerName: text("owner_name").notNull().default("Ambua Nest Admin"),
  // ---- Multi-tenant SaaS: owner identity & plan control --------------------
  ownerPhone: text("owner_phone").notNull().default(""),
  ownerEmail: text("owner_email").notNull().default(""),
  /** scrypt hash — empty means "access code only" (the pre-SaaS accounts). */
  passwordHash: text("password_hash").notNull().default(""),
  /** TRUE for Ambua Nest Realty only: unlocks /super-admin. */
  isPlatformOwner: boolean("is_platform_owner").notNull().default(false),
  subscriptionEndsAt: timestamp("subscription_ends_at", { withTimezone: true }),
  maxUnitsLimit: integer("max_units_limit").notNull().default(100),
  defaultPaybillBusinessNo: text("default_paybill_business_no")
    .notNull()
    .default(""),
  defaultPaybillAccountNo: text("default_paybill_account_no").notNull().default(""),
  /** shared_platform | custom_waba */
  whatsappMode: text("whatsapp_mode").notNull().default("shared_platform"),
  // ---- Kenyan compliance details (printed on every document) --------------
  businessRegNo: text("business_reg_no").notNull().default(""),
  kraPin: text("kra_pin").notNull().default(""),
  contactEmail: text("contact_email").notNull().default(""),
  registeredAddress: text("registered_address").notNull().default(""),
  accountingYearEnd: text("accounting_year_end").notNull().default("12-31"),
  // ---- Payment & receiving rails (multi-rail) ----------------------------
  /**
   * Modes of payment the agency accepts, comma separated:
   * `mpesa_send_money,mpesa_paybill,mpesa_till,bank_transfer,cash,mpesa_stk_push`.
   */
  paymentModes: text("payment_modes")
    .notNull()
    .default("mpesa_send_money,mpesa_paybill,cash"),
  /** Default mode of receiving: `paybill` | `till` | `bank` | `cash`. */
  receivingModeDefault: text("receiving_mode_default").notNull().default("paybill"),
  /** Till / Buy-Goods number for the `till` rail ('' = not offered). */
  tillNumber: text("till_number").notNull().default(""),
  /** Bank rail: name, code and account the agency receives into. */
  bankName: text("bank_name").notNull().default(""),
  bankCode: text("bank_code").notNull().default(""),
  bankAccountNumber: text("bank_account_number").notNull().default(""),
  bankAccountName: text("bank_account_name").notNull().default(""),
  /** Default collection model: `direct_to_landlord` | `agency_collected_remit`. */
  collectionModeDefault: text("collection_mode_default")
    .notNull()
    .default("agency_collected_remit"),
  // ---- Split payment rails (migration 0033) ------------------------------
  /**
   * Where RENT goes. On a direct-to-landlord property this is the landlord's
   * own Paybill/Till; agency-collected properties keep using the agency's
   * receiving rail (`paybill_number` / `till_number` / receiving accounts), so a
   * landlord rail can never capture agency-collected rent.
   */
  rentPaybill: text("rent_paybill").notNull().default(""),
  rentTill: text("rent_till").notNull().default(""),
  /** Account / reference tenants quote, e.g. `benom`. */
  rentAccountName: text("rent_account_name").notNull().default(""),
  /**
   * Where late penalties, viewing/commitment fees and other agency charges go —
   * Ambua Nest Realty: Till 9597373 (registered under Beavon Atambo).
   */
  penaltyTill: text("penalty_till").notNull().default(""),
  penaltyPaybill: text("penalty_paybill").notNull().default(""),
  penaltyAccountName: text("penalty_account_name").notNull().default(""),
  // ---- Public founder & agency profile (migration 0033) ------------------
  founderName: text("founder_name").notNull().default(""),
  founderTitle: text("founder_title").notNull().default(""),
  founderBio: text("founder_bio").notNull().default(""),
  founderPhotoUrl: text("founder_photo_url").notNull().default(""),
  cityCounty: text("city_county").notNull().default(""),
  /** JSON array of `{ platform, label, url }`; never null. */
  socialLinks: jsonb("social_links")
    .$type<Array<{ platform: string; label: string; url: string }>>()
    .notNull()
    .default(sql`'[]'::jsonb`),

  // ---- Workspace repair-routing defaults (migration 0032) ----------------
  /**
   * Workspace rent-collection default for NEW tickets and statements:
   * `direct_to_landlord` | `agency_collected`. Kept in sync with the legacy
   * `collectionModeDefault` above, which remains the column the settlement
   * engine reads (`agency_collected` ⇄ `agency_collected_remit`).
   */
  defaultRentCollectionMode: text("default_rent_collection_mode")
    .notNull()
    .default("direct_to_landlord"),
  /**
   * Who pays the fundi by default: `landlord_direct` |
   * `deduct_from_remittance` | `agency_advance`. A property may override it.
   */
  defaultRepairSettlementMode: text("default_repair_settlement_mode")
    .notNull()
    .default("landlord_direct"),
  /**
   * KES a repair may cost before an assigned fundi is dispatched without the
   * landlord's explicit approval. 0 = every repair asks the landlord first.
   */
  autoApproveRepairLimitKes: numeric("auto_approve_repair_limit_kes", {
    precision: 12,
    scale: 2,
    mode: "number",
  })
    .notNull()
    .default(0),
  /** STK Push is only offered when the agency has a Lipa Na M-Pesa shortcode. */
  // ---- Commission, rent due day and settlement defaults (see plot-terms.ts) -
  /** `percent` uses `defaultCommissionRate`; `flat` uses `defaultCommissionFlat`. */
  commissionTypeDefault: text("commission_type_default").notNull().default("percent"),
  defaultCommissionFlat: doublePrecision("default_commission_flat").notNull().default(0),
  /** Day of the month rent falls due (1–31). */
  rentDueDayDefault: integer("rent_due_day_default").notNull().default(5),
  /** Days after the due day before unpaid rent is overdue. */
  rentGraceDaysDefault: integer("rent_grace_days_default").notNull().default(0),
  /** First and last day for paying the landlord or receiving the commission. */
  settlementStartDayDefault: integer("settlement_start_day_default").notNull().default(15),
  settlementEndDayDefault: integer("settlement_end_day_default").notNull().default(15),
  /** 0 = settled in the rent month, 1 = in the following month. */
  settlementMonthOffsetDefault: integer("settlement_month_offset_default").notNull().default(1),
  stkEnabled: boolean("stk_enabled").notNull().default(false),
  /** Public Lipa Na M-Pesa shortcode / till used for STK (never the passkey). */
  stkShortcode: text("stk_shortcode").notNull().default(""),
  /** `CustomerPayBillOnline` | `CustomerBuyGoodsOnline` */
  stkShortcodeType: text("stk_shortcode_type")
    .notNull()
    .default("CustomerPayBillOnline"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
}, (table) => [index("idx_agencies_owner_phone_hash").on(table.ownerPhoneHash)]);

/**
 * Vendors / fundis directory (migration 0032).
 *
 * A workspace keeps ONE directory that mixes two kinds of service provider:
 *
 *   `landlordId === ''`  — an agency-wide fundi (plumbing, electrical, …),
 *                          selectable on any property in the workspace.
 *   `landlordId !== ''`  — a landlord's own preferred fundi. `landlordId`
 *                          holds the landlord's canonical identity key for this
 *                          database: the normalised landlord phone (2547…) that
 *                          `plots.landlord_phone` and the Landlord Portal also
 *                          use. There is no separate landlords table to point a
 *                          foreign key at, so the column stays TEXT and every
 *                          write is canonicalised by the vendors API.
 *
 * Vendors are scoped by `workspaceId` (= `agencies.id`), never shared across
 * workspaces.
 */
export const vendors = pgTable(
  "vendors",
  {
    id: text("id").primaryKey(),
    /** The workspace (agency) that owns this fundi record. */
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** '' = agency-wide fundi; canonical landlord phone = landlord's own fundi. */
    landlordId: text("landlord_id").notNull().default(""),
    /** Display name of the landlord ('' for agency-wide fundis). */
    landlordName: text("landlord_name").notNull().default(""),
    name: text("name").notNull(),
    /** `plumbing` | `electrical` | `carpentry` | `painting` | `general` */
    trade: text("trade").notNull().default("general"),
    phone: text("phone").notNull().default(""),
    /** Estate / area the fundi covers (free text, matched loosely). */
    area: text("area").notNull().default(""),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_vendors_workspace_active").on(table.workspaceId, table.isActive),
    index("idx_vendors_workspace_landlord").on(table.workspaceId, table.landlordId),
    index("idx_vendors_workspace_trade").on(table.workspaceId, table.trade),
  ]
);

/** One row per vendor (used by the tickets console and the APIs). */
export type VendorRow = typeof vendors.$inferSelect;

export const plots = pgTable(
  "plots",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull().default(""),
    location: text("location").notNull().default(""),
    landlordName: text("landlord_name").notNull().default("Benedict Nyatangi"),
    landlordPhone: text("landlord_phone").notNull().default(""),
    caretakerName: text("caretaker_name").notNull().default(""),
    caretakerPhone: text("caretaker_phone").notNull().default(""),
    /** False for plots with no caretaker — Stage 1 receipt approval is skipped. */
    hasCaretaker: boolean("has_caretaker").notNull().default(false),
    caretakerStampName: text("caretaker_stamp_name").notNull().default(""),
    caretakerStampTitle: text("caretaker_stamp_title")
      .notNull()
      .default("CARETAKER / CLERK"),
    caretakerSealUrl: text("caretaker_seal_url").notNull().default(""),
    caretakerSignatureCode: text("caretaker_signature_code")
      .notNull()
      .default(""),
    /** `percent` | `flat` ('' = the agency's default commission). */
    commissionType: text("commission_type").notNull().default(""),
    /** Used only while `commissionType` is `percent`. */
    commissionRate: doublePrecision("commission_rate").notNull().default(5),
    /** Flat monthly fee in KES, used only while `commissionType` is `flat`. */
    commissionFlat: doublePrecision("commission_flat").notNull().default(0),
    /** Null in any of these follows the agency default (see plot-terms.ts). */
    rentDueDay: integer("rent_due_day"),
    rentGraceDays: integer("rent_grace_days"),
    settlementStartDay: integer("settlement_start_day"),
    settlementEndDay: integer("settlement_end_day"),
    settlementMonthOffset: integer("settlement_month_offset"),
    /**
     * Optional per-plot field-agent restriction (JSON array of `agency_users.id`).
     * Empty string = office-wide visibility, i.e. every field agent in the
     * agency may cover this plot.
     */
    restrictedAgentIds: text("restricted_agent_ids").notNull().default(""),
    /**
     * Who manages the property day to day (migration 0025): `AGENT` (the
     * agency runs it) or `LANDLORD` (the owner self-manages). Shown as a badge.
     */
    managedBy: text("managed_by").notNull().default("AGENT"),
    totalUnits: integer("total_units").notNull().default(0),
    /**
     * Water Paybill details for this property.
     *
     * Water is billed separately from rent and, on these plots, is usually paid
     * to the water company's own Paybill (e.g. ELDOWAS) rather than the rent
     * Paybill. Blank means "fall back to the agency Paybill".
     */
    waterPaybillBusinessNo: text("water_paybill_business_no")
      .notNull()
      .default(""),
    /** Default water account for the plot; tenants may override per meter. */
    waterPaybillAccountNo: text("water_paybill_account_no")
      .notNull()
      .default(""),
    notes: text("notes").notNull().default(""),
    /**
     * Tenant-facing plot house rules (shown verbatim in the Tenant Portal's
     * Lease Summary). Plain text managed from the plot editor; sanitized on
     * write like every other free-text field.
     */
    houseRules: text("house_rules").notNull().default(""),
    /**
     * Latest plot-wide announcement shown to tenants of this plot (water
     * interruptions, visiting hours, compound notices). Plain text, managed
     * from the plot editor alongside the house rules.
     */
    announcements: text("announcements").notNull().default(""),
    // ---- Collection model & receiving rail override ------------------------
    /** `direct_to_landlord` | `agency_collected_remit` ('' = agency default). */
    collectionMode: text("collection_mode").notNull().default(""),
    // ---- Per-property repair routing (migration 0032) ---------------------
    /**
     * Property rent-collection override: `direct_to_landlord` |
     * `agency_collected` (NULL = workspace default). The plot APIs mirror the
     * legacy `collectionMode` column above so the settlement engine keeps
     * using the exact same value it always has.
     */
    rentCollectionMode: text("rent_collection_mode"),
    /**
     * Property repair-settlement override: `landlord_direct` |
     * `deduct_from_remittance` | `agency_advance` (NULL = workspace default).
     */
    repairSettlementMode: text("repair_settlement_mode"),
    /** KES auto-approve ceiling for this property (NULL = workspace default). */
    autoApproveRepairLimitKes: numeric("auto_approve_repair_limit_kes", {
      precision: 12,
      scale: 2,
      mode: "number",
    }),
    /** Preferred fundi for this property (NULL = none configured). */
    defaultVendorId: text("default_vendor_id").references(() => vendors.id, {
      onDelete: "set null",
    }),
    /**
     * Dispatch the assigned fundi for in-limit repairs without waiting for the
     * landlord. FALSE forces every repair through landlord approval.
     */
    autoDispatchAssignedVendor: boolean("auto_dispatch_assigned_vendor")
      .notNull()
      .default(true),
    /** `paybill` | `till` | `bank` | `cash` ('' = agency default). */
    receivingMode: text("receiving_mode").notNull().default(""),
    /** Per-plot Paybill / Till the tenant actually pays into. */
    receivingPaybill: text("receiving_paybill").notNull().default(""),
    receivingTill: text("receiving_till").notNull().default(""),
    /** Bank rail override for direct-to-landlord plots. */
    receivingBankName: text("receiving_bank_name").notNull().default(""),
    receivingBankCode: text("receiving_bank_code").notNull().default(""),
    receivingBankAccount: text("receiving_bank_account").notNull().default(""),
    /** Account-reference rule (e.g. `HFCB` → HFCB-<unit>). */
    receivingAccountRef: text("receiving_account_ref").notNull().default(""),
    // ---- Split payment rail overrides (migration 0033) -------------------
    /** `''` = inherit the workspace rent rail (direct-to-landlord default). */
    rentPaybill: text("rent_paybill").notNull().default(""),
    rentTill: text("rent_till").notNull().default(""),
    rentAccountName: text("rent_account_name").notNull().default(""),
    /** `''` = inherit the workspace penalty / agency-fee rail. */
    penaltyTill: text("penalty_till").notNull().default(""),
    penaltyPaybill: text("penalty_paybill").notNull().default(""),
    penaltyAccountName: text("penalty_account_name").notNull().default(""),

    /** Landlord's own payout destination (direct-to-landlord settlement). */
    landlordPaybill: text("landlord_paybill").notNull().default(""),
    landlordTill: text("landlord_till").notNull().default(""),
    landlordBankName: text("landlord_bank_name").notNull().default(""),
    landlordBankCode: text("landlord_bank_code").notNull().default(""),
    landlordBankAccount: text("landlord_bank_account").notNull().default(""),
    /** Who carries the utility bill: `tenant` | `landlord` | `agency`. */
    waterResponsibility: text("water_responsibility").notNull().default("tenant"),
    powerResponsibility: text("power_responsibility").notNull().default("tenant"),
    /**
     * Water metering mode for the plot: `shared_master_meter` (one master bill
     * split across occupied units) or `individual_submeter` (per-unit meter).
     * A unit may override this with `tenants.water_mode_override`.
     */
    waterMode: text("water_mode").notNull().default("individual_submeter"),
    /**
     * Water ENTRY mode — how a monthly charge is captured (migration 0015):
     *   `direct`  — Direct Amount / Arrears (default): the office types the
     *               arrears B/F and the monthly charge (e.g. KES 2,015).
     *   `metered` — Meter Reading Mode: Previous/Current submeter readings
     *               × the plot rate (the classic calculator, kept optional).
     * Orthogonal to `water_mode` above: on a `shared_master_meter` plot the
     * master bill is still split; the entry mode only picks the per-unit
     * capture screen. Units may override with
     * `tenants.water_billing_mode_override`.
     */
    waterBillingMode: text("water_billing_mode").notNull().default("direct"),
    /**
     * Power billing mode for the plot (per-unit override in
     * `tenants.power_mode_override`):
     *
     *   `individual_token`       — each unit has its own KPLC prepaid token
     *                             meter. Reference only: token purchases are
     *                             logged, never billed automatically.
     *   `shared_token_split`     — one shared prepaid token meter for the plot:
     *                             the period's total token spend is split
     *                             across the occupied units.
     *   `individual_postpaid`    — end-of-month KPLC postpaid bill per unit.
     *   `shared_postpaid_split`  — one KPLC postpaid bill split across units.
     *
     * Legacy values (`prepaid_token`, `postpaid_individual`,
     * `postpaid_shared_split`) are normalised on read and backfilled by
     * migration 0010.
     */
    powerMode: text("power_mode").notNull().default("individual_postpaid"),
    // ---- Landlord payout & sub-billing defaults ----------------------------
    /** Superseded by the settlement window above; read only by the 0014 backfill. */
    payoutDay: integer("payout_day").notNull().default(15),
    /**
     * Water/power money collected on this plot is passed on to the landlord.
     * Turn off when the agency settles the utility bills itself: the money is
     * then shown on the statement but kept out of the net remittance.
     */
    remitUtilities: boolean("remit_utilities").notNull().default(true),
    /** Default KES per water unit offered when a reading is entered. */
    waterRatePerUnit: numeric("water_rate_per_unit", {
      precision: 12,
      scale: 4,
      mode: "number",
    })
      .notNull()
      .default(0),
    /** Optional flat monthly garbage / security fee added to the water bill. */
    serviceFeeAmount: numeric("service_fee_amount", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    serviceFeeLabel: text("service_fee_label").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_plots_agency_id").on(table.agencyId),
    index("idx_plots_name").on(table.name),
  ]
);

export const tenants = pgTable(
  "tenants",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    unitNumber: text("unit_number").notNull(),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull().default(""),
    /**
     * Meta Business-Scoped User ID, when WhatsApp supplies one instead of (or
     * alongside) a phone number. Tenant matching inside one agency uses the
     * normalized E.164 phone first and this as the fallback (migration 0037).
     */
    whatsappBsuid: text("whatsapp_bsuid").notNull().default(""),
    idNumber: text("id_number").notNull().default(""),
    monthlyRent: doublePrecision("monthly_rent").notNull().default(0),
    depositAmount: doublePrecision("deposit_amount").notNull().default(0),
    arrearsBroughtForward: doublePrecision("arrears_brought_forward")
      .notNull()
      .default(0),
    /**
     * Water account for multi-unit plots (e.g. Chinese Plot) where each tenant
     * is metered separately. `currentWaterBill` is the bill for the active
     * billing month; `waterArrears` is everything carried forward from earlier
     * months that has not been settled yet. Total water due = both added.
     */
    waterArrears: numeric("water_arrears", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    currentWaterBill: numeric("current_water_bill", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    /** `YYYY-MM` of the bill held in `currentWaterBill`. */
    waterBillingMonth: text("water_billing_month").notNull().default(""),
    /** Water payments the two bill columns already allow for (see water-balance). */
    waterPaidApplied: doublePrecision("water_paid_applied").notNull().default(0),
    /**
     * Optional per-unit water account (own meter / own ELDOWAS account). Empty
     * means "use the plot's default water account".
     */
    waterAccountNo: text("water_account_no").notNull().default(""),
    /**
     * Power is billed alongside rent but is NOT commissionable. Same shape as
     * water: `currentPowerBill` is the active month, `powerArrears` carries the
     * unsettled balance. A prepaid meter token can be recorded for the tenant.
     */
    powerArrears: numeric("power_arrears", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    currentPowerBill: numeric("current_power_bill", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    /** `YYYY-MM` of the bill held in `currentPowerBill`. */
    powerBillingMonth: text("power_billing_month").notNull().default(""),
    powerMeterNo: text("power_meter_no").notNull().default(""),
    powerToken: text("power_token").notNull().default(""),
    /** KPLC account number for postpaid power (per-unit reference). */
    powerAccountNo: text("power_account_no").notNull().default(""),
    /** Per-unit water submeter number (individual_submeter mode reference). */
    waterMeterNo: text("water_meter_no").notNull().default(""),
    /**
     * Per-unit billing-mode overrides. Empty string = follow the plot's
     * `water_mode` / `power_mode`.
     */
    waterModeOverride: text("water_mode_override").notNull().default(""),
    powerModeOverride: text("power_mode_override").notNull().default(""),
    /**
     * Per-unit water ENTRY-mode override (migration 0015): '' follows
     * `plots.water_billing_mode`; 'direct' | 'metered' pins this unit to the
     * Direct Amount screen or the meter-reading calculator.
     */
    waterBillingModeOverride: text("water_billing_mode_override")
      .notNull()
      .default(""),
    /**
     * The entry mode that produced the OPEN bill in `current_water_bill`:
     * 'direct' | 'metered' | 'shared' (a split share) | '' (nothing billed).
     * Shown as the ledger's Billing Mode column.
     */
    waterCurrentMode: text("water_current_mode").notNull().default(""),
    status: text("status").notNull().default("active"),
    lockoutActive: boolean("lockout_active").notNull().default(false),
    lockoutPenaltyDue: doublePrecision("lockout_penalty_due")
      .notNull()
      .default(0),
    /** Agreed payment plan: automatic lockout penalties are paused. */
    paymentPlanActive: boolean("payment_plan_active").notNull().default(false),
    paymentPlanNote: text("payment_plan_note").notNull().default(""),
    paymentPlanSetBy: text("payment_plan_set_by").notNull().default(""),
    paymentPlanSetAt: text("payment_plan_set_at").notNull().default(""),
    agreementFeePaid: boolean("agreement_fee_paid").notNull().default(false),
    moveInDate: text("move_in_date").notNull().default(""),
    notes: text("notes").notNull().default(""),
    // ---- Maker-Checker stamps (multi-staff offices) ------------------------
    createdByUserId: text("created_by_user_id").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    approvedByUserId: text("approved_by_user_id").notNull().default(""),
    approvedByName: text("approved_by_name").notNull().default(""),
    approvalStatus: text("approval_status").notNull().default("approved"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_tenants_agency_id").on(table.agencyId),
    index("idx_tenants_plot_id").on(table.plotId),
    index("idx_tenants_status").on(table.status),
  ]
);

export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    amount: doublePrecision("amount").notNull(),
    mpesaCode: text("mpesa_code").notNull().default(""),
    rawMessageHash: text("raw_message_hash").notNull().default(""),
    paymentMethod: text("payment_method").notNull().default("M-Pesa"),
    paymentDate: text("payment_date").notNull(),
    billingPeriod: text("billing_period").notNull(),
    notes: text("notes").notNull().default(""),
    bankVerified: boolean("bank_verified").notNull().default(false),
    bankVerifiedAt: text("bank_verified_at").notNull().default(""),
    whatsappReceiptStatus: text("whatsapp_receipt_status")
      .notNull()
      .default("manual_ready"),
    whatsappReceiptSentAt: text("whatsapp_receipt_sent_at")
      .notNull()
      .default(""),
    whatsappReceiptError: text("whatsapp_receipt_error").notNull().default(""),
    whatsappReceiptMessageId: text("whatsapp_receipt_message_id")
      .notNull()
      .default(""),
    /** M-Pesa ingestion event that produced this ledger row (idempotency). */
    ingestionEventId: text("ingestion_event_id").notNull().default(""),
    /**
     * 3-stage receipt lifecycle:
     * `under_review` (caretaker) → `agency_reviewed` → `final_approved`,
     * plus `voided` (payment reversed; excluded from the live M-Pesa index).
     */
    approvalStage: text("approval_stage").notNull().default("final_approved"),
    verificationCode: text("verification_code").notNull().default(""),
    stage1At: text("stage1_at").notNull().default(""),
    stage1By: text("stage1_by").notNull().default(""),
    stage2At: text("stage2_at").notNull().default(""),
    stage2By: text("stage2_by").notNull().default(""),
    stage3At: text("stage3_at").notNull().default(""),
    stage3By: text("stage3_by").notNull().default(""),
    stageReceiptJson: text("stage_receipt_json").notNull().default("{}"),
    creditApplied: doublePrecision("credit_applied").notNull().default(0),
    voidedAt: text("voided_at").notNull().default(""),
    voidReason: text("void_reason").notNull().default(""),
    /** Staff member who voided the entry (audited; '' for legacy voids). */
    voidedByName: text("voided_by_name").notNull().default(""),
    voidedByUserId: text("voided_by_user_id").notNull().default(""),
    // ---- Split allocations -------------------------------------------------
    /**
     * One verified transaction can be allocated over several ledger lines
     * (e.g. deposit + next month's rent). Every line of a split carries the id
     * of the original payment here ('' = never split).
     */
    splitGroupId: text("split_group_id").notNull().default(""),
    /**
     * '' on the original payment, the original's id on every extra line. The
     * unique M-Pesa indexes only cover rows where this is empty, so the lines
     * share one transaction reference while a second *transaction* with the same
     * code is still refused.
     */
    splitParentId: text("split_parent_id").notNull().default(""),
    // ---- Multi-rail payments & charge breakdown ---------------------------
    /**
     * Mode of payment the money arrived through:
     * `mpesa_send_money` | `mpesa_paybill` | `mpesa_till` | `bank_transfer` |
     * `cash` | `mpesa_stk_push`.
     */
    paymentMode: text("payment_mode").notNull().default("mpesa_send_money"),
    /** Mode of receiving: `paybill` | `till` | `bank` | `cash`. */
    receivingMode: text("receiving_mode").notNull().default(""),
    /** Primary charge: `rent` | `deposit` | `water` | `power` | `penalty` | `mixed` | `other`. */
    chargeType: text("charge_type").notNull().default("rent"),
    /**
     * Charge split for one receipt. Commission is computed on `rentAmount`
     * only — water, power and penalties never inflate (or shrink) it.
     */
    rentAmount: doublePrecision("rent_amount").notNull().default(0),
    waterAmount: doublePrecision("water_amount").notNull().default(0),
    powerAmount: doublePrecision("power_amount").notNull().default(0),
    penaltyAmount: doublePrecision("penalty_amount").notNull().default(0),
    /** Security deposit portion — never rent, never commissionable. */
    depositAmount: doublePrecision("deposit_amount").notNull().default(0),
    /** `direct_to_landlord` | `agency_collected_remit` at the time of posting. */
    collectionMode: text("collection_mode").notNull().default(""),
    /** STK Push that produced this payment ('' for SMS/paste/manual). */
    stkPushRequestId: text("stk_push_request_id").notNull().default(""),
    /** Intake row that produced this payment (bulk paste), for verification. */
    intakeRowId: text("intake_row_id").notNull().default(""),
    /** Caretaker submission this receipt came from (Stage-1 dedupe key). */
    submissionId: text("submission_id").notNull().default(""),
    /** Offline tick-sheet reconciliation (pen-and-paper match, synced online). */
    offlineTickedAt: text("offline_ticked_at").notNull().default(""),
    offlineTickedBy: text("offline_ticked_by").notNull().default(""),
    // ---- Maker-Checker stamps (multi-staff offices) ------------------------
    /** Staff user who captured the entry ("" = legacy / access-code actor). */
    createdByUserId: text("created_by_user_id").notNull().default(""),
    /** Display name printed as "Created by …". */
    createdByName: text("created_by_name").notNull().default(""),
    /** CEO / approver who committed it to the live ledger. */
    approvedByUserId: text("approved_by_user_id").notNull().default(""),
    approvedByName: text("approved_by_name").notNull().default(""),
    /** `approved` (live), `pending_approval`, `rejected`. */
    approvalStatus: text("approval_status").notNull().default("approved"),
    /** When the approver committed it ('' for legacy / provisional rows). */
    approvedAt: text("approved_at").notNull().default(""),
    approvedByRole: text("approved_by_role").notNull().default(""),
    // ---- Signed-receipt snapshots ----------------------------------------
    /**
     * The managing agent's signature **as it looked at approval time**. A
     * receipt is a signed document, so it must never re-read today's vault: if
     * the agency later changes its signature, old receipts keep the one that
     * actually signed them.
     */
    agencySignatureSnapshot: text("agency_signature_snapshot").notNull().default(""),
    agencySignerName: text("agency_signer_name").notNull().default(""),
    agencySignerTitle: text("agency_signer_title").notNull().default(""),
    /** JSON stamp snapshot ({mode, entityName, color, …}) or '{}'. */
    agencyStampJson: text("agency_stamp_json").notNull().default("{}"),
    /** Landlord sign-off on a Stage-3 receipt (optional per plot). */
    landlordSignatureSnapshot: text("landlord_signature_snapshot")
      .notNull()
      .default(""),
    landlordStampJson: text("landlord_stamp_json").notNull().default("{}"),
    landlordSignedAt: text("landlord_signed_at").notNull().default(""),
    landlordSignedByName: text("landlord_signed_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_payments_agency_id").on(table.agencyId),
    index("idx_payments_plot_id").on(table.plotId),
    index("idx_payments_tenant_id").on(table.tenantId),
    index("idx_payments_billing_period").on(table.billingPeriod),
    index("idx_payments_mpesa_code").on(table.mpesaCode),
    index("idx_payments_msg_hash").on(table.rawMessageHash),
    index("idx_payments_split_group").on(table.splitGroupId),
  ]
);

export const agreements = pgTable(
  "agreements",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull().default(""),
    monthlyRent: doublePrecision("monthly_rent").notNull().default(0),
    depositAmount: doublePrecision("deposit_amount").notNull().default(0),
    status: text("status").notNull().default("active"),
    terms: text("terms").notNull().default(""),
    signedAt: text("signed_at").notNull().default(""),
    // Multi-step approval, stamping & signature workflow
    signToken: text("sign_token").notNull().default(""),
    workflowStage: text("workflow_stage").notNull().default("executed"),
    requiresCaretakerApproval: boolean("requires_caretaker_approval")
      .notNull()
      .default(false),
    caretakerApprovedAt: text("caretaker_approved_at").notNull().default(""),
    caretakerApprovedBy: text("caretaker_approved_by").notNull().default(""),
    caretakerNotes: text("caretaker_notes").notNull().default(""),
    agentStampedAt: text("agent_stamped_at").notNull().default(""),
    agentStampedBy: text("agent_stamped_by").notNull().default(""),
    landlordStampedAt: text("landlord_stamped_at").notNull().default(""),
    landlordStampedBy: text("landlord_stamped_by").notNull().default(""),
    landlordStampLabel: text("landlord_stamp_label")
      .notNull()
      .default("LANDLORD APPROVED"),
    tenantSignedAt: text("tenant_signed_at").notNull().default(""),
    tenantSignMethod: text("tenant_sign_method").notNull().default(""),
    tenantSignatureName: text("tenant_signature_name").notNull().default(""),
    tenantSignatureData: text("tenant_signature_data").notNull().default(""),
    signedFileName: text("signed_file_name").notNull().default(""),
    signedFileUrl: text("signed_file_url").notNull().default(""),
    agreementDate: text("agreement_date").notNull().default(""),
    rentDueDay: integer("rent_due_day").notNull().default(10),
    rentDueTime: text("rent_due_time").notNull().default("5:00 PM"),
    lockoutPenalty: doublePrecision("lockout_penalty").notNull().default(1000),
    agreementFee: doublePrecision("agreement_fee").notNull().default(1000),
    noticePeriodDays: integer("notice_period_days").notNull().default(30),
    isLocked: boolean("is_locked").notNull().default(false),
    lockedAt: text("locked_at").notNull().default(""),
    lockedReason: text("locked_reason").notNull().default(""),
    version: integer("version").notNull().default(1),
    versionHistoryJson: text("version_history_json").notNull().default("[]"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_agreements_plot_id").on(table.plotId),
    index("idx_agreements_tenant_id").on(table.tenantId),
    index("idx_agreements_sign_token").on(table.signToken),
  ]
);

export const houseInspections = pgTable(
  "house_inspections",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    agreementId: text("agreement_id").notNull().default(""),
    moveInNotes: text("move_in_notes").notNull().default(""),
    moveInSignedAt: text("move_in_signed_at").notNull().default(""),
    moveInSignedBy: text("move_in_signed_by").notNull().default(""),
    moveInLocked: boolean("move_in_locked").notNull().default(false),
    moveInLockedAt: text("move_in_locked_at").notNull().default(""),
    moveOutNotes: text("move_out_notes").notNull().default(""),
    moveOutSignedAt: text("move_out_signed_at").notNull().default(""),
    moveOutSignedBy: text("move_out_signed_by").notNull().default(""),
    moveOutLocked: boolean("move_out_locked").notNull().default(false),
    moveOutLockedAt: text("move_out_locked_at").notNull().default(""),
    comparisonSummary: text("comparison_summary").notNull().default(""),
    damageDeductionEstimate: doublePrecision("damage_deduction_estimate")
      .notNull()
      .default(0),
    /** Optional tenant acknowledgment of the move-in photos (portal link). */
    tenantAckRequestedAt: text("tenant_ack_requested_at").notNull().default(""),
    tenantAckRequestedBy: text("tenant_ack_requested_by").notNull().default(""),
    tenantAckAt: text("tenant_ack_at").notNull().default(""),
    tenantAckName: text("tenant_ack_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_house_inspections_agency_id").on(table.agencyId),
    index("idx_house_inspections_tenant_id").on(table.tenantId),
    index("idx_house_inspections_agreement_id").on(table.agreementId),
  ]
);

export const inspectionPhotos = pgTable(
  "inspection_photos",
  {
    id: text("id").primaryKey(),
    inspectionId: text("inspection_id")
      .notNull()
      .references(() => houseInspections.id, { onDelete: "cascade" }),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    agreementId: text("agreement_id").notNull().default(""),
    phase: text("phase").notNull().default("move_in"),
    areaLabel: text("area_label").notNull(),
    photoUrl: text("photo_url").notNull(),
    fileName: text("file_name").notNull().default(""),
    conditionStatus: text("condition_status").notNull().default("good"),
    notes: text("notes").notNull().default(""),
    uploadedByRole: text("uploaded_by_role").notNull().default("admin"),
    uploadedByName: text("uploaded_by_name").notNull().default(""),
    isLocked: boolean("is_locked").notNull().default(false),
    lockedAt: text("locked_at").notNull().default(""),
    /** TRUE when the photo was appended after the agreement was signed. */
    addedPostSigning: boolean("added_post_signing").notNull().default(false),
    capturedAt: text("captured_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_inspection_photos_inspection_id").on(table.inspectionId),
    index("idx_inspection_photos_tenant_id").on(table.tenantId),
    index("idx_inspection_photos_phase").on(table.phase),
  ]
);

export const vacateNotices = pgTable(
  "vacate_notices",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    signToken: text("sign_token").notNull(),
    noticeDate: text("notice_date").notNull(),
    vacateDate: text("vacate_date").notNull(),
    reason: text("reason").notNull().default(""),
    depositNotes: text("deposit_notes").notNull().default(""),
    arrearsSnapshot: doublePrecision("arrears_snapshot").notNull().default(0),
    noticeBody: text("notice_body").notNull().default(""),
    initiatedBy: text("initiated_by").notNull().default("tenant"),
    status: text("status").notNull().default("requested"),
    caretakerDispatchedAt: text("caretaker_dispatched_at")
      .notNull()
      .default(""),
    caretakerName: text("caretaker_name").notNull().default(""),
    tenantSignedAt: text("tenant_signed_at").notNull().default(""),
    tenantSignatureName: text("tenant_signature_name").notNull().default(""),
    tenantSignatureData: text("tenant_signature_data").notNull().default(""),
    signedFileName: text("signed_file_name").notNull().default(""),
    signedFileUrl: text("signed_file_url").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_vacate_notices_agency_id").on(table.agencyId),
    index("idx_vacate_notices_tenant_id").on(table.tenantId),
    index("idx_vacate_notices_sign_token").on(table.signToken),
  ]
);

export const mpesaSubmissions = pgTable(
  "mpesa_submissions",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    submittedByRole: text("submitted_by_role").notNull().default("caretaker"),
    submittedByName: text("submitted_by_name").notNull().default("Caretaker"),
    rawMessage: text("raw_message").notNull(),
    messageHash: text("message_hash").notNull(),
    mpesaCode: text("mpesa_code").notNull().default(""),
    parsedAmount: doublePrecision("parsed_amount").notNull().default(0),
    parsedSender: text("parsed_sender").notNull().default(""),
    parsedDate: text("parsed_date").notNull().default(""),
    billingPeriod: text("billing_period").notNull(),
    status: text("status").notNull().default("pending_approval"),
    reviewedBy: text("reviewed_by").notNull().default(""),
    reviewedAt: text("reviewed_at").notNull().default(""),
    rejectionReason: text("rejection_reason").notNull().default(""),
    paymentId: text("payment_id").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_mpesa_sub_agency").on(table.agencyId),
    index("idx_mpesa_sub_code").on(table.mpesaCode),
    index("idx_mpesa_sub_hash").on(table.messageHash),
    index("idx_mpesa_sub_status").on(table.status),
  ]
);

export const bankMessages = pgTable(
  "bank_messages",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id").notNull().default(""),
    landlordName: text("landlord_name").notNull().default("Benedict Nyatangi"),
    billingPeriod: text("billing_period").notNull().default(""),
    bankName: text("bank_name").notNull().default(""),
    rawMessage: text("raw_message").notNull(),
    messageHash: text("message_hash").notNull().default(""),
    extractedAmount: doublePrecision("extracted_amount").notNull().default(0),
    extractedRef: text("extracted_ref").notNull().default(""),
    extractedDate: text("extracted_date").notNull().default(""),
    extractedSender: text("extracted_sender").notNull().default(""),
    matchStatus: text("match_status").notNull().default("unmatched"),
    matchedPaymentId: text("matched_payment_id").notNull().default(""),
    matchedTenantId: text("matched_tenant_id").notNull().default(""),
    matchedSummary: text("matched_summary").notNull().default(""),
    caretakerNotified: boolean("caretaker_notified").notNull().default(true),
    agentNotified: boolean("agent_notified").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_bank_messages_agency").on(table.agencyId),
    index("idx_bank_messages_hash").on(table.messageHash),
  ]
);

export const reminderSchedules = pgTable("reminder_schedules", {
  id: text("id").primaryKey(),
  agencyId: text("agency_id")
    .notNull()
    .references(() => agencies.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  sendLastDay: boolean("send_last_day").notNull().default(true),
  sendDay5: boolean("send_day_5").notNull().default(true),
  sendDay10: boolean("send_day_10").notNull().default(true),
  stopWhenPaid: boolean("stop_when_paid").notNull().default(true),
  defaultChannel: text("default_channel").notNull().default("whatsapp"),
  templateLastDay: text("template_last_day")
    .notNull()
    .default(
      "Hello {{tenantName}}, gentle end-of-month reminder from {{agencyName}}: rent for {{period}} ({{plotName}}, Unit {{unit}}) of {{amountDue}} is due. Pay via M-Pesa Paybill {{paybill}}, Account {{account}}."
    ),
  templateDay5: text("template_day_5")
    .notNull()
    .default(
      "Hello {{tenantName}}, 5th-of-the-month rent reminder from {{agencyName}}: your balance for {{period}} ({{plotName}}, Unit {{unit}}) is {{amountDue}}. Kindly clear via Paybill {{paybill}} (Account {{account}})."
    ),
  templateDay10: text("template_day_10")
    .notNull()
    .default(
      "Hello {{tenantName}}, final 10th-of-the-month rent reminder from {{agencyName}}: {{amountDue}} remains unpaid for {{period}} ({{plotName}}, Unit {{unit}}). Please settle urgently via Paybill {{paybill}} (Account {{account}})."
    ),
  lastRunAt: text("last_run_at").notNull().default(""),
  lastRunSlot: text("last_run_slot").notNull().default(""),
  // ---- Automatic ladder (approved WhatsApp templates) & lockout protection --
  ladderEnabled: boolean("ladder_enabled").notNull().default(false),
  /** Superseded by `agencies.rentDueDayDefault` and `plots.rentDueDay`. */
  rentDueDay: integer("rent_due_day").notNull().default(5),
  preDueEnabled: boolean("pre_due_enabled").notNull().default(true),
  preDueDays: integer("pre_due_days").notNull().default(3),
  overdueEnabled: boolean("overdue_enabled").notNull().default(true),
  overdueDays: integer("overdue_days").notNull().default(3),
  autoLockoutEnabled: boolean("auto_lockout_enabled").notNull().default(false),
  lockoutDays: integer("lockout_days").notNull().default(10),
  lockoutPenalty: doublePrecision("lockout_penalty").notNull().default(1000),
  ladderLastRunDate: text("ladder_last_run_date").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const reminderRuns = pgTable(
  "reminder_runs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    billingPeriod: text("billing_period").notNull(),
    scheduleSlot: text("schedule_slot").notNull().default("manual"),
    triggerMode: text("trigger_mode").notNull().default("manual"),
    tenantsEvaluated: integer("tenants_evaluated").notNull().default(0),
    tenantsDue: integer("tenants_due").notNull().default(0),
    tenantsSkippedPaid: integer("tenants_skipped_paid").notNull().default(0),
    messagesLogged: integer("messages_logged").notNull().default(0),
    summary: text("summary").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("idx_reminder_runs_agency").on(table.agencyId)]
);

export const systemNotifications = pgTable(
  "system_notifications",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    recipientRole: text("recipient_role").notNull().default("agent"),
    category: text("category").notNull().default("bank_verification"),
    title: text("title").notNull(),
    message: text("message").notNull(),
    relatedId: text("related_id").notNull().default(""),
    isRead: boolean("is_read").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_sys_notif_agency").on(table.agencyId),
    index("idx_sys_notif_role").on(table.recipientRole),
  ]
);

export const remittances = pgTable(
  "remittances",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    landlordName: text("landlord_name").notNull().default("Benedict Nyatangi"),
    billingPeriod: text("billing_period").notNull(),
    grossCollected: doublePrecision("gross_collected").notNull().default(0),
    commissionRate: doublePrecision("commission_rate").notNull().default(5),
    commissionAmount: doublePrecision("commission_amount").notNull().default(0),
    netRemitted: doublePrecision("net_remitted").notNull().default(0),
    remittanceDate: text("remittance_date").notNull(),
    referenceCode: text("reference_code").notNull().default(""),
    paymentMethod: text("payment_method").notNull().default("Bank Transfer"),
    status: text("status").notNull().default("remitted"),
    stampLabel: text("stamp_label")
      .notNull()
      .default("COLLECTED & REMITTED TO LANDLORD"),
    dueDate: text("due_date").notNull().default(""),
    arrearsAmount: doublePrecision("arrears_amount").notNull().default(0),
    deductionAmount: doublePrecision("deduction_amount").notNull().default(0),
    proofRawMessage: text("proof_raw_message").notNull().default(""),
    proofCode: text("proof_code").notNull().default(""),
    proofAmount: doublePrecision("proof_amount").notNull().default(0),
    proofMessageAt: text("proof_message_at").notNull().default(""),
    verifiedAt: text("verified_at").notNull().default(""),
    verifiedBy: text("verified_by").notNull().default(""),
    notes: text("notes").notNull().default(""),
    // ---- Dual collection models & CEO-approved payouts ---------------------
    /** `direct_to_landlord` | `agency_collected_remit`. */
    collectionMode: text("collection_mode").notNull().default("agency_collected_remit"),
    /** Payout batch this remittance belongs to ('' = standalone). */
    payoutBatchId: text("payout_batch_id").notNull().default(""),
    /**
     * Commission base — rent actually collected in the period. Water, power and
     * penalties are excluded so utility money never changes the commission.
     */
    commissionBase: doublePrecision("commission_base").notNull().default(0),
    /** Approved expenses deducted before the landlord payout. */
    expensesAmount: doublePrecision("expenses_amount").notNull().default(0),
    /** grossCollected − commission − expenses (what the landlord is owed). */
    netLandlordPayable: doublePrecision("net_landlord_payable").notNull().default(0),
    /** `draft` | `pending_approval` | `approved` | `paid` | `rejected`. */
    approvalStatus: text("approval_status").notNull().default("approved"),
    approvedByUserId: text("approved_by_user_id").notNull().default(""),
    approvedByName: text("approved_by_name").notNull().default(""),
    approvedAt: text("approved_at").notNull().default(""),
    rejectionReason: text("rejection_reason").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_remittances_plot_id").on(table.plotId),
    index("idx_remittances_period").on(table.billingPeriod),
  ]
);

export const tenantMessages = pgTable(
  "tenant_messages",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    messageType: text("message_type").notNull().default("reminder"),
    channel: text("channel").notNull().default("whatsapp"),
    billingPeriod: text("billing_period").notNull().default(""),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull(),
    recipientPhone: text("recipient_phone").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_tenant_messages_tenant_id").on(table.tenantId),
    index("idx_tenant_messages_plot_id").on(table.plotId),
  ]
);

export const managementLetters = pgTable(
  "management_letters",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id").notNull().default(""),
    landlordName: text("landlord_name").notNull(),
    landlordPhone: text("landlord_phone").notNull().default(""),
    landlordEmail: text("landlord_email").notNull().default(""),
    propertyName: text("property_name").notNull(),
    propertyLocation: text("property_location").notNull().default(""),
    unitCount: integer("unit_count").notNull().default(0),
    commissionRate: doublePrecision("commission_rate").notNull().default(5),
    customTerms: text("custom_terms").notNull().default(""),
    letterSubject: text("letter_subject").notNull(),
    letterBody: text("letter_body").notNull(),
    status: text("status").notNull().default("draft"),
    sentChannel: text("sent_channel").notNull().default(""),
    sentAt: text("sent_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("idx_mgmt_letters_agency").on(table.agencyId)]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    actorRole: text("actor_role").notNull().default("admin"),
    actorName: text("actor_name").notNull().default("System"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull().default("system"),
    entityId: text("entity_id").notNull().default(""),
    summary: text("summary").notNull(),
    metadataJson: text("metadata_json").notNull().default("{}"),
    // Which portal surface performed the action, and the scope it acted within
    // (e.g. caretaker:Daniel, landlord:Benedict, tenant:ten-abc123).
    actorPortal: text("actor_portal").notNull().default("admin"),
    actorScope: text("actor_scope").notNull().default(""),
    beforeJson: text("before_json").notNull().default(""),
    afterJson: text("after_json").notNull().default(""),
    ipHash: text("ip_hash").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_audit_logs_agency").on(table.agencyId),
    index("idx_audit_logs_entity").on(table.entityType, table.entityId),
    index("idx_audit_logs_action").on(table.action),
    index("idx_audit_logs_created").on(table.createdAt),
  ]
);

export const whatsappAiLogs = pgTable(
  "whatsapp_ai_logs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    senderPhone: text("sender_phone").notNull().default(""),
    verifiedRole: text("verified_role").notNull().default("guest"),
    verifiedActorName: text("verified_actor_name").notNull().default("Guest"),
    scopeSummary: text("scope_summary").notNull().default(""),
    inboundMessage: text("inbound_message").notNull(),
    aiReply: text("ai_reply").notNull(),
    intent: text("intent").notNull().default("general"),
    handoffRequired: boolean("handoff_required").notNull().default(false),
    privacyBlocked: boolean("privacy_blocked").notNull().default(false),
    channel: text("channel").notNull().default("simulator"),
    provider: text("provider").notNull().default("rule_engine"),
    whatsappMessageId: text("whatsapp_message_id").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_wa_ai_logs_agency").on(table.agencyId),
    index("idx_wa_ai_logs_role").on(table.verifiedRole),
  ]
);

export const backupLogs = pgTable(
  "backup_logs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    action: text("action").notNull(),
    format: text("format").notNull().default("ambua-nest-v3"),
    summary: text("summary").notNull().default(""),
    recordsProcessed: integer("records_processed").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("idx_backup_logs_agency").on(table.agencyId)]
);


/**
 * ---------------------------------------------------------------------------
 * Authentication & portal access (additive — introduced with server sessions)
 * ---------------------------------------------------------------------------
 * Sessions store only the SHA-256 hash of the token that lives in the httpOnly
 * `ambua_session` cookie. A database dump therefore cannot be replayed as a
 * valid login.
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    role: text("role").notNull().default("admin"),
    agencyId: text("agency_id").notNull(),
    landlordName: text("landlord_name").notNull().default(""),
    caretakerName: text("caretaker_name").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    actorName: text("actor_name").notNull().default(""),
    /** `agency_users.id` for staff logins ("" for legacy access-code logins). */
    userId: text("user_id").notNull().default(""),
    /** `agency_owner` | `office_manager` | `field_agent` ("" = agency owner). */
    staffRole: text("staff_role").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    ipHash: text("ip_hash").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: text("revoked_at").notNull().default(""),
    /** SHA-256 hash of the opaque refresh token ("" for legacy sessions). */
    refreshTokenHash: text("refresh_token_hash").notNull().default(""),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    refreshRotatedAt: timestamp("refresh_rotated_at", { withTimezone: true }),
    /** Rotating refresh-token family id; reuse of a rotated token revokes the family. */
    familyId: text("family_id").notNull().default(""),
  },
  (table) => [
    uniqueIndex("idx_auth_sessions_token_hash").on(table.tokenHash),
    uniqueIndex("uq_auth_sessions_refresh_token_hash")
      .on(table.refreshTokenHash)
      .where(sql`${table.refreshTokenHash} <> ''`),
    index("idx_auth_sessions_family").on(table.familyId),
    index("idx_auth_sessions_agency").on(table.agencyId),
    index("idx_auth_sessions_role").on(table.role),
    index("idx_auth_sessions_expires").on(table.expiresAt),
  ]
);

/**
 * Portal access codes. The plaintext code is displayed exactly once when it is
 * minted; only the hash is stored. Codes carry the role scope they unlock.
 */
export const portalAccessCodes = pgTable(
  "portal_access_codes",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    role: text("role").notNull().default("tenant"),
    codeHash: text("code_hash").notNull(),
    label: text("label").notNull().default(""),
    landlordName: text("landlord_name").notNull().default(""),
    caretakerName: text("caretaker_name").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    useCount: integer("use_count").notNull().default(0),
    revokedAt: text("revoked_at").notNull().default(""),
  },
  (table) => [
    uniqueIndex("idx_portal_codes_hash").on(table.codeHash),
    index("idx_portal_codes_agency").on(table.agencyId),
    index("idx_portal_codes_role").on(table.role),
  ]
);

/** Security audit trail for authentication activity. */
export const authEvents = pgTable(
  "auth_events",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default(""),
    role: text("role").notNull().default(""),
    event: text("event").notNull(),
    actorName: text("actor_name").notNull().default(""),
    scopeLabel: text("scope_label").notNull().default(""),
    outcome: text("outcome").notNull().default("success"),
    detail: text("detail").notNull().default(""),
    ipHash: text("ip_hash").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_auth_events_agency").on(table.agencyId),
    index("idx_auth_events_event").on(table.event),
    index("idx_auth_events_created").on(table.createdAt),
  ]
);

export type AuthSessionRow = typeof authSessions.$inferSelect;
export type PortalAccessCodeRow = typeof portalAccessCodes.$inferSelect;
export type AuthEventRow = typeof authEvents.$inferSelect;

export type AgencyRow = typeof agencies.$inferSelect;
export type ManagementLetterRow = typeof managementLetters.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type WhatsAppAiLogRow = typeof whatsappAiLogs.$inferSelect;
export type PlotRow = typeof plots.$inferSelect;
export type TenantRow = typeof tenants.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type AgreementRow = typeof agreements.$inferSelect;
export type HouseInspectionRow = typeof houseInspections.$inferSelect;
export type InspectionPhotoRow = typeof inspectionPhotos.$inferSelect;
export type VacateNoticeRow = typeof vacateNotices.$inferSelect;
/**
 * M-Pesa ingestion events: every callback or pasted confirmation is recorded
 * exactly once. The unique indexes are the double-credit guard — a retried
 * callback (same receipt number) or a re-pasted SMS (same deterministic hash)
 * fails the insert and is reported as a duplicate instead of crediting a unit
 * twice.
 */
export const mpesaIngestionEvents = pgTable(
  "mpesa_ingestion_events",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    /** callback | paste | manual */
    source: text("source").notNull().default("paste"),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull().default(""),
    fallbackHash: text("fallback_hash").notNull().default(""),
    rawMessage: text("raw_message").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    senderPhone: text("sender_phone").notNull().default(""),
    senderName: text("sender_name").notNull().default(""),
    accountReference: text("account_reference").notNull().default(""),
    billingPeriod: text("billing_period").notNull().default(""),
    /** matched | needs_review | pending_verification | duplicate | rejected */
    status: text("status").notNull().default("needs_review"),
    /** receipt | account_reference | phone | manual | none */
    matchStrategy: text("match_strategy").notNull().default("none"),
    matchConfidence: integer("match_confidence").notNull().default(0),
    reviewReasons: text("review_reasons").notNull().default("[]"),
    tenantId: text("tenant_id").notNull().default(""),
    plotId: text("plot_id").notNull().default(""),
    submissionId: text("submission_id").notNull().default(""),
    paymentId: text("payment_id").notNull().default(""),
    reviewedBy: text("reviewed_by").notNull().default(""),
    reviewedAt: text("reviewed_at").notNull().default(""),
    reviewNote: text("review_note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_mpesa_ing_agency_receipt")
      .on(table.agencyId, table.mpesaReceiptNumber)
      .where(sql`${table.mpesaReceiptNumber} <> ''`),
    uniqueIndex("uq_mpesa_ing_agency_hash")
      .on(table.agencyId, table.fallbackHash)
      .where(sql`${table.fallbackHash} <> ''`),
    index("idx_mpesa_ing_agency_status").on(table.agencyId, table.status),
    index("idx_mpesa_ing_tenant").on(table.tenantId),
    index("idx_mpesa_ing_created").on(table.createdAt),
  ]
);

/**
 * WhatsApp message log: outbound receipts/reminders/notices and inbound Cloud
 * API messages, with delivery status transitions (queued → sent → delivered →
 * read, or failed). `wa_message_id` is unique per workspace so a retried
 * webhook delivery can never be processed twice.
 */
export const whatsappMessages = pgTable(
  "whatsapp_messages",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    /** inbound | outbound */
    direction: text("direction").notNull().default("outbound"),
    waMessageId: text("wa_message_id").notNull().default(""),
    /** payment | reminder | notice | chat | "" */
    relatedType: text("related_type").notNull().default(""),
    relatedId: text("related_id").notNull().default(""),
    recipientPhone: text("recipient_phone").notNull().default(""),
    templateName: text("template_name").notNull().default(""),
    bodyPreview: text("body_preview").notNull().default(""),
    /** queued | sent | delivered | read | failed */
    status: text("status").notNull().default("queued"),
    error: text("error").notNull().default(""),
    /** cloud | manual | webhook */
    provider: text("provider").notNull().default("cloud"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_wa_msg_agency_message")
      .on(table.agencyId, table.waMessageId)
      .where(sql`${table.waMessageId} <> ''`),
    index("idx_wa_msg_agency_status").on(table.agencyId, table.status),
    index("idx_wa_msg_related").on(table.relatedType, table.relatedId),
    index("idx_wa_msg_created").on(table.createdAt),
  ]
);

/**
 * Formal notices to vacate / breach notices served on a tenant.
 *
 * `notice_ref` is human-quotable (ANR/NTV/2026-001) and unique per workspace so
 * an agent, tenant and caretaker can all refer to the same document. Date maths
 * (`vacate_date = issue_date + notice_days`) is stored, not recomputed, because
 * a notice is a legal document: later edits to the tenant must not move it.
 */
export const evictionNotices = pgTable(
  "eviction_notices",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .default("ambua-nest-agency")
      .references(() => agencies.id, { onDelete: "cascade" }),
    noticeRef: text("notice_ref").notNull(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** The "property" in Kenyan tenancy language — this system's `plots`. */
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    /** Snapshot of the unit label at issue time (units are strings here). */
    unitNumber: text("unit_number").notNull().default(""),
    /** non_payment | chronic_late_payment | utility_arrears | subletting | … */
    breachCategory: text("breach_category").notNull().default("non_payment"),
    breachDetails: text("breach_details").notNull().default(""),
    noticeDays: integer("notice_days").notNull().default(30),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    vacateDate: date("vacate_date", { mode: "string" }).notNull(),
    /** Rent arrears at the moment the notice was served (evidence snapshot). */
    arrearsSnapshot: numeric("arrears_snapshot", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    waterArrearsSnapshot: numeric("water_arrears_snapshot", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    /** whatsapp | copied | printed */
    deliveryChannel: text("delivery_channel").notNull().default("whatsapp"),
    whatsappMessageId: text("whatsapp_message_id").notNull().default(""),
    /** draft | sent | remedied | vacated | escalated */
    status: text("status").notNull().default("draft"),
    noticeBody: text("notice_body").notNull().default(""),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    remediedAt: timestamp("remedied_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_eviction_notices_agency_ref").on(
      table.agencyId,
      table.noticeRef
    ),
    index("idx_eviction_notices_tenant").on(table.tenantId),
    index("idx_eviction_notices_status").on(table.status),
    index("idx_eviction_notices_agency").on(table.agencyId),
    index("idx_eviction_notices_plot").on(table.plotId),
    index("idx_eviction_notices_created").on(table.createdAt),
  ]
);

/**
 * Water bill / arrears reminder log.
 *
 * Every reminder is written here — including the ones delivered by hand
 * (`delivery_channel = 'copied'`) — so a plot office can prove a tenant was
 * told about a balance and when.
 */
export const waterReminders = pgTable(
  "water_reminders",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .default("ambua-nest-agency")
      .references(() => agencies.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    unitNumber: text("unit_number").notNull().default(""),
    /** new_bill | unsettled_arrears */
    reminderType: text("reminder_type").notNull().default("new_bill"),
    billingMonth: text("billing_month").notNull().default(""),
    currentBillAmount: numeric("current_bill_amount", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    arrearsAmount: numeric("arrears_amount", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    totalWaterDue: numeric("total_water_due", {
      precision: 12,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    /** whatsapp | copied */
    deliveryChannel: text("delivery_channel").notNull().default("whatsapp"),
    whatsappMessageId: text("whatsapp_message_id").notNull().default(""),
    messageBody: text("message_body").notNull().default(""),
    /** sent | settled */
    status: text("status").notNull().default("sent"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_water_reminders_tenant").on(table.tenantId),
    index("idx_water_reminders_agency").on(table.agencyId),
    index("idx_water_reminders_plot").on(table.plotId),
    index("idx_water_reminders_status").on(table.status),
    index("idx_water_reminders_created").on(table.createdAt),
  ]
);

/**
 * Shareable 30-day trial invite (super admin → prospective agency).
 *
 * Only the hash of the token is useless here because the invite link has to be
 * shown/copied by the super admin after creation, so the plaintext token is
 * stored — it is single-use, expiring, and revocable by deleting the row.
 */
/**
 * Office staff logins (multi-staff agencies).
 *
 * Every row belongs to exactly one `agency_id`; the CEO (`agency_owner`) creates
 * them from `/settings/team`. Portal roles (caretaker/landlord/tenant) do NOT
 * live here — they keep using access codes / portal links.
 */
export const agencyUsers = pgTable(
  "agency_users",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull().default(""),
    /** `agency_owner` (CEO) | `office_manager` | `field_agent`. */
    role: text("role").notNull().default("field_agent"),
    /** scrypt hash — see `src/lib/agency-auth.ts`. */
    passwordHash: text("password_hash").notNull().default(""),
    /** `active` | `suspended`. */
    status: text("status").notNull().default("active"),
    /**
     * TRUE while the account still carries the temporary password the CEO
     * issued: the staff member is asked to set a private password at
     * `/settings/account` on first sign-in.
     */
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    createdByUserId: text("created_by_user_id").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_agency_users_agency").on(table.agencyId),
    uniqueIndex("idx_agency_users_email").on(table.email),
    index("idx_agency_users_role").on(table.role),
  ]
);

/**
 * Maker-Checker staging area.
 *
 * A `field_agent` never writes to the live ledger: the submitted payload is
 * parked here as `pending_approval` until the CEO (`agency_owner`) approves
 * (the payload is replayed through the normal write path) or rejects it with a
 * note. Rows are never deleted — the register is the audit trail.
 */
export const pendingApprovals = pgTable(
  "pending_approvals",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** `tenant` | `payment` | `plot` | `adjustment` | `eviction`. */
    kind: text("kind").notNull(),
    /** `pending_approval` | `approved` | `rejected`. */
    status: text("status").notNull().default("pending_approval"),
    /** Human summary shown in the CEO queue. */
    summary: text("summary").notNull().default(""),
    /** Submitted request body (JSON), replayed verbatim on approval. */
    payload: text("payload").notNull().default("{}"),
    /** Route that captured the submission, e.g. `/api/payments` or `/api/mpesa`. */
    source: text("source").notNull().default(""),
    /** Target record id for update-style kinds (adjustment). */
    targetId: text("target_id").notNull().default(""),
    plotId: text("plot_id").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    submittedByUserId: text("submitted_by_user_id").notNull().default(""),
    submittedByName: text("submitted_by_name").notNull().default(""),
    reviewedByUserId: text("reviewed_by_user_id").notNull().default(""),
    reviewedByName: text("reviewed_by_name").notNull().default(""),
    reviewedAt: text("reviewed_at").notNull().default(""),
    reviewNote: text("review_note").notNull().default(""),
    /** Id of the record created by the approved replay. */
    appliedEntityId: text("applied_entity_id").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_pending_approvals_agency").on(table.agencyId),
    index("idx_pending_approvals_status").on(table.status),
    index("idx_pending_approvals_kind").on(table.kind),
    index("idx_pending_approvals_submitter").on(table.submittedByUserId),
    index("idx_pending_approvals_created").on(table.createdAt),
  ]
);

export const agencyInvites = pgTable(
  "agency_invites",
  {
    id: text("id").primaryKey(),
    inviteToken: text("invite_token").notNull(),
    invitedAgencyName: text("invited_agency_name").notNull().default(""),
    invitedPhone: text("invited_phone").notNull().default(""),
    invitedEmail: text("invited_email").notNull().default(""),
    trialDays: integer("trial_days").notNull().default(30),
    usedByAgencyId: text("used_by_agency_id").notNull().default(""),
    usedAt: timestamp("used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().default(""),
    revokedAt: text("revoked_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_agency_invites_token").on(table.inviteToken),
    index("idx_agency_invites_created").on(table.createdAt),
  ]
);

/**
 * Tokenized, plot-scoped portal links for caretakers and landlords.
 *
 * Unlike `portal_access_codes` (a typed 8-character code bound to a role name),
 * these are long tokens embedded in a URL that an agency admin can send over
 * WhatsApp and revoke at will. `tokenHash` is what is stored; the plaintext is
 * returned once at creation time.
 */
export const portalAccessLinks = pgTable(
  "portal_access_links",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /**
     * Plaintext token, kept only so the agency admin can re-copy an existing
     * link from the "Caretaker & Landlord Links" manager. It is a scoped,
     * revocable, read-mostly credential — never a session token.
     */
    token: text("token").notNull().default(""),
    /** caretaker | landlord | tenant */
    role: text("role").notNull().default("caretaker"),
    recipientName: text("recipient_name").notNull().default(""),
    recipientPhone: text("recipient_phone").notNull().default(""),
    /** Required for caretaker links (single plot) and tenant links (tenant's plot). */
    plotId: text("plot_id").notNull().default(""),
    /** Required for tenant links (single active tenancy). */
    tenantId: text("tenant_id").notNull().default(""),
    /** JSON array of plot ids for landlord links. */
    plotIdsJson: text("plot_ids_json").notNull().default("[]"),
    /** JSON object of booleans, e.g. {"water_bills":true,"maintenance":true}. */
    permissionsJson: text("permissions_json").notNull().default("{}"),
    isActive: boolean("is_active").notNull().default(true),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    accessCount: integer("access_count").notNull().default(0),
    createdBy: text("created_by").notNull().default(""),
    revokedAt: text("revoked_at").notNull().default(""),
    // ---- WhatsApp delivery of the *current* token ---------------------------
    /** '' (never attempted) | `sending` | `sent` | `failed` | `skipped_no_phone`. */
    deliveryStatus: text("delivery_status").notNull().default(""),
    deliveryError: text("delivery_error").notNull().default(""),
    deliveryPhone: text("delivery_phone").notNull().default(""),
    /** `text` (inside the 24h window) or `template`. */
    deliveryChannel: text("delivery_channel").notNull().default(""),
    /** Meta message id, so a later "failed" callback can correct the status. */
    deliveryMessageId: text("delivery_message_id").notNull().default(""),
    deliveryAt: timestamp("delivery_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_portal_links_token").on(table.tokenHash),
    index("idx_portal_links_agency").on(table.agencyId),
    index("idx_portal_links_plot").on(table.plotId),
    index("idx_portal_links_tenant").on(table.tenantId),
    index("idx_portal_links_role").on(table.role),
  ]
);

/** Maintenance ticket raised from a caretaker portal link (or the admin UI). */
export const maintenanceRequests = pgTable(
  "maintenance_requests",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    unitNumber: text("unit_number").notNull().default(""),
    reportedByLinkId: text("reported_by_link_id").notNull().default(""),
    reportedByName: text("reported_by_name").notNull().default(""),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    /** low | medium | high */
    priority: text("priority").notNull().default("medium"),
    /** open | in_progress | resolved */
    status: text("status").notNull().default("open"),
    // ---- Three-party vendor dispatch (migration 0032) ----------------------
    /** Service provider assigned or dispatched to this repair (NULL = none). */
    vendorId: text("vendor_id").references(() => vendors.id, { onDelete: "set null" }),
    /** Quoted KES cost (NULL = not estimated yet). */
    estimatedCostKes: numeric("estimated_cost_kes", {
      precision: 12,
      scale: 2,
      mode: "number",
    }),
    /** Final KES cost charged by the fundi (NULL = not invoiced yet). */
    actualCostKes: numeric("actual_cost_kes", {
      precision: 12,
      scale: 2,
      mode: "number",
    }),
    /** When the agency admin/agent was alerted about this repair. */
    agentNotifiedAt: timestamp("agent_notified_at", { withTimezone: true }),
    /** When the landlord was alerted (portal + WhatsApp queue). */
    landlordNotifiedAt: timestamp("landlord_notified_at", { withTimezone: true }),
    /** When the service provider was sent the job. */
    vendorDispatchedAt: timestamp("vendor_dispatched_at", { withTimezone: true }),
    /**
     * `pending` | `approved` | `auto_approved_under_limit` |
     * `landlord_self_handling`
     */
    landlordApprovalStatus: text("landlord_approval_status")
      .notNull()
      .default("pending"),
    /**
     * Service-provider payment mode snapshotted from the property's effective
     * setting when the ticket is created. An admin may change it later if the
     * agreed terms change; it is never recomputed silently.
     */
    settlementMode: text("settlement_mode").notNull().default("landlord_direct"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_maintenance_agency").on(table.agencyId),
    index("idx_maintenance_plot").on(table.plotId),
    index("idx_maintenance_status").on(table.status),
    index("idx_maintenance_created").on(table.createdAt),
  ]
);

export type MpesaIngestionEventRow = typeof mpesaIngestionEvents.$inferSelect;
export type WhatsAppMessageRow = typeof whatsappMessages.$inferSelect;
export type EvictionNoticeRow = typeof evictionNotices.$inferSelect;
export type AgencyInviteRow = typeof agencyInvites.$inferSelect;
export type PortalAccessLinkRow = typeof portalAccessLinks.$inferSelect;
export type MaintenanceRequestRow = typeof maintenanceRequests.$inferSelect;
export type WaterReminderRow = typeof waterReminders.$inferSelect;

export type MpesaSubmissionRow = typeof mpesaSubmissions.$inferSelect;
export type BankMessageRow = typeof bankMessages.$inferSelect;
export type ReminderScheduleRow = typeof reminderSchedules.$inferSelect;
export type ReminderRunRow = typeof reminderRuns.$inferSelect;
export type SystemNotificationRow = typeof systemNotifications.$inferSelect;
export type RemittanceRow = typeof remittances.$inferSelect;
export type TenantMessageRow = typeof tenantMessages.$inferSelect;
export type BackupLogRow = typeof backupLogs.$inferSelect;

// ---------------------------------------------------------------------------
// Phase 2 — commission proofs, landlord management agreements, receipt
// verification tokens (see sql/002_phase2_upgrades.sql)
// ---------------------------------------------------------------------------

/**
 * Commission proof paste ledger.
 *
 * Every "commission paid" M-Pesa proof pasted against a remittance is stored
 * verbatim here — the immutable witness behind the agency counter-stamp.
 */
export const commissionProofs = pgTable(
  "commission_proofs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    remittanceId: text("remittance_id").notNull().default(""),
    plotId: text("plot_id").notNull().default(""),
    billingPeriod: text("billing_period").notNull().default(""),
    rawMessage: text("raw_message").notNull().default(""),
    mpesaCode: text("mpesa_code").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    messageAt: text("message_at").notNull().default(""),
    verifiedBy: text("verified_by").notNull().default(""),
    verifiedAt: text("verified_at").notNull().default(""),
    stampLabel: text("stamp_label")
      .notNull()
      .default("COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY"),
    // ---- Ledger direction & receipt matching (migration 0018) --------------
    /** `COMMISSION_RECEIVED`: money received into Till 9597373 against the month's COMMISSION_DUE. */
    entryType: text("entry_type").notNull().default("COMMISSION_RECEIVED"),
    /** `matched` (covers the balance) | `partial` (short) | `overpaid` (excess) | `duplicate`. */
    matchStatus: text("match_status").notNull().default("matched"),
    needsReview: boolean("needs_review").notNull().default(false),
    reviewReason: text("review_reason").notNull().default(""),
    /** COMMISSION_DUE snapshot (landlord's receivable) when this receipt was recorded. */
    dueAmount: doublePrecision("due_amount").notNull().default(0),
    /** Payer or greeting name from the message, never the agency's own Till holder. */
    landlordHint: text("landlord_hint").notNull().default(""),
    /** Account or unit typed in the message. */
    propertyHint: text("property_hint").notNull().default(""),
    /** SHA-256 of the normalised message, for replay detection. */
    messageHash: text("message_hash").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_commission_proofs_agency").on(table.agencyId),
    index("idx_commission_proofs_remittance").on(table.remittanceId),
    index("idx_commission_proofs_code").on(table.mpesaCode),
    index("idx_commission_proofs_plot_period").on(table.agencyId, table.plotId, table.billingPeriod),
    index("idx_commission_proofs_hash").on(table.agencyId, table.messageHash),
  ]
);

/**
 * Landlord management agreement with e-signature.
 *
 * `documentHash` is the immutable fingerprint of the agreement body at signing
 * time; any later edit invalidates it, which is what makes the signed A4 copy
 * verifiable.
 */
export const landlordAgreements = pgTable(
  "landlord_agreements",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    landlordName: text("landlord_name").notNull().default(""),
    landlordPhone: text("landlord_phone").notNull().default(""),
    landlordIdRef: text("landlord_id_ref").notNull().default(""),
    plotIdsJson: text("plot_ids_json").notNull().default("[]"),
    plotNamesJson: text("plot_names_json").notNull().default("[]"),
    managementFeeRate: doublePrecision("management_fee_rate")
      .notNull()
      .default(5),
    /** Flat monthly fee; 0 while `managementFeeRate` applies. */
    managementFeeFlat: doublePrecision("management_fee_flat").notNull().default(0),
    payoutDay: integer("payout_day").notNull().default(11),
    collectionMode: text("collection_mode").notNull().default("agency_collected_remit"),
    /** "15th–16th of the following month"; empty on older agreements. */
    settlementLabel: text("settlement_label").notNull().default(""),
    payoutRules: text("payout_rules").notNull().default(""),
    status: text("status").notNull().default("pending_signature"),
    signToken: text("sign_token").notNull().default(""),
    signTokenHash: text("sign_token_hash").notNull().default(""),
    signerName: text("signer_name").notNull().default(""),
    signerPhone: text("signer_phone").notNull().default(""),
    signatureData: text("signature_data").notNull().default(""),
    signatureMethod: text("signature_method").notNull().default(""),
    signedAt: text("signed_at").notNull().default(""),
    documentHash: text("document_hash").notNull().default(""),
    signedIpHash: text("signed_ip_hash").notNull().default(""),
    effectiveFrom: text("effective_from").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_landlord_agreements_agency").on(table.agencyId),
    index("idx_landlord_agreements_status").on(table.status),
    index("idx_landlord_agreements_token_hash").on(table.signTokenHash),
  ]
);

/**
 * Scoped, revocable receipt-verification tokens.
 *
 * A token resolves to exactly one payment: a tenant can prove a receipt is
 * genuine without learning anything about other units on the plot.
 */
export const receiptVerifications = pgTable(
  "receipt_verifications",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    paymentId: text("payment_id").notNull().default(""),
    tokenHash: text("token_hash").notNull().default(""),
    scope: text("scope").notNull().default("receipt"),
    issuedBy: text("issued_by").notNull().default(""),
    expiresAt: text("expires_at").notNull().default(""),
    revokedAt: text("revoked_at").notNull().default(""),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: text("last_viewed_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_receipt_verifications_hash").on(table.tokenHash),
    index("idx_receipt_verifications_payment").on(table.paymentId),
  ]
);

export type CommissionProofRow = typeof commissionProofs.$inferSelect;
export type LandlordAgreementRow = typeof landlordAgreements.$inferSelect;
export type ReceiptVerificationRow = typeof receiptVerifications.$inferSelect;

/**
 * Per-agency WhatsApp Business connection (multi-tenant).
 *
 * One row per `agency_id`. Credentials are stored AES-256-GCM encrypted
 * (`*_enc` columns, see `src/lib/whatsapp-crypto.ts`) and are NEVER rendered
 * back to the browser. `webhook_routing_key` is the unguessable path segment
 * the agency pastes into Meta's Callback URL:
 *
 *     https://<host>/api/whatsapp/webhook/<webhook_routing_key>
 *
 * Inbound traffic is routed strictly by `phone_number_id` / `waba_id` first and
 * by this key second — an agency's messages can never be attributed to another
 * agency (and external agencies never inherit Ambua Nest's platform number).
 */
export const whatsappConnections = pgTable(
  "whatsapp_connections",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** `meta_cloud` | `twilio` | `custom` */
    provider: text("provider").notNull().default("meta_cloud"),
    /** Meta `phone_number_id` — the primary routing key for inbound events. */
    phoneNumberId: text("phone_number_id").notNull().default(""),
    /** WhatsApp Business Account id (Meta `entry.id`). */
    wabaId: text("waba_id").notNull().default(""),
    /** Human-readable number as shown in WhatsApp Manager (+254 7…). */
    displayPhoneNumber: text("display_phone_number").notNull().default(""),
    /** `not_configured` | `pending` | `connected` | `error` | `disabled` */
    status: text("status").notNull().default("not_configured"),
    /** Callback routing key — unique per agency, rotates on demand. */
    webhookRoutingKey: text("webhook_routing_key").notNull().default(""),
    /** AES-256-GCM ciphertexts. Empty string = not set. */
    accessTokenEnc: text("access_token_enc").notNull().default(""),
    appSecretEnc: text("app_secret_enc").notNull().default(""),
    verifyTokenEnc: text("verify_token_enc").notNull().default(""),
    apiVersion: text("api_version").notNull().default("v21.0"),
    /** Last inbound event / last send problem, for the Settings health card. */
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    lastError: text("last_error").notNull().default(""),
    verifiedAt: text("verified_at").notNull().default(""),
    createdByUserId: text("created_by_user_id").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    updatedByUserId: text("updated_by_user_id").notNull().default(""),
    updatedByName: text("updated_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_wa_connections_agency").on(table.agencyId),
    uniqueIndex("uq_wa_connections_phone_number_id")
      .on(table.phoneNumberId)
      .where(sql`${table.phoneNumberId} <> ''`),
    uniqueIndex("uq_wa_connections_routing_key")
      .on(table.webhookRoutingKey)
      .where(sql`${table.webhookRoutingKey} <> ''`),
    index("idx_wa_connections_status").on(table.status),
  ]
);

/**
 * Agency-scoped auto-reply rules for inbound WhatsApp traffic.
 *
 * Business hours, after-hours text, fallback text and opt-out keywords are all
 * per `agency_id`: a message arriving on one agency's number is answered with
 * that agency's wording only.
 */
export const whatsappAutomation = pgTable(
  "whatsapp_automation",
  {
    agencyId: text("agency_id").primaryKey(),
    autoReplyEnabled: boolean("auto_reply_enabled").notNull().default(true),
    businessHoursEnabled: boolean("business_hours_enabled").notNull().default(true),
    /** ISO weekday numbers, 1 = Monday … 7 = Sunday. */
    businessDays: text("business_days").notNull().default("1,2,3,4,5"),
    /** `HH:MM` in `timezone`. */
    businessStart: text("business_start").notNull().default("08:00"),
    businessEnd: text("business_end").notNull().default("17:00"),
    timezone: text("timezone").notNull().default("Africa/Nairobi"),
    afterHoursText: text("after_hours_text")
      .notNull()
      .default(
        "Thank you for contacting Ambua Nest Realty. Our office is closed right now — we will reply when we open."
      ),
    fallbackText: text("fallback_text")
      .notNull()
      .default("Thank you for contacting Ambua Nest Realty. A member of our team will get back to you shortly."),
    optOutEnabled: boolean("opt_out_enabled").notNull().default(true),
    /** Comma-separated keywords, matched case-insensitively on the whole text. */
    optOutKeywords: text("opt_out_keywords").notNull().default("STOP,UNSUBSCRIBE,STOP ALL"),
    optOutReplyText: text("opt_out_reply_text")
      .notNull()
      .default("You have been unsubscribed from automated WhatsApp messages. Reply START to resume."),
    updatedByUserId: text("updated_by_user_id").notNull().default(""),
    updatedByName: text("updated_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("idx_wa_automation_agency").on(table.agencyId)]
);

/** Numbers that asked an agency to stop automated WhatsApp messages. */
export const whatsappOptOuts = pgTable(
  "whatsapp_opt_outs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** Normalised MSISDN (2547…). */
    phone: text("phone").notNull(),
    /** `opt_out` | `opt_in` */
    state: text("state").notNull().default("opt_out"),
    reason: text("reason").notNull().default(""),
    source: text("source").notNull().default("webhook"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_wa_opt_out_agency_phone").on(table.agencyId, table.phone),
    index("idx_wa_opt_out_state").on(table.agencyId, table.state),
  ]
);

/**
 * Outbound queue: receipts, reminders, notices and chat replies, one row per
 * attempt, scoped to the sending agency.
 *
 * The row is written BEFORE the HTTP call so a crash still leaves a queue entry,
 * and `whatsapp_messages` remains the delivery log that Meta's status callbacks
 * advance. `template_status` snapshots the approved-template state at send time
 * (`not_applicable` for free-form text inside the 24-hour window).
 */
export const whatsappOutboundQueue = pgTable(
  "whatsapp_outbound_queue",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** receipt | reminder | notice | chat | other */
    kind: text("kind").notNull().default("other"),
    recipientPhone: text("recipient_phone").notNull().default(""),
    bodyPreview: text("body_preview").notNull().default(""),
    templateName: text("template_name").notNull().default(""),
    /** `not_applicable` | `unknown` | `pending` | `approved` | `rejected` | `paused` */
    templateStatus: text("template_status").notNull().default("not_applicable"),
    /** queued | sending | sent | failed | suppressed | cancelled */
    status: text("status").notNull().default("queued"),
    /** Provider config used: `agency` (own WABA) | `platform` | `none`. */
    credentialSource: text("credential_source").notNull().default("none"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    waMessageId: text("wa_message_id").notNull().default(""),
    relatedType: text("related_type").notNull().default(""),
    relatedId: text("related_id").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_wa_queue_agency_status").on(table.agencyId, table.status),
    index("idx_wa_queue_agency_kind").on(table.agencyId, table.kind),
    index("idx_wa_queue_created").on(table.createdAt),
  ]
);

/**
 * Approved-template registry, per agency.
 *
 * Meta approves templates per WABA, so status is tracked per `agency_id` and
 * surfaced next to every queued message. `unknown` means "not synced yet".
 */
export const whatsappTemplates = pgTable(
  "whatsapp_templates",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    name: text("name").notNull(),
    languageCode: text("language_code").notNull().default("en"),
    /** `UTILITY` | `MARKETING` | `AUTHENTICATION` */
    category: text("category").notNull().default("UTILITY"),
    /** `approved` | `pending` | `rejected` | `paused` | `unknown` */
    status: text("status").notNull().default("unknown"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_wa_templates_agency_name_lang").on(
      table.agencyId,
      table.name,
      table.languageCode
    ),
    index("idx_wa_templates_agency_status").on(table.agencyId, table.status),
  ]
);

/**
 * Per-agency WhatsApp Business *channels* (migration 0037).
 *
 * A workspace can attach more than one Meta channel (a main number, a
 * house-hunting line, a sandbox number). `phone_number_id` is the inbound
 * routing key and is globally UNIQUE, so an event resolves to exactly one
 * agency; `waba_id` is the secondary key. `encrypted_access_token` is
 * AES-256-GCM ciphertext keyed ONLY by `WHATSAPP_TOKEN_ENC_KEY` (never the
 * webhook app secret, never an OTP HMAC key) and `key_version` records which
 * key wrapped it. `is_active = FALSE` stops routing; `is_sandbox_only = TRUE`
 * marks a test channel that must never deliver a live customer message,
 * invoice, balance, receipt or payout note.
 */
export const agencyWhatsappChannels = pgTable(
  "agency_whatsapp_channels",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** Meta WhatsApp Business Account id (webhook `entry.id`). */
    wabaId: text("waba_id").notNull().default(""),
    /** Meta `metadata.phone_number_id` — the strict inbound routing key. */
    phoneNumberId: text("phone_number_id").notNull(),
    /** Human number as displayed in WhatsApp Manager (+254 7…). */
    displayPhone: text("display_phone").notNull().default(""),
    /** AES-256-GCM ciphertext from `WHATSAPP_TOKEN_ENC_KEY`. Never plaintext. */
    encryptedAccessToken: text("encrypted_access_token").notNull().default(""),
    /** Which key version wrapped the token, so rotation can re-wrap safely. */
    keyVersion: integer("key_version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    /** Sandbox channels never send live invoices/balances to real customers. */
    isSandboxOnly: boolean("is_sandbox_only").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_agency_wa_channels_phone_number_id").on(table.phoneNumberId),
    index("idx_agency_wa_channels_agency").on(table.agencyId),
    index("idx_agency_wa_channels_waba").on(table.wabaId),
  ]
);

/**
 * WhatsApp OTP step-up challenges (migration 0037).
 *
 * Bound to `(agency_id, phone_e164, tenant_id)`: a code minted in one
 * workspace can never unlock another workspace's — or another tenant's —
 * account. Only an HMAC of the code is stored, keyed by
 * `WHATSAPP_OTP_HMAC_KEY`; `attempts`/`max_attempts` and `expires_at` bound
 * guessing and `locked_at` records when a challenge burned.
 */
export const whatsappOtpChallenges = pgTable(
  "whatsapp_otp_challenges",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** Normalised E.164 (`+2547…`). */
    phoneE164: text("phone_e164").notNull(),
    /** Tenant the challenge is bound to ("" for an unresolved sender). */
    tenantId: text("tenant_id").notNull().default(""),
    /** HMAC-SHA256 over (id, agency, phone, tenant, code). */
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    /** `pending` | `verified` | `expired` | `locked` */
    status: text("status").notNull().default("pending"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_whatsapp_otp_binding").on(
      table.agencyId,
      table.phoneE164,
      table.tenantId
    ),
    index("idx_whatsapp_otp_status").on(table.status, table.expiresAt),
  ]
);

export type AgencyWhatsAppChannelRow = typeof agencyWhatsappChannels.$inferSelect;
export type WhatsAppOtpChallengeRow = typeof whatsappOtpChallenges.$inferSelect;

export type WhatsAppConnectionRow = typeof whatsappConnections.$inferSelect;
export type WhatsAppAutomationRow = typeof whatsappAutomation.$inferSelect;
export type WhatsAppOptOutRow = typeof whatsappOptOuts.$inferSelect;
export type WhatsAppQueueRow = typeof whatsappOutboundQueue.$inferSelect;
export type WhatsAppTemplateRow = typeof whatsappTemplates.$inferSelect;

// ---------------------------------------------------------------------------
// Multi-rail payments, STK Push, landlord payouts, bulk intake, stage receipts
// ---------------------------------------------------------------------------

/**
 * Receiving accounts an agency offers (multi-rail).
 *
 * One agency can receive on several rails at once — its main Paybill, a Till,
 * a bank account, or cash at the desk. Each row is `agency_id`-scoped and the
 * `isDefault` row is what prompts print. `accountRefRule` holds the reference
 * convention (e.g. `HFCB` → `HFCB-<unit>`), never a secret.
 */
export const agencyReceivingAccounts = pgTable(
  "agency_receiving_accounts",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** `paybill` | `till` | `bank` | `cash` */
    rail: text("rail").notNull().default("paybill"),
    label: text("label").notNull().default(""),
    /** Paybill / Till business number. */
    businessNo: text("business_no").notNull().default(""),
    /** Paybill account number (or a per-tenant override template). */
    accountNo: text("account_no").notNull().default(""),
    /** Reference rule the tenant must type, e.g. `HFCB` or `AMBUA`. */
    accountRefRule: text("account_ref_rule").notNull().default(""),
    bankName: text("bank_name").notNull().default(""),
    bankCode: text("bank_code").notNull().default(""),
    bankAccountName: text("bank_account_name").notNull().default(""),
    bankAccountNumber: text("bank_account_number").notNull().default(""),
    /** TRUE for the rail prompts print first. */
    isDefault: boolean("is_default").notNull().default(false),
    /** Whether this rail can be prompted through STK Push. */
    stkCapable: boolean("stk_capable").notNull().default(false),
    active: boolean("active").notNull().default(true),
    notes: text("notes").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    updatedByName: text("updated_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_receiving_accounts_agency").on(table.agencyId, table.rail),
    index("idx_receiving_accounts_default").on(table.agencyId, table.isDefault),
  ]
);

/**
 * One Lipa Na M-Pesa Online (STK Push) attempt.
 *
 * `checkoutRequestId` is Meta-of-Daraja's idempotency key: the callback is
 * matched on it, and a second callback for the same id never posts a second
 * payment. `fallbackMode` records that a destination rail cannot be prompted
 * (e.g. a landlord's personal number) so staff send a manual/WhatsApp prompt.
 */
export const stkPushRequests = pgTable(
  "stk_push_requests",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    /** `penalty` | `rent` | `water` | `power` | `mixed` */
    chargeType: text("charge_type").notNull().default("rent"),
    amount: doublePrecision("amount").notNull().default(0),
    phone: text("phone").notNull().default(""),
    /** `till` | `paybill` | `landlord_number` */
    destination: text("destination").notNull().default("paybill"),
    destinationRef: text("destination_ref").notNull().default(""),
    accountReference: text("account_reference").notNull().default(""),
    /** `stk` (prompt sent) | `manual_whatsapp` (rail cannot STK). */
    fallbackMode: text("fallback_mode").notNull().default("stk"),
    /** `pending` | `paid` | `cancelled` | `timeout` | `failed` */
    status: text("status").notNull().default("pending"),
    merchantRequestId: text("merchant_request_id").notNull().default(""),
    checkoutRequestId: text("checkout_request_id").notNull().default(""),
    resultCode: text("result_code").notNull().default(""),
    resultDesc: text("result_desc").notNull().default(""),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull().default(""),
    /** Ledger row created once the receipt is confirmed. */
    paymentId: text("payment_id").notNull().default(""),
    attempts: integer("attempts").notNull().default(0),
    lastQueriedAt: timestamp("last_queried_at", { withTimezone: true }),
    requestedByName: text("requested_by_name").notNull().default(""),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    notes: text("notes").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Partial: manual-fallback rows have no CheckoutRequestID and must not
    // collide with each other.
    uniqueIndex("uq_stk_checkout_request")
      .on(table.agencyId, table.checkoutRequestId)
      .where(sql`${table.checkoutRequestId} <> ''`),
    index("idx_stk_agency_status").on(table.agencyId, table.status),
    index("idx_stk_agency_tenant").on(table.agencyId, table.tenantId),
    index("idx_stk_receipt").on(table.agencyId, table.mpesaReceiptNumber),
  ]
);

/**
 * A landlord payout batch: what one plot's landlord is owed for a period.
 *
 * Batches are the "agency-collected → remit" model. Direct-to-landlord plots
 * never create a payable; they create a commission settlement instead (the
 * landlord already holds the rent). Payout needs CEO approval and a reference
 * number before it can be marked paid.
 */
export const landlordPayoutBatches = pgTable(
  "landlord_payout_batches",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id").notNull().default(""),
    landlordName: text("landlord_name").notNull().default(""),
    landlordPhone: text("landlord_phone").notNull().default(""),
    billingPeriod: text("billing_period").notNull().default(""),
    /** `agency_collected_remit` | `direct_to_landlord` (commission settlement). */
    collectionMode: text("collection_mode").notNull().default("agency_collected_remit"),
    grossCollected: doublePrecision("gross_collected").notNull().default(0),
    rentCollected: doublePrecision("rent_collected").notNull().default(0),
    commissionRate: doublePrecision("commission_rate").notNull().default(0),
    commissionAmount: doublePrecision("commission_amount").notNull().default(0),
    expensesAmount: doublePrecision("expenses_amount").notNull().default(0),
    /** What the agency pays the landlord; 0 when the landlord collects the rent. */
    netLandlordPayable: doublePrecision("net_landlord_payable").notNull().default(0),
    /** What the landlord pays the agency; 0 when the agency collects the rent. */
    amountDueToAgency: doublePrecision("amount_due_to_agency").notNull().default(0),
    /** Paid so far towards whichever of the two applies. */
    settledAmount: doublePrecision("settled_amount").notNull().default(0),
    commissionType: text("commission_type").notNull().default("percent"),
    commissionFlat: doublePrecision("commission_flat").notNull().default(0),
    /** Expenses typed on the batch itself; itemised ones live in `plot_expenses`. */
    manualExpensesAmount: doublePrecision("manual_expenses_amount").notNull().default(0),
    /** Water collected in the period, as shown on the statement. */
    waterCollected: doublePrecision("water_collected").notNull().default(0),
    /** Power, service and penalty money collected in the period. */
    otherUtilitiesCollected: doublePrecision("other_utilities_collected")
      .notNull()
      .default(0),
    /** Whether the utility money is part of `net_landlord_payable`. */
    utilitiesRemitted: boolean("utilities_remitted").notNull().default(true),
    /** Tenant deposits in trust when the batch was built. Never paid out. */
    depositsHeldSnapshot: doublePrecision("deposits_held_snapshot").notNull().default(0),
    /** First and last day of the settlement window. */
    payoutDueDate: text("payout_due_date").notNull().default(""),
    settlementEndDate: text("settlement_end_date").notNull().default(""),
    /** `draft` | `pending_approval` | `approved` | `paid` | `rejected` */
    status: text("status").notNull().default("draft"),
    payoutRail: text("payout_rail").notNull().default(""),
    payoutDestination: text("payout_destination").notNull().default(""),
    referenceCode: text("reference_code").notNull().default(""),
    paidAt: text("paid_at").notNull().default(""),
    approvedByUserId: text("approved_by_user_id").notNull().default(""),
    approvedByName: text("approved_by_name").notNull().default(""),
    approvedAt: text("approved_at").notNull().default(""),
    rejectionReason: text("rejection_reason").notNull().default(""),
    note: text("note").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_payout_batch_plot_period").on(
      table.agencyId,
      table.plotId,
      table.billingPeriod
    ),
    index("idx_payout_batch_agency_status").on(table.agencyId, table.status),
  ]
);

/**
 * One pasted SMS / bank / M-Pesa line awaiting verification.
 *
 * Bulk paste creates rows here, auto-matches repeat payers by normalised phone
 * or name, and labels each row `verified`, `duplicate`, `unmatched` or
 * `mismatch_suspected`. Only `verified` rows post to the ledger.
 */
export const paymentIntakeRows = pgTable(
  "payment_intake_rows",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    batchId: text("batch_id").notNull().default(""),
    rawLine: text("raw_line").notNull().default(""),
    mpesaCode: text("mpesa_code").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    senderName: text("sender_name").notNull().default(""),
    senderPhone: text("sender_phone").notNull().default(""),
    accountReference: text("account_reference").notNull().default(""),
    paymentDate: text("payment_date").notNull().default(""),
    /** Rail detected from the line: `mpesa_paybill` | `mpesa_till` | `bank_transfer` … */
    detectedRail: text("detected_rail").notNull().default(""),
    matchedTenantId: text("matched_tenant_id").notNull().default(""),
    matchedPlotId: text("matched_plot_id").notNull().default(""),
    matchedTenantName: text("matched_tenant_name").notNull().default(""),
    matchStrategy: text("match_strategy").notNull().default("none"),
    /** `verified` | `duplicate` | `unmatched` | `mismatch_suspected` */
    status: text("status").notNull().default("unmatched"),
    reasons: text("reasons").notNull().default(""),
    ledgerAmount: doublePrecision("ledger_amount").notNull().default(0),
    paymentId: text("payment_id").notNull().default(""),
    submittedByRole: text("submitted_by_role").notNull().default("admin"),
    submittedByName: text("submitted_by_name").notNull().default(""),
    reviewedByName: text("reviewed_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_intake_agency_code_hash").on(
      table.agencyId,
      table.mpesaCode,
      table.rawLine
    ),
    index("idx_intake_agency_status").on(table.agencyId, table.status),
    index("idx_intake_batch").on(table.batchId),
  ]
);

/**
 * Immutable log of every 3-stage receipt transition.
 *
 * The unique key `(agency_id, payment_id, stage, submission_id)` is what makes
 * Stage 1/2/3 delivery idempotent: a retried caretaker submission or a double
 * approver click cannot emit a second receipt or a second rejection notice.
 */
export const receiptStageEvents = pgTable(
  "receipt_stage_events",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    paymentId: text("payment_id").notNull().default(""),
    submissionId: text("submission_id").notNull().default(""),
    /** `under_review` | `agency_reviewed` | `final_approved` | `voided` | `rejected` */
    stage: text("stage").notNull(),
    previousStage: text("previous_stage").notNull().default(""),
    actorRole: text("actor_role").notNull().default(""),
    actorName: text("actor_name").notNull().default(""),
    note: text("note").notNull().default(""),
    verificationCode: text("verification_code").notNull().default(""),
    /** `sent` | `failed` | `queued` | `not_requested` */
    noticeStatus: text("notice_status").notNull().default("not_requested"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_receipt_stage_event").on(
      table.agencyId,
      table.paymentId,
      table.stage,
      table.submissionId
    ),
    index("idx_receipt_stage_payment").on(table.paymentId),
    index("idx_receipt_stage_agency").on(table.agencyId, table.stage),
  ]
);

/**
 * Signature & stamp vault.
 *
 * One row per signer inside an agency: the agency's own Managing Agent
 * signature, every landlord's signature + custom stamp, and (optionally) a
 * tenant's saved signature. `signer_key` is `''` for the agency, the normalized
 * landlord name for landlords, and the tenant id for tenants — so the unique
 * index keeps exactly one live signature per signer per agency.
 *
 * Images are PNG data URLs (transparent), capped server-side. Nothing here is
 * ever exposed across agencies: every read is `agency_id`-scoped.
 */
export const signatureVault = pgTable(
  "signature_vault",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** `agency` | `landlord` | `tenant` */
    signerType: text("signer_type").notNull().default("agency"),
    /** `''` (agency) | normalized landlord name | tenant id. */
    signerKey: text("signer_key").notNull().default(""),
    signerName: text("signer_name").notNull().default(""),
    signatureTitle: text("signature_title").notNull().default(""),
    /** Transparent PNG data URL, or `''` when the signer only types their name. */
    signatureUrl: text("signature_url").notNull().default(""),
    /** `typed` | `drawn` | `uploaded` | `''` */
    signatureKind: text("signature_kind").notNull().default(""),
    typedSignature: text("typed_signature").notNull().default(""),
    /** `none` | `vector` | `image` */
    stampMode: text("stamp_mode").notNull().default("none"),
    stampImageUrl: text("stamp_image_url").notNull().default(""),
    /** e.g. `BENOM ENTERPRISES` — the entity stamped on the document. */
    stampEntityName: text("stamp_entity_name").notNull().default(""),
    stampTagline: text("stamp_tagline").notNull().default(""),
    stampRegistration: text("stamp_registration").notNull().default(""),
    stampBoxText: text("stamp_box_text").notNull().default(""),
    stampColor: text("stamp_color").notNull().default("#0F3D2E"),
    stampRotation: integer("stamp_rotation").notNull().default(-6),
    stampOpacity: doublePrecision("stamp_opacity").notNull().default(0.9),
    savedAt: text("saved_at").notNull().default(""),
    savedByName: text("saved_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_signature_vault_signer").on(
      table.agencyId,
      table.signerType,
      table.signerKey
    ),
    index("idx_signature_vault_agency").on(table.agencyId, table.signerType),
  ]
);

/**
 * E-signing documents: tenancy agreements and property management agreements.
 *
 * `payload_json` is an immutable snapshot of the terms taken at issue time, and
 * `document_hash` is its SHA-256. Once every party has signed the document is
 * `executed` and `locked`; any edit then requires `voided` + a re-issued
 * document, so a signed agreement can never quietly change.
 */
export const esignDocuments = pgTable(
  "esign_documents",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** `tenancy` | `management` */
    docType: text("doc_type").notNull().default("tenancy"),
    reference: text("reference").notNull().default(""),
    title: text("title").notNull().default(""),
    plotId: text("plot_id").notNull().default(""),
    tenantId: text("tenant_id").notNull().default(""),
    landlordName: text("landlord_name").notNull().default(""),
    /** draft | pending_agency | pending_landlord | pending_tenant | executed | voided */
    status: text("status").notNull().default("draft"),
    payloadJson: text("payload_json").notNull().default("{}"),
    termsText: text("terms_text").notNull().default(""),
    documentHash: text("document_hash").notNull().default(""),
    /** Legacy `agreements.id` this document mirrors, when applicable. */
    agreementId: text("agreement_id").notNull().default(""),
    version: integer("version").notNull().default(1),
    issuedAt: text("issued_at").notNull().default(""),
    executedAt: text("executed_at").notNull().default(""),
    voidedAt: text("voided_at").notNull().default(""),
    voidReason: text("void_reason").notNull().default(""),
    locked: boolean("locked").notNull().default(false),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_esign_reference").on(table.agencyId, table.reference),
    index("idx_esign_agency_status").on(table.agencyId, table.status),
    index("idx_esign_plot").on(table.plotId),
    index("idx_esign_tenant").on(table.tenantId),
  ]
);

/**
 * Tokenized, expiring signing links — one per party per document.
 *
 * Only the SHA-256 of the token is stored, so a database leak cannot be replayed
 * against the public signing endpoint.
 */
export const esignTokens = pgTable(
  "esign_tokens",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => esignDocuments.id, { onDelete: "cascade" }),
    /** `agency` | `landlord` | `tenant` */
    party: text("party").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** Last 6 characters, so the office can tell links apart. */
    tokenTail: text("token_tail").notNull().default(""),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    usedAt: text("used_at").notNull().default(""),
    revokedAt: text("revoked_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_esign_token_hash").on(table.tokenHash),
    index("idx_esign_token_document").on(table.documentId, table.party),
  ]
);

/**
 * Append-only signing audit trail.
 *
 * A row is never updated or deleted: it captures who signed, in what role, the
 * exact signature/stamp snapshot they signed with, when, from which IP and user
 * agent, and the document hash at the moment of signing. The unique key
 * `(document_id, party)` is what stops a party signing the same document twice.
 */
export const esignSignatures = pgTable(
  "esign_signatures",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => esignDocuments.id, { onDelete: "cascade" }),
    /** `agency` | `landlord` | `tenant` */
    party: text("party").notNull(),
    signerName: text("signer_name").notNull().default(""),
    signerRole: text("signer_role").notNull().default(""),
    /** `typed` | `drawn` | `uploaded` | `vault` */
    signatureKind: text("signature_kind").notNull().default("typed"),
    /** PNG data URL or the typed name — the exact thing that was signed. */
    signatureSnapshot: text("signature_snapshot").notNull().default(""),
    /** JSON snapshot of the stamp used at signing time (never re-read live). */
    stampSnapshotJson: text("stamp_snapshot_json").notNull().default("{}"),
    /** Document hash at the moment of signing (tamper evidence). */
    documentHash: text("document_hash").notNull().default(""),
    signatureHash: text("signature_hash").notNull().default(""),
    tokenId: text("token_id").notNull().default(""),
    ip: text("ip").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_esign_signature_party").on(table.documentId, table.party),
    index("idx_esign_signature_agency").on(table.agencyId, table.documentId),
  ]
);

/* ------------------------------------------------------------------------- */
/* Utility billing v2 — metering modes, shared-bill splits, payment proofs    */
/* and per-period dispatch tracking. All rows are agency-scoped: a shared     */
/* master bill, a reading or an M-Pesa proof can never cross workspaces.      */
/* ------------------------------------------------------------------------- */

/**
 * One plot × kind × billing period capture of a *shared* bill (or the
 * end-of-month postpaid KPLC bill before it is split). Holds the master total,
 * optional master meter readings, the split method, the KPLC account/meter and
 * the raw SMS the office pasted, so the exact `Total ÷ Units = Share` formula
 * can be re-derived months later.
 */
export const utilityBillPeriods = pgTable(
  "utility_bill_periods",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id").notNull(),
    /** `water` | `power` */
    kind: text("kind").notNull(),
    /** `YYYY-MM` billing period the master bill belongs to. */
    billingPeriod: text("billing_period").notNull(),
    /** `shared_master_meter` | `postpaid_shared_split` */
    mode: text("mode").notNull().default(""),
    /** Master plot bill total the utility company charged. */
    masterTotal: numeric("master_total", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    masterPrevReading: numeric("master_prev_reading", {
      precision: 14,
      scale: 3,
      mode: "number",
    }),
    masterCurrReading: numeric("master_curr_reading", {
      precision: 14,
      scale: 3,
      mode: "number",
    }),
    /** `equal` (across occupied units) | `custom` (occupant weights). */
    splitMethod: text("split_method").notNull().default("equal"),
    /** KPLC account / meter captured with a shared postpaid power bill. */
    kplcAccountNo: text("kplc_account_no").notNull().default(""),
    kplcMeterNo: text("kplc_meter_no").notNull().default(""),
    /**
     * Shared PREPAID token meter (`shared_token_split`): the meter number,
     * the period's token reference notes (e.g. `Token 1234… bought 03/12`) and
     * the kWh those tokens bought. The money figure lives in `master_total`.
     */
    tokenRef: text("token_ref").notNull().default(""),
    tokenUnits: numeric("token_units", { precision: 14, scale: 3, mode: "number" })
      .notNull()
      .default(0),
    dueDate: text("due_date").notNull().default(""),
    /** `manual` | `sms` — how the master figures arrived. */
    source: text("source").notNull().default("manual"),
    /** Verbatim KPLC monthly bill SMS / notice, when pasted. */
    rawSms: text("raw_sms").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_utility_bill_period").on(
      table.agencyId,
      table.plotId,
      table.kind,
      table.billingPeriod
    ),
    index("idx_utility_bill_periods_agency").on(table.agencyId),
    index("idx_utility_bill_periods_plot").on(table.plotId, table.kind),
  ]
);

/**
 * One tenant × kind × billing period: the unit's reading (submeter /
 * postpaid individual), its share of a split bill, the attached M-Pesa
 * payment proof (destination account + code) and the verification status.
 * `amount` is pass-through utility money — never commissionable.
 */
export const utilityUnitBills = pgTable(
  "utility_unit_bills",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    /** `water` | `power` */
    kind: text("kind").notNull(),
    billingPeriod: text("billing_period").notNull(),
    /** Effective mode for this unit (plot mode + per-unit override). */
    mode: text("mode").notNull().default(""),
    /** Water submeter number / KPLC meter number for the unit. */
    meterNo: text("meter_no").notNull().default(""),
    /** KPLC account number (postpaid power) / water account reference. */
    accountNo: text("account_no").notNull().default(""),
    /**
     * Prepaid token detail for this unit/period (KPLC 20-digit token + the kWh
     * it bought). Reference only: a token never creates a charge by itself —
     * only a shared token-split share or a postpaid bill does.
     */
    tokenNo: text("token_no").notNull().default(""),
    tokenUnits: numeric("token_units", { precision: 14, scale: 3, mode: "number" })
      .notNull()
      .default(0),
    prevReading: numeric("prev_reading", { precision: 14, scale: 3, mode: "number" }),
    currReading: numeric("curr_reading", { precision: 14, scale: 3, mode: "number" }),
    unitsConsumed: numeric("units_consumed", { precision: 14, scale: 3, mode: "number" })
      .notNull()
      .default(0),
    ratePerUnit: numeric("rate_per_unit", { precision: 12, scale: 4, mode: "number" })
      .notNull()
      .default(0),
    /** Flat garbage / security fee included in `amount`. */
    flatFee: numeric("flat_fee", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    flatFeeLabel: text("flat_fee_label").notNull().default(""),
    /** The tenant's charge: direct bill amount or computed share. */
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    /** Exact split formula shown to the tenant (`Total ÷ Units = Share`). */
    splitFormula: text("split_formula").notNull().default(""),
    /** Custom-split weight for this unit (equal split = 1). */
    weight: numeric("weight", { precision: 10, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    dueDate: text("due_date").notNull().default(""),
    // ---- M-Pesa payment proof (water & postpaid power only) ---------------
    paidAmount: numeric("paid_amount", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    /** Latest M-Pesa code credited against this bill (proof on the receipt). */
    txCode: text("tx_code").notNull().default(""),
    /** Where the money went (e.g. `888888 / 1234567890`, ELDOWAS account). */
    destinationAccount: text("destination_account").notNull().default(""),
    /** Human name of that destination (`KPLC Postpaid 888888`, `ELDOWAS`). */
    destinationLabel: text("destination_label").notNull().default(""),
    payerName: text("payer_name").notNull().default(""),
    paidAt: text("paid_at").notNull().default(""),
    /** `verified_full` | `partial_payment` | `overpaid` | `amount_mismatch`. */
    proofStatus: text("proof_status").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_utility_unit_bill").on(
      table.agencyId,
      table.tenantId,
      table.kind,
      table.billingPeriod
    ),
    index("idx_utility_unit_bills_tenant").on(table.tenantId),
    index("idx_utility_unit_bills_plot").on(table.plotId, table.kind, table.billingPeriod),
  ]
);

/**
 * KPLC prepaid token purchase log — one row per token bought for a unit's own
 * meter (`individual_token`) or for the plot's shared token meter
 * (`shared_token_split`, `tenant_id = ''`).
 *
 * A token log is a REFERENCE: it records the 20-digit token, the amount spent
 * and the kWh it bought so the office can answer "what did we buy and where did
 * it go?". It never creates a charge on its own — an individual token meter is
 * excluded from monthly billing, and a shared meter is billed from the period's
 * total token spend (`utility_bill_periods.master_total`) split across units.
 * Duplicate tokens are rejected by the partial unique index on
 * `(agency_id, token_no)`.
 */
export const utilityTokenLogs = pgTable(
  "utility_token_logs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id").notNull(),
    /** `''` for a shared plot meter, otherwise the unit that owns the meter. */
    tenantId: text("tenant_id").notNull().default(""),
    /** `individual_token` | `shared_token_split` at the time of purchase. */
    mode: text("mode").notNull().default("individual_token"),
    meterNo: text("meter_no").notNull().default(""),
    tokenNo: text("token_no").notNull().default(""),
    /** Money spent on the token (KES). */
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    /** kWh the token(s) bought, when the confirmation states it. */
    unitsKwh: numeric("units_kwh", { precision: 14, scale: 3, mode: "number" })
      .notNull()
      .default(0),
    /** `YYYY-MM` billing period this purchase belongs to. */
    billingPeriod: text("billing_period").notNull().default(""),
    /** `YYYY-MM-DD` purchase date as printed on the confirmation. */
    purchasedAt: text("purchased_at").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_utility_token_log")
      .on(table.agencyId, table.tokenNo)
      .where(sql`${table.tokenNo} <> ''`),
    index("idx_utility_token_logs_plot").on(
      table.plotId,
      table.billingPeriod
    ),
    index("idx_utility_token_logs_tenant").on(table.tenantId),
  ]
);

/**
 * Append-only M-Pesa proof log for utility bills. The partial unique index on
 * `(agency_id, tx_code)` is the duplicate-`tx_code` guard: the same
 * confirmation can never be credited twice inside a workspace, even against
 * two different bills.
 */
export const utilityPaymentProofs = pgTable(
  "utility_payment_proofs",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    unitBillId: text("unit_bill_id").notNull(),
    plotId: text("plot_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    kind: text("kind").notNull(),
    billingPeriod: text("billing_period").notNull(),
    txCode: text("tx_code").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    payerName: text("payer_name").notNull().default(""),
    destinationAccount: text("destination_account").notNull().default(""),
    /** `KPLC Postpaid 888888` / `KPLC Prepaid 888880` / `ELDOWAS` / agency rail. */
    destinationLabel: text("destination_label").notNull().default(""),
    /** Prepaid tokens the SMS mentions (KPLC token + kWh), when any. */
    tokenNo: text("token_no").notNull().default(""),
    tokenUnits: numeric("token_units", { precision: 14, scale: 3, mode: "number" })
      .notNull()
      .default(0),
    paidAt: text("paid_at").notNull().default(""),
    rawSms: text("raw_sms").notNull().default(""),
    messageHash: text("message_hash").notNull().default(""),
    /** Verification outcome at capture time (see ProofStatus in the lib). */
    status: text("status").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_utility_payment_proof_tx").on(table.agencyId, table.txCode).where(
      sql`${table.txCode} <> ''`
    ),
    uniqueIndex("uq_utility_payment_proof_hash").on(table.agencyId, table.messageHash).where(
      sql`${table.messageHash} <> ''`
    ),
    index("idx_utility_payment_proofs_bill").on(table.unitBillId),
    index("idx_utility_payment_proofs_tenant").on(table.tenantId),
  ]
);

/**
 * Dispatch tracking for the itemized tenant utility bill message — one row per
 * tenant per billing period (`unsent` → `sent` → `resent`), exactly the status
 * the "Send All Plot Utility Bills" launcher reports.
 */
export const utilityBillDispatches = pgTable(
  "utility_bill_dispatches",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull().default("ambua-nest-agency"),
    plotId: text("plot_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    billingPeriod: text("billing_period").notNull(),
    /** `unsent` | `sent` | `resent` */
    status: text("status").notNull().default("unsent"),
    channel: text("channel").notNull().default(""),
    dispatchCount: integer("dispatch_count").notNull().default(0),
    dispatchedAt: text("dispatched_at").notNull().default(""),
    /** Last itemized message body, so the office can re-copy exactly what went out. */
    messageBody: text("message_body").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_utility_dispatch").on(
      table.agencyId,
      table.tenantId,
      table.billingPeriod
    ),
    index("idx_utility_dispatch_plot").on(table.plotId, table.billingPeriod),
  ]
);

export type AgencyReceivingAccountRow = typeof agencyReceivingAccounts.$inferSelect;
export type StkPushRequestRow = typeof stkPushRequests.$inferSelect;
export type LandlordPayoutBatchRow = typeof landlordPayoutBatches.$inferSelect;
export type PaymentIntakeRow = typeof paymentIntakeRows.$inferSelect;
export type ReceiptStageEventRow = typeof receiptStageEvents.$inferSelect;
export type SignatureVaultRow = typeof signatureVault.$inferSelect;
export type EsignDocumentRow = typeof esignDocuments.$inferSelect;
export type EsignTokenRow = typeof esignTokens.$inferSelect;
export type EsignSignatureRow = typeof esignSignatures.$inferSelect;
export type UtilityBillPeriodRow = typeof utilityBillPeriods.$inferSelect;
export type UtilityUnitBillRow = typeof utilityUnitBills.$inferSelect;
export type UtilityPaymentProofRow = typeof utilityPaymentProofs.$inferSelect;
export type UtilityTokenLogRow = typeof utilityTokenLogs.$inferSelect;
export type UtilityBillDispatchRow = typeof utilityBillDispatches.$inferSelect;

/* ------------------------------------------------------------------------- */
/* v2 — plot expenses, payer aliases, move-out settlements, rent ladder       */
/* ------------------------------------------------------------------------- */

/**
 * One plot expense or caretaker repair. Only `approved` rows for the billing
 * period are deducted from the landlord payout.
 */
export const plotExpenses = pgTable(
  "plot_expenses",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    /** Unit the repair was for ('' = the whole plot). */
    tenantId: text("tenant_id").notNull().default(""),
    unitNumber: text("unit_number").notNull().default(""),
    billingPeriod: text("billing_period").notNull(),
    expenseDate: text("expense_date").notNull().default(""),
    category: text("category").notNull().default("repair"),
    description: text("description").notNull().default(""),
    amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
    /** Compressed receipt photo (data URL), '' when none was attached. */
    receiptImage: text("receipt_image").notNull().default(""),
    /** `pending` | `approved` | `rejected` */
    status: text("status").notNull().default("pending"),
    submittedByName: text("submitted_by_name").notNull().default(""),
    submittedByRole: text("submitted_by_role").notNull().default(""),
    reviewedByName: text("reviewed_by_name").notNull().default(""),
    reviewedAt: text("reviewed_at").notNull().default(""),
    reviewNote: text("review_note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_plot_expenses_plot_period").on(
      table.agencyId,
      table.plotId,
      table.billingPeriod
    ),
    index("idx_plot_expenses_status").on(table.agencyId, table.status),
  ]
);

/**
 * "This sender pays for this unit." Remembered by an admin while matching a
 * third-party payment. `unit_id` is the tenancy record, so an alias never
 * follows the unit to the next tenant.
 */
export const payerAliases = pgTable(
  "payer_aliases",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Canonical phone (`254…`) or `NAME:<UPPERCASE NAME>`. */
    payerPhoneOrName: text("payer_phone_or_name").notNull(),
    /** `phone` | `name` */
    aliasType: text("alias_type").notNull().default("phone"),
    payerLabel: text("payer_label").notNull().default(""),
    unitId: text("unit_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    verified: boolean("verified").notNull().default(true),
    verifiedByName: text("verified_by_name").notNull().default(""),
    sourceEventId: text("source_event_id").notNull().default(""),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: text("last_used_at").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_payer_alias_unit").on(
      table.agencyId,
      table.payerPhoneOrName,
      table.unitId
    ),
    index("idx_payer_alias_unit").on(table.unitId),
  ]
);

/** One move-out per tenancy: photos, deposit settlement and both signatures. */
export const moveOutSettlements = pgTable(
  "move_out_settlements",
  {
    id: text("id").primaryKey(),
    reference: text("reference").notNull(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    plotId: text("plot_id")
      .notNull()
      .references(() => plots.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Printed on the settlement even after the unit is re-let. */
    tenantName: text("tenant_name").notNull().default(""),
    unitNumber: text("unit_number").notNull().default(""),
    moveOutDate: text("move_out_date").notNull(),
    /** `open` | `completed` | `cancelled` */
    status: text("status").notNull().default("open"),
    depositHeld: numeric("deposit_held", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    rentArrears: numeric("rent_arrears", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    unpaidWater: numeric("unpaid_water", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    unpaidPower: numeric("unpaid_power", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    cleaningCharge: numeric("cleaning_charge", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    damageCharge: numeric("damage_charge", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    chargeNotes: text("charge_notes").notNull().default(""),
    /** Positive = refund to the tenant, negative = balance the tenant owes. */
    netRefund: numeric("net_refund", { precision: 12, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    refundMpesaCode: text("refund_mpesa_code").notNull().default(""),
    refundDate: text("refund_date").notNull().default(""),
    tenantSignatureName: text("tenant_signature_name").notNull().default(""),
    tenantSignatureData: text("tenant_signature_data").notNull().default(""),
    tenantSignedAt: text("tenant_signed_at").notNull().default(""),
    staffSignatureName: text("staff_signature_name").notNull().default(""),
    staffSignatureData: text("staff_signature_data").notNull().default(""),
    staffSignedAt: text("staff_signed_at").notNull().default(""),
    startedByName: text("started_by_name").notNull().default(""),
    completedByName: text("completed_by_name").notNull().default(""),
    completedAt: text("completed_at").notNull().default(""),
    /** Fresh vacant unit record created when the move-out completed. */
    vacantUnitId: text("vacant_unit_id").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_move_out_live_tenant")
      .on(table.tenantId)
      .where(sql`${table.status} <> 'cancelled'`),
    index("idx_move_out_agency_status").on(table.agencyId, table.status),
  ]
);

/** One row per tenant × period × ladder step, so no step can run twice. */
export const rentLadderEvents = pgTable(
  "rent_ladder_events",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    billingPeriod: text("billing_period").notNull(),
    /** `pre_due` | `overdue` | `lockout` */
    step: text("step").notNull(),
    /** `sending` | `sent` | `failed` | `applied` */
    status: text("status").notNull().default("sending"),
    detail: text("detail").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_rent_ladder_step").on(
      table.agencyId,
      table.tenantId,
      table.billingPeriod,
      table.step
    ),
  ]
);

export type PlotExpenseRow = typeof plotExpenses.$inferSelect;
export type PayerAliasRow = typeof payerAliases.$inferSelect;
export type MoveOutSettlementRow = typeof moveOutSettlements.$inferSelect;

/* ========================================================================== *
 * Platform (agency) billing — Till 9597373 payment automation                 *
 * ========================================================================== *
 * Partner agencies owe Ambua Nest Realty subscription / boost / custom
 * invoices; they pay into Buy Goods Till 9597373 (Beavon Atambo) and Daraja
 * reconciles server-side. This is deliberately separate from the tenant
 * rent rails (`stk_push_requests`, `mpesa_ingestion_events`): tenant rent
 * and platform subscription money must never share an idempotency domain.
 * The `agencies` table itself is reused (workspace + plan + owner identity).
 * See `src/lib/platform-billing.ts` and `docs/platform-billing.md`.
 */

/**
 * Money owed BY a partner agency TO the platform: one subscription period,
 * one boost, or one custom invoice. `receiptNumber` is minted in the same
 * transaction that marks the invoice PAID, so a printed receipt can never
 * exist for an unpaid invoice.
 */
export const agencyInvoices = pgTable(
  "agency_invoices",
  {
    id: text("id").primaryKey(),
    /** Display reference, e.g. `ANR-INV-2612-8XK4P9`. Globally unique. */
    reference: text("reference").notNull(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** `subscription` | `boost` | `custom` */
    kind: text("kind").notNull().default("subscription"),
    description: text("description").notNull().default(""),
    /** Plan bought when kind = subscription (`starter|pro|unlimited`). */
    planTier: text("plan_tier").notNull().default(""),
    months: integer("months").notNull().default(1),
    /** `YYYY-MM` the subscription period starts, when known. */
    billingPeriod: text("billing_period").notNull().default(""),
    amount: doublePrecision("amount").notNull(),
    currency: text("currency").notNull().default("KES"),
    /** `PENDING` | `PAID` | `CANCELLED` */
    status: text("status").notNull().default("PENDING"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** Snapshot of the settling M-Pesa receipt ("" until paid). */
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull().default(""),
    /** Printable receipt number, e.g. `ANR-RCT-2612-8XK4P9` ("" until paid). */
    receiptNumber: text("receipt_number").notNull().default(""),
    receiptGeneratedAt: timestamp("receipt_generated_at", { withTimezone: true }),
    /** Settling `payment_intents.id` snapshot ("" until paid). */
    paymentIntentId: text("payment_intent_id").notNull().default(""),
    createdByName: text("created_by_name").notNull().default(""),
    notes: text("notes").notNull().default(""),
    /** Grace period end (`dueAt` + BILLING_GRACE_DAYS) for recurring invoices. */
    graceEndsAt: timestamp("grace_ends_at", { withTimezone: true }),
    reminderCount: integer("reminder_count").notNull().default(0),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
    autoGenerated: boolean("auto_generated").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_agency_invoices_reference").on(table.reference),
    uniqueIndex("uq_agency_invoices_agency_period")
      .on(table.agencyId, table.billingPeriod)
      .where(sql`${table.kind} = 'subscription' AND ${table.billingPeriod} <> ''`),
    index("idx_agency_invoices_agency_status").on(table.agencyId, table.status),
    index("idx_agency_invoices_due").on(table.status, table.dueAt),
  ]
);

/**
 * One payable attempt against an `agency_invoices` row.
 *
 * `reference` (12 chars, e.g. `ANB2612K7X9Q`) is BOTH the Daraja
 * AccountReference/BillRefNumber the payer quotes AND the portal polling
 * key — short enough to type into an M-Pesa prompt, unique in the table.
 * `idempotencyKey` (client-supplied) and `checkoutRequestId` are partial-
 * unique per agency so a retried request/callback can never double-charge.
 */
export const paymentIntents = pgTable(
  "payment_intents",
  {
    id: text("id").primaryKey(),
    reference: text("reference").notNull(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => agencyInvoices.id, { onDelete: "cascade" }),
    amount: doublePrecision("amount").notNull(),
    currency: text("currency").notNull().default("KES"),
    /** `PENDING` | `PAID` | `FAILED` | `EXPIRED` */
    status: text("status").notNull().default("PENDING"),
    /** `stk_push` | `c2b_manual` */
    method: text("method").notNull().default("stk_push"),
    /** Payer phone, canonically `254XXXXXXXXX`. */
    phone: text("phone").notNull().default(""),
    payerName: text("payer_name").notNull().default(""),
    /** Always the platform Till (`9597373`) for this module. */
    businessShortCode: text("business_short_code").notNull().default("9597373"),
    /** Snapshot of the BillRefNumber expected from the payer (= reference). */
    billRefNumber: text("bill_ref_number").notNull().default(""),
    merchantRequestId: text("merchant_request_id").notNull().default(""),
    checkoutRequestId: text("checkout_request_id").notNull().default(""),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull().default(""),
    idempotencyKey: text("idempotency_key").notNull().default(""),
    resultCode: text("result_code").notNull().default(""),
    resultDesc: text("result_desc").notNull().default(""),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    timedOutAt: timestamp("timed_out_at", { withTimezone: true }),
    timeoutReason: text("timeout_reason").notNull().default(""),
    lastQueriedAt: timestamp("last_queried_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_payment_intents_reference").on(table.reference),
    // Partial: intents without a key / checkout id must not collide.
    uniqueIndex("uq_payment_intents_agency_idempotency")
      .on(table.agencyId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} <> ''`),
    uniqueIndex("uq_payment_intents_agency_checkout")
      .on(table.agencyId, table.checkoutRequestId)
      .where(sql`${table.checkoutRequestId} <> ''`),
    uniqueIndex("uq_payment_intents_checkout_global")
      .on(table.checkoutRequestId)
      .where(sql`${table.checkoutRequestId} <> ''`),
    uniqueIndex("uq_payment_intents_merchant_global")
      .on(table.merchantRequestId)
      .where(sql`${table.merchantRequestId} <> ''`),
    index("idx_payment_intents_agency_status").on(table.agencyId, table.status),
    index("idx_payment_intents_invoice").on(table.invoiceId, table.createdAt),
    index("idx_payment_intents_receipt").on(table.agencyId, table.mpesaReceiptNumber),
    index("idx_payment_intents_status_expires").on(table.status, table.expiresAt),
  ]
);

/**
 * Money actually received into Till 9597373.
 *
 * `mpesaReceiptNumber` is STRICTLY UNIQUE (no partial index): the same
 * M-Pesa receipt can credit the platform exactly once, however many times
 * Safaricom retries a callback. `agencyId/invoiceId/paymentIntentId` stay
 * NULL while a C2B payment is unmatched — the admin queue matches it later.
 */
export const mpesaTransactions = pgTable(
  "mpesa_transactions",
  {
    id: text("id").primaryKey(),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull(),
    agencyId: text("agency_id").references(() => agencies.id, { onDelete: "set null" }),
    invoiceId: text("invoice_id").references(() => agencyInvoices.id, { onDelete: "set null" }),
    paymentIntentId: text("payment_intent_id").references(() => paymentIntents.id, {
      onDelete: "set null",
    }),
    amount: doublePrecision("amount").notNull(),
    phone: text("phone").notNull().default(""),
    /** SHA-256 of the canonical 254XXXXXXXXX sender phone (PII-safe lookup). */
    phoneHash: text("phone_hash").notNull().default(""),
    senderName: text("sender_name").notNull().default(""),
    billRefNumber: text("bill_ref_number").notNull().default(""),
    businessShortCode: text("business_short_code").notNull().default(""),
    /** `stk_push` | `c2b` */
    transactionType: text("transaction_type").notNull().default("c2b"),
    transTime: timestamp("trans_time", { withTimezone: true }),
    /** `MATCHED` | `UNMATCHED` | `IGNORED` */
    matchStatus: text("match_status").notNull().default("UNMATCHED"),
    /** `reference` | `invoice_reference` | `phone_amount` | `manual` | `amount_mismatch` | `wrong_short_code` */
    matchReason: text("match_reason").notNull().default(""),
    reconciledByName: text("reconciled_by_name").notNull().default(""),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    /** Explicit audit identity/clock for manual reconciliation. */
    matchedBy: text("matched_by").notNull().default(""),
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    reconciliationNote: text("reconciliation_note").notNull().default(""),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversalReason: text("reversal_reason").notNull().default(""),
    notes: text("notes").notNull().default(""),
    rawPayload: text("raw_payload").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_mpesa_transactions_receipt").on(table.mpesaReceiptNumber),
    index("idx_mpesa_transactions_status").on(table.matchStatus, table.createdAt),
    index("idx_mpesa_transactions_agency").on(table.agencyId, table.createdAt),
    index("idx_mpesa_transactions_phone").on(table.phone),
    index("idx_mpesa_transactions_phone_hash").on(table.phoneHash, table.matchStatus),
    index("idx_mpesa_transactions_billref").on(table.billRefNumber),
    index("idx_mpesa_transactions_matched_at").on(table.matchedAt),
  ]
);

/**
 * Append-only log of every raw Daraja webhook received by this module:
 * STK callbacks, C2B validations and C2B confirmations. The settlement is
 * applied separately and atomically; this row is the evidence (and the
 * replay source) either way. `tokenValid` records the shared-secret guard;
 * the optional IP allowlist is enforced before a row is written.
 */
export const mpesaCallbacks = pgTable(
  "mpesa_callbacks",
  {
    id: text("id").primaryKey(),
    /** `stk_callback` | `c2b_validation` | `c2b_confirmation` */
    kind: text("kind").notNull().default("stk_callback"),
    checkoutRequestId: text("checkout_request_id").notNull().default(""),
    merchantRequestId: text("merchant_request_id").notNull().default(""),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull().default(""),
    billRefNumber: text("bill_ref_number").notNull().default(""),
    phone: text("phone").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    resultCode: text("result_code").notNull().default(""),
    resultDesc: text("result_desc").notNull().default(""),
    businessShortCode: text("business_short_code").notNull().default(""),
    rawPayload: text("raw_payload").notNull(),
    /** SHA-256 of the caller IP — Safaricom egress IPs rotate; hash for audit. */
    ipHash: text("ip_hash").notNull().default(""),
    /** TRUE when MPESA_CALLBACK_TOKEN matched (or no token is configured). */
    tokenValid: boolean("token_valid").notNull().default(false),
    processed: boolean("processed").notNull().default(false),
    /** TRUE for spoofed/insecure/malformed requests that were NOT settled. */
    rejected: boolean("rejected").notNull().default(false),
    /** `verified` | `token_invalid` | `ip_denied` | `insecure_transport` | `schema_invalid` | `body_too_large` | `invalid_json` */
    verificationStatus: text("verification_status").notNull().default("verified"),
    rejectionReason: text("rejection_reason").notNull().default(""),
    httpsValid: boolean("https_valid").notNull().default(true),
    requestMethod: text("request_method").notNull().default("POST"),
    /** SHA-256 of the exact raw bytes received, for tamper-proof replay. */
    rawBodySha256: text("raw_body_sha256").notNull().default(""),
    schemaValid: boolean("schema_valid").notNull().default(true),
    paymentIntentId: text("payment_intent_id").references(() => paymentIntents.id, {
      onDelete: "set null",
    }),
    mpesaTransactionId: text("mpesa_transaction_id").references(() => mpesaTransactions.id, {
      onDelete: "set null",
    }),
    error: text("error").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_mpesa_callbacks_receipt").on(table.mpesaReceiptNumber),
    index("idx_mpesa_callbacks_checkout").on(table.checkoutRequestId),
    index("idx_mpesa_callbacks_kind_created").on(table.kind, table.createdAt),
    index("idx_mpesa_callbacks_verification").on(
      table.rejected,
      table.verificationStatus,
      table.createdAt
    ),
  ]
);

/** Append-only, DB-enforced immutable ledger of manual reconciliation actions. */
export const reconciliationAuditLog = pgTable(
  "reconciliation_audit_log",
  {
    id: text("id").primaryKey(),
    transactionId: text("transaction_id").notNull(),
    mpesaReceiptNumber: text("mpesa_receipt_number").notNull(),
    /** `MATCH` | `UNMATCH` | `REVERSAL` | `IGNORE` */
    action: text("action").notNull(),
    matchedBy: text("matched_by").notNull().default(""),
    matchedAt: timestamp("matched_at", { withTimezone: true }).defaultNow().notNull(),
    reconciliationNote: text("reconciliation_note").notNull().default(""),
    /** Required immutable actor identity for MATCH / UNMATCH / REVERSAL / IGNORE. */
    actorId: text("actor_id").notNull().default(""),
    /** Required immutable reason. */
    reason: text("reason").notNull().default(""),
    /** Client IP at the time of the action (stored as-is for audit accountability). */
    ip: text("ip").notNull().default(""),
    /** Immutable action timestamp (distinct from row creation time). */
    timestamp: timestamp("timestamp", { withTimezone: true }).defaultNow().notNull(),
    /** Required for UNMATCH / REVERSAL. */
    auditReason: text("audit_reason").notNull().default(""),
    previousMatchStatus: text("previous_match_status").notNull().default(""),
    newMatchStatus: text("new_match_status").notNull().default(""),
    invoiceId: text("invoice_id").notNull().default(""),
    previousInvoiceId: text("previous_invoice_id").notNull().default(""),
    agencyId: text("agency_id").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_reconciliation_audit_tx").on(table.transactionId, table.createdAt),
    index("idx_reconciliation_audit_created").on(table.createdAt),
    index("idx_reconciliation_audit_actor").on(table.actorId, table.timestamp),
  ]
);

/** Feature grants earned by PAID invoices (boosts, extra caretaker seats). */
export const agencyEntitlements = pgTable(
  "agency_entitlements",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => agencyInvoices.id, { onDelete: "cascade" }),
    /** `listing_boost` | `extra_caretaker_seats` */
    featureKey: text("feature_key").notNull(),
    quantity: integer("quantity").notNull().default(0),
    startsAt: timestamp("starts_at", { withTimezone: true }).defaultNow().notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    /** `ACTIVE` | `EXPIRED` | `REVOKED` */
    status: text("status").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_agency_entitlements_source").on(
      table.agencyId,
      table.invoiceId,
      table.featureKey
    ),
    index("idx_agency_entitlements_agency").on(table.agencyId, table.status),
  ]
);

/** Idempotent usage log for gated features. */
export const agencyFeatureUsage = pgTable(
  "agency_feature_usage",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    featureKey: text("feature_key").notNull(),
    entitlementId: text("entitlement_id").references(() => agencyEntitlements.id, {
      onDelete: "set null",
    }),
    actorName: text("actor_name").notNull().default(""),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_agency_feature_usage_agency").on(table.agencyId, table.featureKey)]
);

/** Idempotent SMS / WhatsApp / email hook log for billing reminders. */
export const billingReminders = pgTable(
  "billing_reminders",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => agencyInvoices.id, { onDelete: "cascade" }),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    stage: text("stage").notNull(),
    channel: text("channel").notNull(),
    recipient: text("recipient").notNull().default(""),
    status: text("status").notNull().default("queued"),
    providerRef: text("provider_ref").notNull().default(""),
    message: text("message").notNull().default(""),
    error: text("error").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_billing_reminders_stage_channel").on(
      table.invoiceId,
      table.stage,
      table.channel
    ),
    index("idx_billing_reminders_agency").on(table.agencyId, table.createdAt),
  ]
);

export type AgencyInvoiceRow = typeof agencyInvoices.$inferSelect;
export type PaymentIntentRow = typeof paymentIntents.$inferSelect;
export type MpesaTransactionRow = typeof mpesaTransactions.$inferSelect;
export type MpesaCallbackRow = typeof mpesaCallbacks.$inferSelect;
export type ReconciliationAuditLogRow = typeof reconciliationAuditLog.$inferSelect;
export type AgencyEntitlementRow = typeof agencyEntitlements.$inferSelect;

/**
 * Money actually paid against an approved settlement: remittances to the
 * landlord, or commission received from the landlord. A settlement may be paid
 * in parts; one transfer may also cover several plots.
 */
export const settlementPayments = pgTable(
  "settlement_payments",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    batchId: text("batch_id")
      .notNull()
      .references(() => landlordPayoutBatches.id, { onDelete: "cascade" }),
    amount: doublePrecision("amount").notNull(),
    referenceCode: text("reference_code").notNull(),
    rail: text("rail").notNull().default(""),
    paidDate: text("paid_date").notNull(),
    recordedByName: text("recorded_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("uq_settlement_payment_ref").on(table.batchId, table.referenceCode)]
);

// ---------------------------------------------------------------------------
// Eldoret Video House-Hunting Marketplace (migration 0020)
// ---------------------------------------------------------------------------

/** Verified Eldoret house hunters / agencies allowed to publish video listings. */
export const marketplaceAgents = pgTable(
  "marketplace_agents",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** `agency_users.id` of the staff login that owns the profile ("" = workspace owner). */
    userId: text("user_id").notNull().default(""),
    fullName: text("full_name").notNull(),
    agencyName: text("agency_name").notNull().default(""),
    /** Canonical `254XXXXXXXXX`. */
    phone: text("phone").notNull(),
    whatsappPhone: text("whatsapp_phone").notNull().default(""),
    idOrBrsRef: text("id_or_brs_ref").notNull().default(""),
    eldoretAreas: text("eldoret_areas").array().notNull().default(sql`'{}'::text[]`),
    /** Verified agents only. TikTok username WITHOUT the leading `@` (NULL = not connected). */
    tiktokHandle: text("tiktok_handle"),
    /** `manager` (existing workspace agent), `admin`, or `scout_only`. */
    accountType: text("account_type").notNull().default("manager"),
    /** `pending` | `verified` | `flagged` | `suspended` */
    verificationStatus: text("verification_status").notNull().default("pending"),
    /** Admin-only trust decision. It never overrides a hard anti-scam block. */
    trustedBypass: boolean("trusted_bypass").notNull().default(false),
    /** Additional TikTok pages approved for this scout (handles without `@`). */
    allowedSecondaryHandles: text("allowed_secondary_handles").array().notNull().default(sql`'{}'::text[]`),
    primaryCounty: text("primary_county").notNull().default("Uasin Gishu"),
    primaryCity: text("primary_city").notNull().default("Eldoret"),
    /** PostgreSQL TEXT[] of estates/neighbourhoods the scout is authorised to cover. */
    operatingEstates: text("operating_estates").array().notNull().default(sql`'{}'::text[]`),
    /** Number of live, approved listings; used for first-post probation. */
    approvedListingsCount: integer("approved_listings_count").notNull().default(0),
    /** Average of APPROVED reviews (0 when none). Recomputed by the reviews module. */
    ratingAvg: doublePrecision("rating_avg").notNull().default(0),
    /** Count of APPROVED reviews. */
    reviewCount: integer("review_count").notNull().default(0),
    /** Server-recorded acceptance of the scout terms during onboarding. */
    scoutTermsAcceptedAt: timestamp("scout_terms_accepted_at", { withTimezone: true }),
    /** Legacy access-code hash. Retained for old rows; password login never uses it. */
    scoutAccessCodeHash: text("scout_access_code_hash").notNull().default(""),
    /** scrypt password hash — empty for legacy agents until phone confirmation. */
    passwordHash: text("password_hash").notNull().default(""),
    /** Phone confirmation is independent from admin verification/trust. */
    phoneVerifiedAt: timestamp("phone_verified_at", { withTimezone: true }),
    /** SHA-256 of the current registration code; plaintext is never stored. */
    registrationCodeHash: text("registration_code_hash").notNull().default(""),
    registrationCodeExpiresAt: timestamp("registration_code_expires_at", { withTimezone: true }),
    registrationCodeConsumedAt: timestamp("registration_code_consumed_at", { withTimezone: true }),
    /** SHA-256 of the current one-time activation link token; plaintext is never stored. */
    activationTokenHash: text("activation_token_hash"),
    /** Activation links are valid for 24 hours and are cleared once used. */
    activationExpiresAt: timestamp("activation_expires_at", { withTimezone: true }),
    verificationNote: text("verification_note").notNull().default(""),
    verifiedBy: text("verified_by").notNull().default(""),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_marketplace_agents_phone").on(table.phone),
    uniqueIndex("uq_marketplace_agents_identity").on(table.agencyId, table.userId),
    index("idx_marketplace_agents_status").on(table.verificationStatus),
  ]
);

/**
 * One-time Scout phone/password-recovery codes and their two delivery channels.
 *
 * Only a SHA-256 code hash is stored. The plaintext code is used solely for the
 * immediate SMS/WhatsApp hand-off and is never returned by an API or written to
 * a delivery log. A row is claimed per channel before sending, making retries
 * idempotent even when a request is repeated.
 */
export const registrationVerifications = pgTable(
  "registration_verifications",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    /** Canonical call number used for SMS. */
    phone: text("phone").notNull(),
    /** Canonical WhatsApp number; falls back to phone when blank. */
    whatsappPhone: text("whatsapp_phone").notNull().default(""),
    /** registration | password_reset | set_password */
    purpose: text("purpose").notNull().default("registration"),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /** Stable key for replay-safe issuance; unique across all purposes. */
    idempotencyKey: text("idempotency_key").notNull(),
    /** pending | sending | sent | failed. Failed rows are not auto-retried. */
    smsStatus: text("sms_status").notNull().default("pending"),
    whatsappStatus: text("whatsapp_status").notNull().default("pending"),
    smsProviderId: text("sms_provider_id").notNull().default(""),
    whatsappProviderId: text("whatsapp_provider_id").notNull().default(""),
    smsSentAt: timestamp("sms_sent_at", { withTimezone: true }),
    whatsappSentAt: timestamp("whatsapp_sent_at", { withTimezone: true }),
    smsError: text("sms_error").notNull().default(""),
    whatsappError: text("whatsapp_error").notNull().default(""),
    smsAttempts: integer("sms_attempts").notNull().default(0),
    whatsappAttempts: integer("whatsapp_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_registration_verifications_idempotency").on(table.idempotencyKey),
    index("idx_registration_verifications_agent_purpose").on(table.agentId, table.purpose, table.createdAt),
    index("idx_registration_verifications_phone_purpose").on(table.phone, table.purpose, table.createdAt),
  ]
);

/** Video walkthrough listings. Single rooms are not a permitted unit type. */
export const propertyListings = pgTable(
  "property_listings",
  {
    id: text("id").primaryKey(),
    /** `ANR-ELD-001` … */
    listingCode: text("listing_code").notNull(),
    agentId: text("agent_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    /** `bedsitter` | `1br` | `2br` | `3br_plus` | `commercial_shop` */
    unitType: text("unit_type").notNull(),
    eldoretArea: text("eldoret_area").notNull(),
    /** Location is audited separately from the legacy Eldoret estate label. */
    county: text("county").notNull().default("Uasin Gishu"),
    city: text("city").notNull().default("Eldoret"),
    monthlyRentKes: integer("monthly_rent_kes").notNull(),
    depositKes: integer("deposit_kes").notNull().default(0),
    /**
     * Optional upfront viewing fee in KES (migration 0023). NULL = the public
     * feed still says "Viewing fee charges apply", just without a figure. This
     * is a one-off charge and is never mixed into `monthly_rent_kes`.
     */
    viewingFeeKes: integer("viewing_fee_kes"),
    /** `AGENT` | `LANDLORD` — who manages the property (migration 0025). */
    managedBy: text("managed_by").notNull().default("AGENT"),
    /** Optional per-listing contact overrides; blank falls back to the agent. */
    callPhone: text("call_phone").notNull().default(""),
    whatsappPhone: text("whatsapp_phone").notNull().default(""),
    /** Server-side anti-scam result. `clean` is the legacy/R2 default. */
    auditStatus: text("audit_status").notNull().default("clean"),
    riskScore: integer("risk_score").notNull().default(0),
    auditFlags: jsonb("audit_flags").$type<Record<string, unknown>[]>().notNull().default(sql`'[]'::jsonb`),
    oembedMetadata: jsonb("oembed_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    auditedAt: timestamp("audited_at", { withTimezone: true }),
    /** Uploaded walkthrough on R2. Mutually exclusive with `tiktokVideoId`. */
    videoUrl: text("video_url").notNull().default(""),
    /** `VIDEO` | `IMAGE` — derived server-side on every write (migration 0026). */
    mediaKind: text("media_kind").notNull().default("IMAGE"),
    /** Canonical TikTok URL mirror of `tiktokVideoUrl` (migration 0026). */
    tiktokUrl: text("tiktok_url"),
    /** Canonical uppercase category (BEDSITTER, STUDIO, 1BR…; migration 0026). */
    unitCategory: text("unit_category").notNull().default(""),
    /** `VERIFIED_SCOUTS` | `PUBLIC` | `PRIVATE` (migration 0026). */
    visibilityScope: text("visibility_scope").notNull().default("PUBLIC"),
    /** Last scout re-verification; backfilled from `last_confirmed_at` (0026). */
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    /** Canonical TikTok video URL (NULL unless the walkthrough is a TikTok post). */
    tiktokVideoUrl: text("tiktok_video_url"),
    /** Numeric TikTok post id parsed from the link on the server (NULL = no TikTok video). */
    tiktokVideoId: text("tiktok_video_id"),
    thumbnailUrl: text("thumbnail_url").notNull().default(""),
    photoUrls: jsonb("photo_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    amenities: jsonb("amenities").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** `available` | `reserved` | `taken` */
    availabilityStatus: text("availability_status").notNull().default("available"),
    /** `pending` | `live` | `rejected` | `archived` — only `live` is public. */
    moderationStatus: text("moderation_status").notNull().default("pending"),
    moderationNote: text("moderation_note").notNull().default(""),
    lastConfirmedAt: timestamp("last_confirmed_at", { withTimezone: true }).defaultNow().notNull(),
    viewsCount: integer("views_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** When the listing was most recently marked taken (NULL while available/reserved). */
    takenAt: timestamp("taken_at", { withTimezone: true }),
    /** When the listing was last flipped back to available from taken (NULL until first reopen). */
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    /** User id that last marked the listing taken (blank for historical rows). */
    takenByActor: text("taken_by_actor").notNull().default(""),
    /** User id that last flipped the listing back to available. */
    reopenedByActor: text("reopened_by_actor").notNull().default(""),
    /** Role that performed the last status change: owner | admin | assigned_scout. */
    statusActorRole: text("status_actor_role").notNull().default(""),
    /** Public TikTok-style page-view counter (separate from admin-side `views_count`). */
    viewCount: integer("view_count").notNull().default(0),
  },
  (table) => [
    uniqueIndex("uq_property_listings_code").on(table.listingCode),
    index("idx_property_listings_agent").on(table.agentId),
    index("idx_property_listings_feed").on(
      table.moderationStatus,
      table.availabilityStatus,
      table.eldoretArea,
      table.unitType,
      table.monthlyRentKes
    ),
    index("idx_property_listings_created").on(table.createdAt),
    index("idx_property_listings_audit").on(table.auditStatus, table.moderationStatus),
    index("idx_property_listings_view_count").on(table.viewCount),
  ]
);

/**
 * Append-only contact audit trail. A listing can override the agent's Call and
 * WhatsApp numbers; every actual old → new change is recorded here, including
 * the actor and whether it came from the scout portal or an administrator.
 */
export const listingPhoneHistory = pgTable(
  "listing_phone_history",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id")
      .notNull()
      .references(() => propertyListings.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    /** `call` | `whatsapp` */
    phoneType: text("phone_type").notNull().default("call"),
    oldPhone: text("old_phone").notNull().default(""),
    newPhone: text("new_phone").notNull(),
    changedBy: text("changed_by").notNull(),
    /** `scout` | `admin` | `profile` | `system` */
    source: text("source").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_listing_phone_history_listing").on(table.listingId, table.changedAt),
    index("idx_listing_phone_history_agent").on(table.agentId, table.changedAt),
  ]
);

/**
 * Database-tunable anti-scam policy. Environment variables remain the deployment
 * override; this single row is intentionally optional and defaults are seeded by
 * migration 0022. JSON values keep the schema additive and easy to back up.
 */
export const marketplaceAuditSettings = pgTable("marketplace_audit_settings", {
  id: text("id").primaryKey().default("default"),
  denylistHandles: jsonb("denylist_handles").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  denylistNames: jsonb("denylist_names").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  rentBands: jsonb("rent_bands").$type<Record<string, { minKes: number; maxKes: number }>>().notNull().default(sql`'{}'::jsonb`),
  firstPostProbationListings: integer("first_post_probation_listings").notNull().default(2),
  phoneChangeWindowDays: integer("phone_change_window_days").notNull().default(7),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** "I am looking for a house" requests from tenants (web form or WhatsApp). */
export const houseRequests = pgTable(
  "house_requests",
  {
    id: text("id").primaryKey(),
    requestCode: text("request_code").notNull().default(""),
    clientName: text("client_name").notNull().default(""),
    clientPhone: text("client_phone").notNull(),
    requesterPhone: text("requester_phone").notNull().default(""),
    unitType: text("unit_type").notNull().default(""),
    area: text("area").notNull().default(""),
    preferredAreas: text("preferred_areas").array().notNull().default(sql`'{}'::text[]`),
    maxBudgetKes: integer("max_budget_kes").notNull().default(0),
    budgetMaxKes: integer("budget_max_kes").notNull().default(0),
    notes: text("notes").notNull().default(""),
    /** `web` | `whatsapp` | `availability_check` */
    source: text("source").notNull().default("web"),
    listingCode: text("listing_code").notNull().default(""),
    /** `open` | `matched` | `closed` (exposed as OPEN/MATCHED/CLOSED in DTOs) */
    status: text("status").notNull().default("open"),
    /** Keyed HMAC-SHA256 of the canonical phone (migration 0026); never the raw number. */
    phoneHmac: text("phone_hmac").notNull().default(""),
    /** Canonical estate mirror of `area` (migration 0026). */
    estate: text("estate").notNull().default(""),
    /** Budget mirror of `budget_max_kes`/`max_budget_kes` (migration 0026). */
    budgetKes: integer("budget_kes").notNull().default(0),
    /** Canonical uppercase unit category (migration 0026). */
    unitCategory: text("unit_category").notNull().default(""),
    /** Requests expire 30 days after posting (migration 0026). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Client-supplied idempotency key; partial-unique when set (0026). */
    idempotencyKey: text("idempotency_key").notNull().default(""),
    /** Explicit house-match consent; legacy/WhatsApp matcher leads default off. */
    alertOptIn: boolean("alert_opt_in").notNull().default(false),
    alertChannels: text("alert_channels").array().notNull().default(sql`'{}'::text[]`),
    alertUnitTags: text("alert_unit_tags").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_house_requests_status").on(table.status, table.createdAt),
    index("idx_house_requests_phone").on(table.clientPhone),
    index("idx_house_requests_status_area_unit").on(table.status, table.area, table.unitType),
    index("idx_house_requests_alerts").on(table.alertOptIn, table.status, table.createdAt),
  ]
);

/** Global consent and durable per-client rate limits; keyed by canonical phone HMAC. */
export const houseAlertClients = pgTable("house_alert_clients", {
  clientKey: text("client_key").primaryKey(),
  phone: text("phone").notNull(),
  status: text("status").notNull().default("active"),
  channels: text("channels").array().notNull().default(sql`'{}'::text[]`),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  sentDay: text("sent_day").notNull().default(""),
  sentCount: integer("sent_count").notNull().default(0),
  dispatchLeaseUntil: timestamp("dispatch_lease_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Bearer tokens are random; only SHA-256 hashes are persisted. Multiple links can coexist. */
export const houseAlertTokens = pgTable("house_alert_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  clientKey: text("client_key").notNull().references(() => houseAlertClients.clientKey, { onDelete: "cascade" }),
  requestId: text("request_id").references(() => houseRequests.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("idx_house_alert_tokens_client").on(table.clientKey, table.expiresAt)]);

/** One endpoint belongs to one client; a shared browser can explicitly transfer ownership. */
export const houseAlertPushSubscriptions = pgTable("house_alert_subscriptions", {
  endpointHash: text("endpoint_hash").primaryKey(),
  clientKey: text("client_key").notNull().references(() => houseAlertClients.clientKey, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("idx_house_alert_subscriptions_client").on(table.clientKey, table.disabledAt)]);

/** Canonical name; retain the old export for callers. */
export const houseAlertSubscriptions = houseAlertPushSubscriptions;

/** Durable publication outbox; triggers capture transitions even for direct SQL writes. */
export const houseAlertListingEvents = pgTable("house_alert_outbox", {
  id: text("id").primaryKey(),
  listingId: text("listing_id").notNull().references(() => propertyListings.id, { onDelete: "cascade" }),
  eventAt: timestamp("event_at", { withTimezone: true }).defaultNow().notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error").notNull().default(""),
}, (table) => [
  index("idx_house_alert_outbox_pending").on(table.processedAt, table.nextAttemptAt),
  index("idx_house_alert_outbox_listing").on(table.listingId, table.eventAt),
]);

/** Canonical name; retain the old export for callers. */
export const houseAlertOutbox = houseAlertListingEvents;

/** One delivery per client/listing for its lifetime; retries reuse the same row/idempotency key. */
export const houseAlertDeliveries = pgTable("house_alert_deliveries", {
  id: text("id").primaryKey(),
  clientKey: text("client_key").notNull().references(() => houseAlertClients.clientKey, { onDelete: "cascade" }),
  listingId: text("listing_id").notNull().references(() => propertyListings.id, { onDelete: "cascade" }),
  requestId: text("request_id").references(() => houseRequests.id, { onDelete: "set null" }),
  eventAt: timestamp("event_at", { withTimezone: true }).notNull(),
  channels: text("channels").array().notNull().default(sql`'{}'::text[]`),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  sentChannel: text("sent_channel").notNull().default(""),
  providerId: text("provider_id").notNull().default(""),
  lastError: text("last_error").notNull().default(""),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_house_alert_delivery_client_listing").on(table.clientKey, table.listingId),
  index("idx_house_alert_deliveries_pending").on(table.status, table.nextAttemptAt),
  index("idx_house_alert_deliveries_client").on(table.clientKey, table.status),
]);

/** Scout pitch responses to open house requests. */
export const houseRequestResponses = pgTable(
  "house_request_responses",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => houseRequests.id, { onDelete: "cascade" }),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    pitchNote: text("pitch_note").notNull().default(""),
    listingCode: text("listing_code").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_house_request_responses_request").on(table.requestId, table.createdAt),
    index("idx_house_request_responses_scout").on(table.scoutId, table.createdAt),
  ]
);

/** 24h scouting claims (max 2 active claims per request). */
export const houseRequestClaims = pgTable(
  "house_request_claims",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => houseRequests.id, { onDelete: "cascade" }),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** `active` | `expired` | `released` | `fulfilled` */
    status: text("status").notNull().default("active"),
  },
  (table) => [
    index("idx_house_request_claims_lookup").on(table.requestId, table.scoutId, table.expiresAt),
    index("idx_house_request_claims_active").on(table.requestId, table.status, table.expiresAt),
  ]
);

/** Audit log of every requester phone unlock. */
export const houseRequestPhoneUnlocks = pgTable(
  "house_request_phone_unlocks",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => houseRequests.id, { onDelete: "cascade" }),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    /** `matching_listing` | `scouting_claim` | `admin` */
    method: text("method").notNull(),
    listingCode: text("listing_code").notNull().default(""),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_house_request_phone_unlocks_scout_time").on(table.scoutId, table.unlockedAt),
    index("idx_house_request_phone_unlocks_request").on(table.requestId, table.unlockedAt),
  ]
);

/** Per-scout lead penalties (strikes & temporary unlock suspensions). */
export const scoutLeadPenalties = pgTable("scout_lead_penalties", {
  id: text("id").primaryKey(),
  scoutId: text("scout_id")
    .notNull()
    .unique()
    .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
  strikeCount: integer("strike_count").notNull().default(0),
  unlocksSuspendedUntil: timestamp("unlocks_suspended_until", { withTimezone: true }),
  lastReason: text("last_reason").notNull().default(""),
  updatedBy: text("updated_by").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Connected TikTok accounts for live-only automated cross-posting. */
export const scoutTiktokAccounts = pgTable("scout_tiktok_accounts", {
  id: text("id").primaryKey(),
  scoutId: text("scout_id")
    .notNull()
    .unique()
    .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
  tiktokOpenId: text("tiktok_open_id").notNull().default(""),
  tiktokHandle: text("tiktok_handle").notNull().default(""),
  accessTokenEncrypted: text("access_token_encrypted").notNull().default(""),
  refreshTokenEncrypted: text("refresh_token_encrypted").notNull().default(""),
  autoCrossPost: boolean("auto_cross_post").notNull().default(false),
  connectedAt: timestamp("connected_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** TikTok direct video publish tracking (polled by /api/cron/tiktok-status). */
export const listingTiktokPublishes = pgTable(
  "listing_tiktok_publishes",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id")
      .notNull()
      .references(() => propertyListings.id, { onDelete: "cascade" }),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    publishId: text("publish_id").notNull().default(""),
    /** `pending` | `processing` | `published` | `failed` */
    status: text("status").notNull().default("pending"),
    tiktokVideoId: text("tiktok_video_id").notNull().default(""),
    tiktokVideoUrl: text("tiktok_video_url").notNull().default(""),
    errorMessage: text("error_message").notNull().default(""),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_listing_tiktok_publishes_status").on(table.status, table.updatedAt),
    index("idx_listing_tiktok_publishes_listing").on(table.listingId, table.createdAt),
  ]
);

/** Idempotency log for the WhatsApp auto-matcher (`message_id` = replay key). */
export const whatsappInboundLog = pgTable(
  "whatsapp_inbound_log",
  {
    messageId: text("message_id").primaryKey(),
    fromPhone: text("from_phone").notNull(),
    rawText: text("raw_text").notNull().default(""),
    parsedIntent: jsonb("parsed_intent").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    matchedListingIds: jsonb("matched_listing_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** `pending` | `sent` | `failed` | `skipped` */
    replyStatus: text("reply_status").notNull().default("pending"),
    replyError: text("reply_error").notNull().default(""),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_whatsapp_inbound_from").on(table.fromPhone, table.receivedAt)]
);

/** Hunter reviews. Only APPROVED rows are public; HIDDEN rows stay for admin review. */
export const scoutReviews = pgTable(
  "scout_reviews",
  {
    id: text("id").primaryKey(),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    reviewerName: text("reviewer_name").notNull().default(""),
    /** The house-request or listing code the reviewer engaged through. */
    contactRef: text("contact_ref").notNull().default(""),
    /** Keyed HMAC of the reviewer's canonical phone. The plaintext is never stored. */
    phoneHash: text("phone_hash").notNull(),
    rating: integer("rating").notNull(),
    comment: text("comment").notNull().default(""),
    /** True when the phone matched the request/listing trail for this hunter. */
    verifiedMatch: boolean("verified_match").notNull().default(false),
    /** `APPROVED` | `HIDDEN` */
    status: text("status").notNull().default("HIDDEN"),
    /** Why a review is held (empty when approved or admin-moderated). */
    holdReason: text("hold_reason").notNull().default(""),
    moderatedBy: text("moderated_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_scout_reviews_scout_phone").on(table.scoutId, table.phoneHash),
    index("idx_scout_reviews_phone_time").on(table.phoneHash, table.createdAt),
    index("idx_scout_reviews_scout_status").on(table.scoutId, table.status, table.createdAt),
  ]
);

/**
 * Client blacklist, two tiers. Scouts file `PENDING_REVIEW` flags (amber warning
 * only). Only a platform admin promotes to `ACTIVE` (hard block), marks
 * `DISPUTED`, or `CLEARED`.
 */
export const clientBlacklist = pgTable(
  "client_blacklist",
  {
    id: text("id").primaryKey(),
    phoneNormalized: text("phone_normalized").notNull(),
    phoneHash: text("phone_hash").notNull(),
    /** `UNPAID_VIEWING_FEE` | `NO_SHOW_CANCELLATION` | `MISBEHAVIOR` | `OTHER` */
    reason: text("reason").notNull(),
    notes: text("notes").notNull().default(""),
    incidentRef: text("incident_ref").notNull().default(""),
    reportedByScoutId: text("reported_by_scout_id").notNull().default(""),
    /** `PENDING_REVIEW` | `ACTIVE` | `DISPUTED` | `CLEARED` */
    status: text("status").notNull().default("PENDING_REVIEW"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_client_blacklist_phone_status").on(table.phoneHash, table.status),
    index("idx_client_blacklist_status_created").on(table.status, table.createdAt),
    index("idx_client_blacklist_reporter_time").on(table.reportedByScoutId, table.createdAt),
    uniqueIndex("uq_client_blacklist_pending_reporter")
      .on(table.phoneHash, table.reportedByScoutId)
      .where(sql`status = 'PENDING_REVIEW'`),
  ]
);

/**
 * Scout pitches on open house requests (growth spec \u00a71). This is the pitch
 * board's write model; `house_request_responses` remains the legacy respond
 * trail. `listing_id` stores the `property_listings.id` ("" when the pitch
 * names only a listing code), `idempotency_key` dedupes client retries.
 */
export const houseRequestPitches = pgTable(
  "house_request_pitches",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => houseRequests.id, { onDelete: "cascade" }),
    scoutId: text("scout_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    listingId: text("listing_id").notNull().default(""),
    listingCode: text("listing_code").notNull().default(""),
    message: text("message").notNull().default(""),
    idempotencyKey: text("idempotency_key").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_house_request_pitches_request").on(table.requestId, table.createdAt),
    index("idx_house_request_pitches_scout").on(table.scoutId, table.createdAt),
    uniqueIndex("uq_house_request_pitches_idempotency")
      .on(table.idempotencyKey)
      .where(sql`idempotency_key <> ''`),
  ]
);

/**
 * Eldoret move-in add-ons directory (growth spec \u00a74). v1 is a plain verified
 * directory \u2014 no commission or referral tracking. Public reads only return
 * `active && verified` rows; admins curate from `/marketplace/admin`.
 */
export const moveInServices = pgTable(
  "move_in_services",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** `MOVERS` | `CLEANING` | `GAS_WATER` | `PEST_CONTROL` | `WIFI_CCTV` */
    category: text("category").notNull(),
    /** Canonical `254\u2026` business contact; "" until an admin fills it in. */
    phone: text("phone").notNull().default(""),
    areaCoverage: text("area_coverage").notNull().default(""),
    pricingNote: text("pricing_note").notNull().default(""),
    verified: boolean("verified").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_move_in_services_category").on(table.category, table.active, table.verified),
    index("idx_move_in_services_name").on(table.name),
  ]
);

/**
 * Public "Book Viewing" bookings (migration 0029). One row per client inquiry
 * on a live listing: the first active row holds the temporary
 * "Booked for Viewing" flag (`is_backup = false`); later active rows from
 * different phones are backup inquiries kept warm if the first viewer
 * cancels. The flag itself is derived from this table
 * (`pending`/`confirmed` and `expires_at` in the future) — `property_listings`
 * keeps `availability_status = 'available'` so backup viewers can still find
 * the listing, and uncompleted rows stop counting 48 hours after creation.
 * The raw client phone is stored only for the assigned scout/admin follow-up;
 * public surfaces never render it.
 */
export const viewingBookings = pgTable(
  "viewing_bookings",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id")
      .notNull()
      .references(() => propertyListings.id, { onDelete: "cascade" }),
    /** Denormalised for portal display/debug; the FK above is authoritative. */
    listingCode: text("listing_code").notNull().default(""),
    /** Assigned scout/agent (`property_listings.agent_id` at booking time). */
    agentId: text("agent_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    agencyId: text("agency_id").notNull().default(""),
    clientName: text("client_name").notNull(),
    /** Canonical `254[17]…` Kenyan mobile. */
    clientPhone: text("client_phone").notNull(),
    /** Keyed HMAC-SHA256 of the canonical phone (never a lookup secret). */
    phoneHmac: text("phone_hmac").notNull().default(""),
    /** Optional free text ("Tomorrow 10am"); "" when the client gave none. */
    preferredDayTime: text("preferred_day_time").notNull().default(""),
    /** True for backup inquiries queued behind the primary hold. */
    isBackup: boolean("is_backup").notNull().default(false),
    /** `pending` | `confirmed` | `viewed` | `cancelled` | `expired` */
    status: text("status").notNull().default("pending"),
    /** `created_at + 48h`; after this an uncompleted row no longer flags. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Instant-alert outcome: `pending` until the first dispatch settles, then
     * `sent_scout` | `sent_admin_fallback` | `hook_sent` |
     * `no_push_subscription` | `unconfigured` | `failed`.
     */
    notificationStatus: text("notification_status").notNull().default("pending"),
    notificationChannel: text("notification_channel").notNull().default(""),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    notificationError: text("notification_error").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_viewing_bookings_agent_status").on(table.agentId, table.status, table.createdAt),
    index("idx_viewing_bookings_listing_status").on(table.listingId, table.status, table.createdAt),
    index("idx_viewing_bookings_phone").on(table.clientPhone),
    index("idx_viewing_bookings_expiry").on(table.status, table.expiresAt),
    // One active booking per phone per listing — the duplicate guard.
    uniqueIndex("uq_viewing_bookings_active_phone_listing")
      .on(table.listingId, table.clientPhone)
      .where(sql`status IN ('pending', 'confirmed')`),
    // Exactly one primary (non-backup) hold per listing at a time.
    uniqueIndex("uq_viewing_bookings_active_primary")
      .on(table.listingId)
      .where(sql`status IN ('pending', 'confirmed') AND is_backup = FALSE`),
  ]
);

/**
 * Web Push subscriptions belonging to a scout/agent login (migration 0029).
 * Mirrors `house_alert_subscriptions` (tenant alerts) but keyed by the
 * marketplace agent so a new viewing booking can alert the listing's
 * assigned scout — and, when the scout has no active subscription, fall back
 * to the primary admin agent's subscriptions.
 */
export const agentPushSubscriptions = pgTable(
  "agent_push_subscriptions",
  {
    endpointHash: text("endpoint_hash").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => marketplaceAgents.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_agent_push_subscriptions_agent").on(table.agentId, table.disabledAt)]
);

/**
 * FCM device tokens for the multi-channel push layer (migration 0031).
 *
 * One row per device token (web PWA or Android APK/WebView). The token is
 * unique: re-registering the same token rebinds it to the latest user/role.
 * `preferredAreas` holds canonical Eldoret area labels (or the "all"
 * sentinel); `promoOptIn` gates promotional broadcasts. Single rooms are
 * never stored — validation rejects them before they reach this table.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().default(""),
    role: text("role").notNull().default("tenant"),
    fcmToken: text("fcm_token").notNull(),
    platform: text("platform").notNull().default("web"),
    preferredAreas: text("preferred_areas").array().notNull().default(sql`'{}'::text[]`),
    promoOptIn: boolean("promo_opt_in").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_push_subscriptions_fcm_token").on(table.fcmToken),
    index("idx_push_subscriptions_role_opt_in").on(table.role, table.promoOptIn),
    index("idx_push_subscriptions_user").on(table.userId),
  ]
);

/**
 * Opted-in WhatsApp broadcast recipients (migration 0031).
 *
 * One row per canonical phone number (254…). A STOP / UNSUBSCRIBE reply sets
 * `promoOptIn = FALSE` and stamps `optedOutAt`; broadcasts only ever target
 * rows with `promoOptIn = TRUE` and `optedOutAt IS NULL`. `unitTypes` holds
 * canonical unit categories (BEDSITTER, 1BR, 2BR, …) — single rooms are
 * rejected in validation and never stored.
 */
export const whatsappSubscribers = pgTable(
  "whatsapp_subscribers",
  {
    id: text("id").primaryKey(),
    phone: text("phone").notNull(),
    name: text("name").notNull().default(""),
    role: text("role").notNull().default("tenant"),
    preferredAreas: text("preferred_areas").array().notNull().default(sql`'{}'::text[]`),
    unitTypes: text("unit_types").array().notNull().default(sql`'{}'::text[]`),
    promoOptIn: boolean("promo_opt_in").notNull().default(false),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_whatsapp_subscribers_phone").on(table.phone),
    index("idx_whatsapp_subscribers_role_opt_in").on(table.role, table.promoOptIn),
    index("idx_whatsapp_subscribers_opted_out").on(table.optedOutAt),
  ]
);

export type MarketplaceAgentRow = typeof marketplaceAgents.$inferSelect;
export type RegistrationVerificationRow = typeof registrationVerifications.$inferSelect;
export type PropertyListingRow = typeof propertyListings.$inferSelect;
export type ListingPhoneHistoryRow = typeof listingPhoneHistory.$inferSelect;
export type MarketplaceAuditSettingsRow = typeof marketplaceAuditSettings.$inferSelect;
export type HouseRequestRow = typeof houseRequests.$inferSelect;
export type HouseAlertClientRow = typeof houseAlertClients.$inferSelect;
export type HouseAlertTokenRow = typeof houseAlertTokens.$inferSelect;
export type HouseAlertPushSubscriptionRow = typeof houseAlertPushSubscriptions.$inferSelect;
export type HouseAlertListingEventRow = typeof houseAlertListingEvents.$inferSelect;
export type HouseAlertDeliveryRow = typeof houseAlertDeliveries.$inferSelect;
export type HouseRequestResponseRow = typeof houseRequestResponses.$inferSelect;
export type HouseRequestClaimRow = typeof houseRequestClaims.$inferSelect;
export type HouseRequestPhoneUnlockRow = typeof houseRequestPhoneUnlocks.$inferSelect;
export type ScoutLeadPenaltyRow = typeof scoutLeadPenalties.$inferSelect;
export type ScoutTiktokAccountRow = typeof scoutTiktokAccounts.$inferSelect;
export type ListingTiktokPublishRow = typeof listingTiktokPublishes.$inferSelect;
export type WhatsappInboundLogRow = typeof whatsappInboundLog.$inferSelect;
export type ScoutReviewRow = typeof scoutReviews.$inferSelect;
export type ClientBlacklistRow = typeof clientBlacklist.$inferSelect;
export type HouseRequestPitchRow = typeof houseRequestPitches.$inferSelect;
export type MoveInServiceRow = typeof moveInServices.$inferSelect;
export type ViewingBookingRow = typeof viewingBookings.$inferSelect;
export type AgentPushSubscriptionRow = typeof agentPushSubscriptions.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
export type WhatsAppSubscriberRow = typeof whatsappSubscribers.$inferSelect;

/**
 * OTP challenges for the assistant's public financial access (0035).
 *
 * A visitor on the public site who types a phone number has proved nothing.
 * We issue a 4-digit code over the agency's WhatsApp, and only after it comes
 * back do we mint a session (random 32-byte token, stored hashed) that the
 * browser carries as an httpOnly cookie.
 *
 * `code_hash` is an HMAC keyed by `ASSISTANT_OTP_SECRET`, never a bare digest:
 * a 10,000-value space is trivial to reverse offline without a key.
 */
export const assistantOtpChallenges = pgTable(
  "assistant_otp_challenges",
  {
    id: text("id").primaryKey(),
    agencyId: text("agency_id").notNull(),
    /** Normalised `2547XXXXXXXX`. */
    phone: text("phone").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    /** `pending` | `verified` | `expired` | `locked` */
    status: text("status").notNull().default("pending"),
    /** Scope proved by the phone at issue time: admin | landlord | tenant. */
    role: text("role").notNull().default("guest"),
    tenantId: text("tenant_id").notNull().default(""),
    landlordName: text("landlord_name").notNull().default(""),
    actorName: text("actor_name").notNull().default(""),
    /** SHA-256 of the session token handed to the browser ('' until verified). */
    sessionTokenHash: text("session_token_hash").notNull().default(""),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    sessionExpiresAt: timestamp("session_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("idx_assistant_otp_phone").on(table.phone),
    index("idx_assistant_otp_session").on(table.sessionTokenHash),
    index("idx_assistant_otp_status").on(table.status),
  ]
);

export type AssistantOtpChallengeRow = typeof assistantOtpChallenges.$inferSelect;

/**
 * WebAuthn Passkeys ("Fingerprint / Face Scan") — migration 0038.
 *
 * One row per platform authenticator registered by an actor. The credential id
 * and COSE public key are stored base64url-encoded (no private key ever leaves
 * the device); `counter` is the authenticator's signature counter, updated on
 * every assertion to detect cloned authenticators. `actor_id` carries a
 * prefixed, stable identifier (`staff:<agency_users.id>`,
 * `agency:<agencies.id>`, `scout:<marketplaceAgents.id>`) and `session_scope`
 * records the session role the passkey is allowed to mint (`admin` |
 * `scout_only`). Every passkey login re-checks the live account/subscription
 * row before issuing `ambua_session` / `ambua_refresh`.
 */
export const webauthnCredentials = pgTable(
  "webauthn_credentials",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").notNull(),
    agencyId: text("agency_id").notNull(),
    /** Base64url credential ID (unique across the whole platform). */
    credentialId: text("credential_id").notNull(),
    /** Base64url COSE public key from attestation. */
    publicKey: text("public_key").notNull(),
    counter: integer("counter").notNull().default(0),
    /** JSON array of WebAuthn transports (e.g. ["internal", "hybrid"]). */
    transports: text("transports").array().notNull().default(sql`'{}'::text[]`),
    deviceName: text("device_name").notNull().default("This device"),
    /** Session role this credential may mint: `admin` | `scout_only`. */
    sessionScope: text("session_scope").notNull().default("admin"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_webauthn_credentials_credential_id").on(table.credentialId),
    index("idx_webauthn_credentials_actor").on(table.actorId, table.agencyId),
    index("idx_webauthn_credentials_scope").on(table.sessionScope),
  ]
);

export type WebAuthnCredentialRow = typeof webauthnCredentials.$inferSelect;
