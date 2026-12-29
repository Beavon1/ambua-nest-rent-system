import type { CollectionMode, PlotTerms, PlotTermsRow } from "./plot-terms";
import type { TotalPayable } from "./total-payable";
export type StampMode = "generated" | "image";
export type StampBorderStyle =
  | "double-circle"
  | "rectangle-double"
  | "badge-oval"
  | "dashed-rect";
export type StampPosition =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "center-watermark";

/** `scout_only` is a separate, least-privilege portal role, not an agency admin. */
export type ViewRole = "admin" | "caretaker" | "landlord" | "tenant" | "scout_only";

export type AgreementWorkflowStage =
  | "draft"
  | "pending_caretaker"
  | "pending_agent"
  | "pending_landlord"
  | "pending_tenant"
  | "executed";

export type VacateNoticeStatus =
  | "draft"
  | "requested"
  | "dispatched"
  | "signed"
  | "completed"
  | "cancelled";

export interface AgencySummaryItem {
  id: string;
  slug: string;
  name: string;
  displayName: string;
  planTier: string;
  subscriptionStatus: string;
  trialEndsAt: string;
  monthlyPlanPrice: number;
  isPrimary: boolean;
}

/**
 * One resolved M-Pesa destination (0033). `line` is pre-composed for printing:
 * "Paybill 100400 · Account: benom" or "Till 9597373 (Beavon Atambo)".
 */
export interface PayoutRail {
  kind: "paybill" | "till" | "";
  number: string;
  account: string;
  line: string;
  configured: boolean;
  source: "property" | "landlord" | "receiving" | "workspace" | "agency-default" | "none";
}

export interface SocialLink {
  platform: string;
  label: string;
  url: string;
}

export interface Agency {
  id: string;
  slug: string;
  name: string;
  displayName: string;
  defaultCommissionRate: number;
  /** Settings every plot follows unless it has its own. */
  terms: PlotTerms;
  currency: string;
  phone: string;
  secondaryPhone: string;
  email: string;
  address: string;
  paybillNumber: string;
  accountPrefix: string;
  paybillNotes: string;
  /**
   * Human-readable "where to pay" lines for the agency's active receiving
   * rails (Paybill / Till / bank / cash desk). Optional so every existing
   * literal `Agency` keeps compiling; receipts render nothing when absent.
   */
  receivingRails?: string[];
  /** Modes of payment the agency accepts (see `payment-rails.ts`). */
  paymentModes?: string[];
  /** TRUE when the office has STK Push prompts turned on. */
  stkEnabled?: boolean;
  /** Agency-wide default collection mode used when a plot sets none. */
  collectionModeDefault?: string;
  // ---- Workspace repair-routing defaults (migration 0032) ---------------
  /** `direct_to_landlord` | `agency_collected`. */
  defaultRentCollectionMode?: string;
  /** `landlord_direct` | `deduct_from_remittance` | `agency_advance`. */
  defaultRepairSettlementMode?: string;
  /** KES auto-approve ceiling for repairs; 0 = always ask the landlord. */
  autoApproveRepairLimitKes?: number;
  // ---- Split payment rails (migration 0033) ------------------------------
  /** Workspace rent rail (direct-to-landlord default). */
  rentPaybill?: string;
  rentTill?: string;
  rentAccountName?: string;
  /** Residual workspace penalty rail as stored ('' = platform default). */
  penaltyTill?: string;
  penaltyPaybill?: string;
  penaltyAccountName?: string;
  /** Effective penalty / agency-fee rail — always configured or desk fallback. */
  penaltyRail?: PayoutRail;
  /** Effective workspace-level rent rail (no property context). */
  rentRail?: PayoutRail;
  // ---- Public founder & agency profile (migration 0033) -----------------
  founderName?: string;
  founderTitle?: string;
  founderBio?: string;
  founderPhotoUrl?: string;
  cityCounty?: string;
  socialLinks?: SocialLink[];
  receiptThankYouNote: string;
  logoUrl: string;
  logoScale: number;
  stampMode: StampMode;
  stampImageUrl: string;
  stampTitle: string;
  stampSubtitle: string;
  stampFooter: string;
  stampColor: string;
  stampBorderStyle: StampBorderStyle;
  stampRotation: number;
  stampOpacity: number;
  stampPosition: StampPosition;
  stampScale: number;
  agentSignatureName: string;
  agentSignatureTitle: string;
  agentSignatureUrl: string;
  whatsappAutoSend: boolean;
  /** Print `Approved by <reviewer>` on A4 / 80mm receipts (default false). */
  showApprovalStampOnReceipts: boolean;
  // Multi-Tenant SaaS / White-Label fields
  planTier: string;
  subscriptionStatus: string;
  trialStartedAt: string;
  trialEndsAt: string;
  monthlyPlanPrice: number;
  /** Locked platform attribution — always rendered, never editable. */
  showPoweredBy: boolean;
  isPrimary: boolean;
  ownerName: string;
  // ---- Kenyan statutory identity (printed on every agency document) -------
  businessRegNo: string;
  kraPin: string;
  contactEmail: string;
  registeredAddress: string;
  accountingYearEnd: string;
}

export type StaffRole = "agency_owner" | "office_manager" | "field_agent";

export interface AgencyStaffItem {
  id: string;
  agencyId: string;
  email: string;
  fullName: string;
  phone: string;
  role: StaffRole;
  roleLabel: string;
  status: "active" | "suspended";
  /** TRUE while the account still uses the temporary password the CEO issued. */
  mustChangePassword: boolean;
  createdByName: string;
  createdAt: string;
  lastLoginAt: string;
  isSelf: boolean;
}

export type PendingApprovalKind =
  | "tenant"
  | "payment"
  | "plot"
  | "adjustment"
  | "eviction";

export type PendingApprovalStatus = "pending_approval" | "approved" | "rejected";

export interface PendingApprovalItem {
  id: string;
  kind: PendingApprovalKind;
  kindLabel: string;
  status: PendingApprovalStatus;
  summary: string;
  payload: Record<string, unknown>;
  targetId: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  tenantName: string;
  submittedByUserId: string;
  submittedByName: string;
  reviewedByUserId: string;
  reviewedByName: string;
  reviewedAt: string;
  reviewNote: string;
  appliedEntityId: string;
  createdAt: string;
  /** Human sentence used by the queue: "Created by A · awaiting B". */
  makerCheckerLine: string;
}

/** Effective repair routing resolved for one property (migration 0032). */
export interface PlotRepairRouting {
  rentCollectionMode: "direct_to_landlord" | "agency_collected";
  rentCollectionLabel: string;
  repairSettlementMode: "landlord_direct" | "deduct_from_remittance" | "agency_advance";
  repairSettlementLabel: string;
  /** KES; 0 = every repair asks the landlord first. */
  autoApproveRepairLimitKes: number;
  /** '' = no default fundi on the property. */
  defaultVendorId: string;
  autoDispatchAssignedVendor: boolean;
}

export interface PlotSummary {
  id: string;
  agencyId: string;
  name: string;
  code: string;
  location: string;
  landlordName: string;
  landlordPhone: string;
  caretakerName: string;
  caretakerPhone: string;
  /** Effective settings: the plot's own where set, otherwise the agency's. */
  terms: PlotTerms;
  /** The plot's own settings; "" or null follows the agency. */
  /**
   * Legacy per-plot term overrides. `rentCollectionMode` is excluded: routing
   * lives in their own columns and its own `repairRouting` block below.
   */
  overrides: Required<Omit<PlotTermsRow, "rentCollectionMode">>;
  landlordPaybill: string;
  landlordTill: string;
  landlordBankName: string;
  landlordBankAccount: string;
  remitUtilities: boolean;
  /** Water ENTRY-mode default for the plot: 'direct' | 'metered' (0015). */
  waterBillingMode: string;
  waterRatePerUnit: number;
  serviceFeeAmount: number;
  serviceFeeLabel: string;
  totalUnits: number;
  notes: string;
  /** Tenant-facing house rules for the Tenant Portal lease summary. */
  houseRules?: string;
  /** Latest plot-wide announcement for tenants. */
  announcements?: string;
  /** JSON array of `agency_users.id` allowed on this plot ("" = everyone). */
  restrictedAgentIds: string;
  /** Who manages the property: `AGENT` (default) or `LANDLORD` (migration 0025). */
  managedBy?: "AGENT" | "LANDLORD";
  /** Effective repair routing (property override → workspace default). */
  repairRouting?: PlotRepairRouting;
  /** Raw property overrides; '' / null means "follow the workspace". */
  rentCollectionModeOverride?: string;
  repairSettlementModeOverride?: string;
  autoApproveRepairLimitOverride?: number | null;
  // ---- Split payment rails (migration 0033) -----------------------------
  /** Effective rent rail for this property ('' fallback when unset). */
  rentRail?: PayoutRail;
  /** Effective penalty / agency-fee rail for this property. */
  penaltyRail?: PayoutRail;
  /** Raw per-property overrides ('' = inherit the workspace rail). */
  rentPaybillOverride?: string;
  rentTillOverride?: string;
  rentAccountNameOverride?: string;
  penaltyTillOverride?: string;
  penaltyPaybillOverride?: string;
  penaltyAccountNameOverride?: string;
  /** Water Paybill business number configured for this property. */
  waterPaybillBusinessNo: string;
  /** Default water account for the property (tenants may override). */
  waterPaybillAccountNo: string;
  activeTenants: number;
  totalTenants: number;
  expectedRent: number;
  collectedRent: number;
  /** Unpaid rent that is past its due date and grace days. */
  balanceArrears: number;
  commissionAmount: number;
  /** Rent less commission where the agency collects; 0 on direct plots. */
  netLandlordPayable: number;
  /** Commission due to the agency where the landlord collects. */
  commissionReceivable: number;
  collectionRate: number;
}

export type TenantPaymentStatus =
  | "paid"
  | "partial"
  /** Unpaid, but the plot's due day and grace days have not passed. */
  | "due_soon"
  | "arrears"
  | "overpaid"
  | "vacated"
  | "vacant";

export type WhatsAppReceiptStatus =
  | "sent"
  | "pending"
  | "manual_ready"
  | "failed";

export interface TenantLedgerItem {
  id: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  caretakerName: string;
  collectionMode: CollectionMode;
  rentDueDay: number;
  /** Date this month's rent falls due on the plot (`YYYY-MM-DD`). */
  rentDueDate: string;
  /** Till, Paybill or bank account this tenant pays into; "" when not set. */
  payTo: string;
  unitNumber: string;
  fullName: string;
  phone: string;
  idNumber: string;
  monthlyRent: number;
  /** Deposit typed on the tenant record. */
  depositAmount: number;
  /** Deposit money verified on the ledger (live deposit allocations). */
  depositReceipted: number;
  /** What to display: the larger of the two, never their sum. */
  depositOnFile: number;
  arrearsBroughtForward: number;
  status: string;
  lockoutActive: boolean;
  lockoutPenaltyDue: number;
  agreementFeePaid: boolean;
  moveInDate: string;
  notes: string;
  expectedForPeriod: number;
  paidForPeriod: number;
  balanceForPeriod: number;
  paymentStatus: TenantPaymentStatus;
  lastMpesaCode: string;
  lastPaymentDate: string;
  paymentCountForPeriod: number;
  /** Water billed for the active month (multi-unit plots with own meters). */
  currentWaterBill: number;
  /** Water carried forward from earlier months and still unsettled. */
  waterArrears: number;
  /** currentWaterBill + waterArrears — what the tenant must pay for water. */
  waterTotalDue: number;
  /**
   * Water ledger (gross billed figures, migration 0015): the B/F and current
   * bill as billed before payments were allocated, the Water Paid applied to
   * them, and any overpayment held as credit. `waterArrears` /
   * `currentWaterBill` above stay NET (still owed) for existing callers.
   */
  waterArrearsBf: number;
  waterCurrentGross: number;
  waterPaid: number;
  waterCredit: number;
  /** Signed water balance: negative = credit. */
  waterBalance: number;
  /** 'paid' | 'arrears' | 'credit' */
  waterStatus: string;
  /** Last water M-Pesa code + date ('' when no water payment yet). */
  lastWaterMpesaCode: string;
  lastWaterPaymentDate: string;
  /** Effective water ENTRY mode for this unit: 'direct' | 'metered'. */
  waterBillingMode: string;
  /** Stored per-unit entry-mode override ('' = plot default). */
  waterBillingModeOverride: string;
  /** Entry mode that produced the open bill: 'direct'|'metered'|'shared'|''. */
  waterCurrentMode: string;
  /** Rent, water, fees and earlier balances in one itemised total. */
  payable: TotalPayable;
  /** An agreed payment plan stops automatic lockout penalties. */
  paymentPlanActive: boolean;
  paymentPlanNote: string;
  /** `YYYY-MM` of the bill held in currentWaterBill. */
  waterBillingMonth: string;
  /** Unit-level water account override; blank = use the plot default. */
  waterAccountNo: string;
  /** The owning plot's water Paybill settings (for the reminder preview). */
  plotWaterPaybillBusinessNo: string;
  plotWaterPaybillAccountNo: string;
  /** Maker-Checker stamps. */
  createdByName: string;
  approvedByName: string;
  approvalStatus: string;
  /** Portal link delivery: '' | sending | sent | failed | skipped_no_phone. */
  portalLinkStatus: string;
  portalLinkId: string;
  portalLinkSentAt: string;
  portalLinkError: string;
}

export interface PaymentItem {
  id: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  amount: number;
  mpesaCode: string;
  paymentMethod: string;
  paymentDate: string;
  billingPeriod: string;
  notes: string;
  bankVerified: boolean;
  bankVerifiedAt: string;
  whatsappReceiptStatus: WhatsAppReceiptStatus;
  whatsappReceiptSentAt: string;
  whatsappReceiptError: string;
  whatsappReceiptMessageId: string;
  createdAt: string;
  /** Maker-Checker stamps. */
  createdByName: string;
  approvedByName: string;
  approvalStatus: string;
  // ---- Signed receipts --------------------------------------------------
  /** When the approver committed it; '' while the receipt is provisional. */
  approvedAt?: string;
  approvedByRole?: string;
  /** Managing agent signature **as it was at approval time** (PNG data URL or typed name). */
  agencySignatureSnapshot?: string;
  agencySignerName?: string;
  agencySignerTitle?: string;
  /** JSON stamp snapshot used on the receipt ('{}' when none). */
  agencyStampJson?: string;
  /** Landlord Stage-3 sign-off snapshot. */
  landlordSignatureSnapshot?: string;
  landlordStampJson?: string;
  landlordSignedAt?: string;
  landlordSignedByName?: string;
  /**
   * Multi-rail metadata. Optional so cached/imported payloads keep compiling;
   * receipts print the split only when a charge actually carries one.
   */
  paymentMode?: string;
  receivingMode?: string;
  chargeType?: string;
  rentAmount?: number;
  waterAmount?: number;
  powerAmount?: number;
  penaltyAmount?: number;
  depositAmount?: number;
  /** Id shared by every line of one split transaction ('' = not split). */
  splitGroupId?: string;
  splitParentId?: string;
  approvalStage?: string;
  voidedAt?: string;
  voidReason?: string;
  voidedByName?: string;
}

export interface AgreementVersionEntry {
  version: number;
  updatedAt: string;
  updatedBy: string;
  note: string;
  monthlyRent: number;
  depositAmount: number;
  workflowStage: string;
}

export interface AgreementItem {
  id: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  startDate: string;
  endDate: string;
  monthlyRent: number;
  depositAmount: number;
  status: string;
  terms: string;
  signedAt: string;
  signToken: string;
  workflowStage: AgreementWorkflowStage;
  requiresCaretakerApproval: boolean;
  caretakerApprovedAt: string;
  caretakerApprovedBy: string;
  caretakerNotes: string;
  agentStampedAt: string;
  agentStampedBy: string;
  landlordStampedAt: string;
  landlordStampedBy: string;
  landlordStampLabel: string;
  tenantSignedAt: string;
  tenantSignMethod: string;
  tenantSignatureName: string;
  tenantSignatureData: string;
  signedFileName: string;
  signedFileUrl: string;
  agreementDate: string;
  rentDueDay: number;
  rentDueTime: string;
  lockoutPenalty: number;
  agreementFee: number;
  noticePeriodDays: number;
  isLocked: boolean;
  lockedAt: string;
  lockedReason: string;
  version: number;
  versionHistory: AgreementVersionEntry[];
}

export type InspectionPhase = "move_in" | "move_out";

export type InspectionPhotoCondition =
  | "good"
  | "fair"
  | "wear"
  | "damage"
  | "missing";

export interface InspectionPhotoItem {
  id: string;
  inspectionId: string;
  agencyId: string;
  plotId: string;
  tenantId: string;
  agreementId: string;
  phase: InspectionPhase;
  areaLabel: string;
  photoUrl: string;
  fileName: string;
  conditionStatus: InspectionPhotoCondition;
  notes: string;
  uploadedByRole: string;
  uploadedByName: string;
  isLocked: boolean;
  lockedAt: string;
  /** TRUE when appended after the agreement was signed. */
  addedPostSigning: boolean;
  capturedAt: string;
  createdAt: string;
}

export interface HouseInspectionItem {
  id: string;
  agencyId: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  agreementId: string;
  moveInNotes: string;
  moveInSignedAt: string;
  moveInSignedBy: string;
  moveInLocked: boolean;
  moveInLockedAt: string;
  moveOutNotes: string;
  moveOutSignedAt: string;
  moveOutSignedBy: string;
  moveOutLocked: boolean;
  moveOutLockedAt: string;
  comparisonSummary: string;
  damageDeductionEstimate: number;
  tenantAckRequestedAt: string;
  tenantAckRequestedBy: string;
  tenantAckAt: string;
  tenantAckName: string;
  photos: InspectionPhotoItem[];
  createdAt: string;
  updatedAt: string;
}

export interface VacateNoticeItem {
  id: string;
  agencyId: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  tenantId: string;
  tenantName: string;
  tenantPhone: string;
  unitNumber: string;
  signToken: string;
  noticeDate: string;
  vacateDate: string;
  reason: string;
  depositNotes: string;
  arrearsSnapshot: number;
  noticeBody: string;
  initiatedBy: string;
  status: VacateNoticeStatus;
  caretakerDispatchedAt: string;
  caretakerName: string;
  tenantSignedAt: string;
  tenantSignatureName: string;
  tenantSignatureData: string;
  signedFileName: string;
  signedFileUrl: string;
  createdAt: string;
}

export interface MpesaSubmissionItem {
  id: string;
  agencyId: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  submittedByRole: string;
  submittedByName: string;
  rawMessage: string;
  mpesaCode: string;
  parsedAmount: number;
  parsedSender: string;
  parsedDate: string;
  billingPeriod: string;
  status: "pending_approval" | "approved" | "rejected";
  reviewedBy: string;
  reviewedAt: string;
  rejectionReason: string;
  paymentId: string;
  createdAt: string;
}

export interface BankMessageItem {
  id: string;
  agencyId: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  billingPeriod: string;
  bankName: string;
  rawMessage: string;
  extractedAmount: number;
  extractedRef: string;
  extractedDate: string;
  extractedSender: string;
  matchStatus: "verified_match" | "partial_match" | "unmatched";
  matchedPaymentId: string;
  matchedTenantId: string;
  matchedSummary: string;
  caretakerNotified: boolean;
  agentNotified: boolean;
  createdAt: string;
}

export interface ReminderScheduleItem {
  id: string;
  agencyId: string;
  enabled: boolean;
  sendLastDay: boolean;
  sendDay5: boolean;
  sendDay10: boolean;
  stopWhenPaid: boolean;
  defaultChannel: "whatsapp" | "sms" | "log";
  templateLastDay: string;
  templateDay5: string;
  templateDay10: string;
  lastRunAt: string;
  lastRunSlot: string;
  ladder: ReminderLadder;
}

/** Automatic reminders and lockout protection. */
export interface ReminderLadder {
  ladderEnabled: boolean;
  rentDueDay: number;
  preDueEnabled: boolean;
  preDueDays: number;
  overdueEnabled: boolean;
  overdueDays: number;
  autoLockoutEnabled: boolean;
  lockoutDays: number;
  lockoutPenalty: number;
}

export interface ReminderRunItem {
  id: string;
  agencyId: string;
  billingPeriod: string;
  scheduleSlot: string;
  triggerMode: string;
  tenantsEvaluated: number;
  tenantsDue: number;
  tenantsSkippedPaid: number;
  messagesLogged: number;
  summary: string;
  createdAt: string;
}

export interface SystemNotificationItem {
  id: string;
  agencyId: string;
  recipientRole: "agent" | "caretaker" | "landlord" | "tenant";
  category: string;
  title: string;
  message: string;
  relatedId: string;
  isRead: boolean;
  createdAt: string;
}

export interface RemittanceItem {
  id: string;
  plotId: string;
  plotName: string;
  landlordName: string;
  billingPeriod: string;
  grossCollected: number;
  commissionRate: number;
  commissionAmount: number;
  netRemitted: number;
  remittanceDate: string;
  referenceCode: string;
  paymentMethod: string;
  status: string;
  stampLabel: string;
  notes: string;
  createdAt: string;
}

export interface TenantMessageItem {
  id: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  messageType: "reminder" | "thank_you" | "custom";
  channel: "whatsapp" | "sms" | "copy" | "log";
  billingPeriod: string;
  subject: string;
  body: string;
  recipientPhone: string;
  createdAt: string;
}

export interface ManagementLetterItem {
  id: string;
  agencyId: string;
  plotId: string;
  landlordName: string;
  landlordPhone: string;
  landlordEmail: string;
  propertyName: string;
  propertyLocation: string;
  unitCount: number;
  commissionRate: number;
  customTerms: string;
  letterSubject: string;
  letterBody: string;
  status: "draft" | "sent" | "accepted";
  sentChannel: string;
  sentAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface LandlordPortfolioSummary {
  landlordName: string;
  landlordPhone: string;
  plotIds: string[];
  plotNames: string[];
  plotCount: number;
  totalUnits: number;
  activeTenants: number;
  expectedRent: number;
  collectedRent: number;
  /** Unpaid rent that is past its due date and grace days. */
  balanceArrears: number;
  commissionAmount: number;
  /** Rent less commission where the agency collects; 0 on direct plots. */
  netLandlordPayable: number;
  /** Commission due to the agency where the landlord collects. */
  commissionReceivable: number;
  collectionRate: number;
}

export interface CaretakerAssignmentSummary {
  caretakerName: string;
  caretakerPhone: string;
  plotIds: string[];
  plotNames: string[];
  plotCount: number;
  activeTenants: number;
}

export interface WhatsAppAiLogItem {
  id: string;
  agencyId: string;
  senderPhone: string;
  verifiedRole: "admin" | "landlord" | "caretaker" | "tenant" | "guest";
  verifiedActorName: string;
  scopeSummary: string;
  inboundMessage: string;
  aiReply: string;
  intent: string;
  handoffRequired: boolean;
  privacyBlocked: boolean;
  channel: "webhook" | "simulator";
  provider: "openai" | "rule_engine";
  whatsappMessageId: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  agencyId: string;
  actorRole: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface BackupLogItem {
  id: string;
  action: string;
  format: string;
  summary: string;
  recordsProcessed: number;
  createdAt: string;
}

export interface WorkspaceKpis {
  totalExpected: number;
  totalCollected: number;
  totalBalance: number;
  managementCommission: number;
  effectiveCommissionRate: number;
  netLandlordPayable: number;
  /** Part of the commission that landlords who collect rent still owe or paid. */
  commissionReceivable: number;
  collectionRate: number;
  activeTenantsCount: number;
  paidTenantsCount: number;
  partialTenantsCount: number;
  arrearsTenantsCount: number;
  totalPlotsCount: number;
}


/**
 * Session / portal access types
 * -----------------------------
 * `SessionInfo` is what the server hands to a portal page or the dashboard. It
 * never contains the session token itself (that lives in an httpOnly cookie).
 */
export interface SessionInfo {
  authenticated: boolean;
  role: ViewRole;
  agencyId: string;
  agencyName: string;
  actorName: string;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  scopeLabel: string;
  expiresAt: string;
  /** Staff signed in with the agency's shared code: no personal name on file. */
  sharedCode: boolean;
}

export interface PortalAccessCodeItem {
  id: string;
  agencyId: string;
  role: ViewRole;
  label: string;
  landlordName: string;
  caretakerName: string;
  tenantId: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
  useCount: number;
  revokedAt: string;
}

export type PortalSlug = "landlord" | "caretaker" | "tenant" | "workspace";

export interface WorkspacePayload {
  billingPeriod: string;
  agency: Agency;
  agenciesList: AgencySummaryItem[];
  kpis: WorkspaceKpis;
  plots: PlotSummary[];
  landlordsSummary: LandlordPortfolioSummary[];
  caretakersSummary: CaretakerAssignmentSummary[];
  tenants: TenantLedgerItem[];
  payments: PaymentItem[];
  /** Admin only: voided rows, excluded from every total. */
  voidedPayments: PaymentItem[];
  agreements: AgreementItem[];
  inspections: HouseInspectionItem[];
  notices: VacateNoticeItem[];
  mpesaSubmissions: MpesaSubmissionItem[];
  bankMessages: BankMessageItem[];
  reminderSchedule: ReminderScheduleItem;
  reminderRuns: ReminderRunItem[];
  notifications: SystemNotificationItem[];
  remittances: RemittanceItem[];
  messages: TenantMessageItem[];
  managementLetters: ManagementLetterItem[];
  whatsappAiLogs: WhatsAppAiLogItem[];
  auditLogs: AuditLogItem[];
  availablePeriods: string[];
  backupLogs: BackupLogItem[];
  databaseTables: string[];
  /** Staff context of the signed-in actor. */
  staffRole: string;
  staffRoleLabel: string;
  staffUserId: string;
  staffName: string;
  /** TRUE when this staff login still needs to replace its temporary password. */
  staffMustChangePassword: boolean;
  /** Team directory (CEO + managers see the roster; agents see themselves). */
  staffUsers: AgencyStaffItem[];
  /** Maker-Checker queue, newest first. */
  pendingApprovals: PendingApprovalItem[];
  pendingApprovalCount: number;
  /** Payments held in suspense: unmatched or waiting for a refund. */
  suspenseCount: number;
  syncedAt: string;
}

export interface AmbuaBackupV3Plot {
  id?: string;
  name: string;
  code?: string;
  location?: string;
  landlordName?: string;
  landlord?: string;
  landlordPhone?: string;
  caretakerName?: string;
  caretakerPhone?: string;
  commissionRate?: number;
  commission?: number;
  totalUnits?: number;
  notes?: string;
  /** Collection mode, commission, due-day and landlord account settings. */
  terms?: Record<string, string | number | null>;
}

export interface AmbuaBackupV3Tenant {
  id?: string;
  plotId?: string;
  plotName?: string;
  unitNumber: string;
  fullName: string;
  phone?: string;
  idNumber?: string;
  monthlyRent: number;
  depositAmount?: number;
  arrearsBroughtForward?: number;
  status?: string;
  moveInDate?: string;
  notes?: string;
}

export interface AmbuaBackupV3Payment {
  id?: string;
  plotId?: string;
  plotName?: string;
  tenantId?: string;
  tenantName?: string;
  unitNumber?: string;
  amount: number;
  mpesaCode?: string;
  paymentMethod?: string;
  paymentDate: string;
  billingPeriod: string;
  notes?: string;
  // Added 2026-12: void state and allocations. Absent in older backups.
  approvalStage?: string;
  voidedAt?: string;
  voidReason?: string;
  voidedByName?: string;
  chargeType?: string;
  rentAmount?: number;
  waterAmount?: number;
  powerAmount?: number;
  penaltyAmount?: number;
  depositAmount?: number;
  splitGroupId?: string;
  splitParentId?: string;
}

export interface AmbuaBackupV3Agreement {
  id?: string;
  plotId?: string;
  plotName?: string;
  tenantId?: string;
  tenantName?: string;
  unitNumber?: string;
  startDate: string;
  endDate?: string;
  monthlyRent: number;
  depositAmount?: number;
  status?: string;
  terms?: string;
  signedAt?: string;
}

export interface AmbuaBackupV3Remittance {
  id?: string;
  plotId?: string;
  plotName?: string;
  landlordName: string;
  billingPeriod: string;
  grossCollected: number;
  commissionRate: number;
  commissionAmount: number;
  netRemitted: number;
  remittanceDate: string;
  referenceCode?: string;
  paymentMethod?: string;
  status?: string;
  stampLabel?: string;
  notes?: string;
}

export interface AmbuaBackupV3Message {
  id?: string;
  plotId?: string;
  plotName?: string;
  tenantId?: string;
  tenantName?: string;
  unitNumber?: string;
  messageType?: string;
  channel?: string;
  billingPeriod?: string;
  subject?: string;
  body: string;
  recipientPhone?: string;
}

export interface AmbuaBackupV3 {
  format: "ambua-nest-v3";
  version: number;
  exportedAt: string;
  agency: {
    id?: string;
    name: string;
    displayName?: string;
    defaultCommissionRate: number;
    terms?: Record<string, string | number | null>;
    currency: string;
    phone?: string;
    secondaryPhone?: string;
    email?: string;
    address?: string;
    paybillNumber?: string;
    accountPrefix?: string;
    paybillNotes?: string;
    receiptThankYouNote?: string;
    logoUrl?: string;
    logoScale?: number;
    stampMode?: StampMode;
    stampImageUrl?: string;
    stampTitle?: string;
    stampSubtitle?: string;
    stampFooter?: string;
    stampColor?: string;
    stampBorderStyle?: StampBorderStyle;
    stampRotation?: number;
    stampOpacity?: number;
    stampPosition?: StampPosition;
    stampScale?: number;
  };
  plots: AmbuaBackupV3Plot[];
  tenants: AmbuaBackupV3Tenant[];
  payments: AmbuaBackupV3Payment[];
  agreements: AmbuaBackupV3Agreement[];
  remittances?: AmbuaBackupV3Remittance[];
  messages?: AmbuaBackupV3Message[];
}

export interface RestoreStats {
  plotsInserted: number;
  plotsUpdated: number;
  tenantsInserted: number;
  tenantsUpdated: number;
  paymentsInserted: number;
  paymentsUpdated: number;
  paymentsSkipped: number;
  agreementsInserted: number;
  agreementsUpdated: number;
  remittancesInserted?: number;
  remittancesUpdated?: number;
  messagesInserted?: number;
  warnings: string[];
  durationMs: number;
}

export interface QueuedOfflinePayment {
  localId: string;
  tenantId: string;
  tenantName: string;
  plotId: string;
  plotName: string;
  unitNumber: string;
  amount: number;
  mpesaCode: string;
  paymentMethod: string;
  paymentDate: string;
  billingPeriod: string;
  notes: string;
  /** Pasted M-Pesa SMS and the exact transaction time, when available. */
  rawMessage?: string;
  transactionTime?: string;
  transactionAt?: string;
  payerName?: string;
  payerPhone?: string;
  /** Payment type chosen in the record-payment modal: rent | deposit | water. */
  chargeType?: string;
  rentAmount?: number;
  waterAmount?: number;
  depositAmount?: number;
  queuedAt: string;
}
