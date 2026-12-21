/**
 * Structured caretaker / landlord submissions without touching the schema.
 *
 * The portal captures far richer data than the original text columns were
 * designed for (compound vs unit scope, repair categories, compressed photos,
 * meter snapshots, move-in/out checklists, the 3-stage approval chain). Rather
 * than altering PostgreSQL tables or Drizzle migrations, the structured payload
 * travels inside the free-text column the row already owns, fenced by a marker
 * that is invisible when the text is rendered:
 *
 *   Rotten drain outside unit A3
 *
 *   <!--ambua:meta {"kind":"repair","workflow":"caretaker_submitted",…} -->
 *
 * `decodeMeta()` always returns the human text (marker stripped) plus the parsed
 * metadata, so every reader — admin, landlord, printouts — sees clean prose and
 * the workflow state separately. `encodeMeta()` is idempotent: re-encoding a
 * value replaces the previous envelope instead of stacking a second one.
 *
 * Money rules are untouched here: nothing in this module writes to `payments`,
 * changes commission, or marks rent as paid. A caretaker M-Pesa paste is only
 * ever queued for admin reconciliation.
 */

export const META_START = "<!--ambua:meta ";
export const META_END = " -->";

/**
 * Largest accepted data URL for a single photo. Clients compress to the
 * ~500 KB target (1280px long edge); the server hard limit is ~512 KB of
 * binary (~700k base64 characters) per photo — anything bigger is rejected
 * before it can bloat the text column the envelope lives in.
 */
export const MAX_PHOTO_CHARS = 700_000;
/** Photos per submission. */
export const MAX_PHOTOS = 3;
/** Combined size guard for one submission envelope. */
export const MAX_PHOTO_TOTAL_CHARS = 2_100_000;

/** 3-stage chain: caretaker → admin → landlord. */
export type WorkflowStage =
  | "caretaker_submitted"
  | "tenant_submitted"
  | "admin_reviewed"
  | "pending_landlord_approval"
  | "approved"
  | "rejected"
  | "queried"
  | "on_hold"
  | "resolved";

export type SubmissionKind =
  | "repair"
  | "vacate_intent"
  | "turnover"
  | "meter"
  | "checklist"
  | "mpesa_paste"
  | "deposit_settlement"
  | "statement_ack"
  | "eviction_authorization";

export type RepairCategory =
  | "door_lock"
  | "plumbing"
  | "electrical"
  | "leak"
  | "window"
  | "drainage"
  | "security"
  | "lighting"
  | "other";

export type RepairScope = "unit" | "compound";

export const REPAIR_CATEGORIES: { id: RepairCategory; label: string }[] = [
  { id: "door_lock", label: "Door / Lock" },
  { id: "plumbing", label: "Plumbing / water" },
  { id: "electrical", label: "Electrical" },
  { id: "leak", label: "Leak" },
  { id: "window", label: "Window" },
  { id: "drainage", label: "Drainage / sewer" },
  { id: "security", label: "Security" },
  { id: "lighting", label: "Lighting" },
  { id: "other", label: "Other" },
];

/** Human label for a repair category id (falls back to "Other"). */
export function repairCategoryLabel(category: unknown): string {
  const raw = typeof category === "string" ? category.trim().toLowerCase() : "";
  return REPAIR_CATEGORIES.find((entry) => entry.id === raw)?.label ?? "Other";
}

export const REPAIR_SCOPES: { id: RepairScope; label: string }[] = [
  { id: "unit", label: "Inside one unit" },
  { id: "compound", label: "Compound / common area" },
];

export type ChecklistState = "pass" | "attention" | "fail";

export const CHECKLIST_ITEMS: {
  key: "keys" | "locks" | "switches" | "paint" | "cleanliness";
  label: string;
}[] = [
  { key: "keys", label: "Keys handed over / returned" },
  { key: "locks", label: "Door & window locks" },
  { key: "switches", label: "Switches, sockets & bulbs" },
  { key: "paint", label: "Paint & wall condition" },
  { key: "cleanliness", label: "Cleanliness" },
];

export interface SubmissionPhoto {
  /** Short stable id so the UI can key the <img>. */
  id: string;
  /** Compressed `data:image/jpeg;base64,…` payload. */
  dataUrl: string;
  name?: string;
}

export interface WorkflowEvent {
  stage: WorkflowStage;
  at: string;
  by: string;
  role: "caretaker" | "landlord" | "admin" | "system" | "tenant";
  note?: string;
}

export interface SubmissionMeta {
  kind: SubmissionKind;
  workflow: WorkflowStage;
  scope?: RepairScope;
  category?: RepairCategory;
  photos?: SubmissionPhoto[];
  checklist?: Partial<Record<"keys" | "locks" | "switches" | "paint" | "cleanliness", ChecklistState>>;
  checklistNotes?: string;
  keyHandoff?: {
    direction: "handed_over" | "returned";
    at: string;
    toName: string;
    note: string;
  };
  meter?: {
    reading: number;
    unit: "m3" | "kwh";
    photo?: string;
    readingDate: string;
  };
  /** Portal access link that created the submission (audit + abuse tracing). */
  submittedByToken?: string;
  submittedByRole?: "caretaker" | "landlord" | "admin" | "tenant";
  submittedByName?: string;
  submittedAt?: string;
  adminNotes?: string;
  estimate?: number;
  landlord?: {
    decision: "approved" | "queried" | "rejected" | "on_hold" | "confirmed" | "disputed";
    note: string;
    at: string;
    byToken: string;
    byName: string;
  };
  deposit?: {
    refund: number;
    deductions: number;
    note: string;
  };
  /**
   * Tenant-submitted Notice to Vacate (`/api/portal/[token]/vacate`).
   * The reference is the tenant-facing `ANR/NTV/YYYY-NNN` number; the refund
   * number is the M-Pesa line the deposit must go back to; the checklist is
   * the agency-owned Deposit Refund Checklist surfaced in both portals.
   */
  vacate?: {
    reference: string;
    refundMpesaNumber: string;
    noticePeriodDays: number;
    checklist: {
      keysReturned: string;
      inspection: string;
      finalWater: string;
      refundStatus: string;
    };
  };
  history?: WorkflowEvent[];
}

/** Badge copy + tone per workflow stage, shared by all three views. */
export const WORKFLOW_LABELS: Record<
  WorkflowStage,
  { label: string; className: string }
> = {
  caretaker_submitted: {
    label: "Caretaker submitted",
    className: "bg-sky-50 text-sky-800 ring-sky-200",
  },
  tenant_submitted: {
    label: "Tenant submitted",
    className: "bg-violet-50 text-violet-800 ring-violet-200",
  },
  admin_reviewed: {
    label: "Admin reviewed",
    className: "bg-indigo-50 text-indigo-800 ring-indigo-200",
  },
  pending_landlord_approval: {
    label: "Pending landlord approval",
    className: "bg-amber-50 text-amber-900 ring-amber-200",
  },
  approved: {
    label: "Approved",
    className: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  },
  rejected: {
    label: "Rejected",
    className: "bg-rose-50 text-rose-800 ring-rose-200",
  },
  queried: {
    label: "Queried",
    className: "bg-orange-50 text-orange-900 ring-orange-200",
  },
  on_hold: {
    label: "On hold",
    className: "bg-slate-100 text-slate-700 ring-slate-300",
  },
  resolved: {
    label: "Resolved",
    className: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  },
};

const STAGE_ORDER: WorkflowStage[] = [
  "caretaker_submitted",
  "tenant_submitted",
  "admin_reviewed",
  "pending_landlord_approval",
  "approved",
  "rejected",
  "queried",
  "on_hold",
  "resolved",
];

/** True when `stage` is one of the known workflow values. */
export function isWorkflowStage(value: unknown): value is WorkflowStage {
  return typeof value === "string" && (STAGE_ORDER as string[]).includes(value);
}

/** Strips ALL existing envelopes and returns the human text only. */
export function stripMeta(value: string | null | undefined): string {
  let raw = value ?? "";
  while (true) {
    const start = raw.indexOf(META_START);
    if (start === -1) break;
    const end = raw.indexOf(META_END, start);
    if (end === -1) {
      raw = raw.slice(0, start);
      break;
    }
    raw = `${raw.slice(0, start)}${raw.slice(end + META_END.length)}`;
  }
  return raw.trim();
}

/** Parses the envelope (if any) and always returns the clean human text. */
export function decodeMeta(value: string | null | undefined): {
  text: string;
  meta: SubmissionMeta | null;
} {
  const raw = value ?? "";
  const start = raw.indexOf(META_START);
  if (start === -1) return { text: raw.trim(), meta: null };
  const end = raw.indexOf(META_END, start);
  if (end === -1) return { text: stripMeta(raw), meta: null };

  const json = raw.slice(start + META_START.length, end);
  const text = `${raw.slice(0, start)}${raw.slice(end + META_END.length)}`.trim();

  try {
    const parsed = JSON.parse(json) as Partial<SubmissionMeta>;
    if (!parsed || typeof parsed !== "object" || !parsed.kind) {
      return { text, meta: null };
    }
    return {
      text,
      meta: {
        ...parsed,
        kind: parsed.kind,
        workflow: isWorkflowStage(parsed.workflow)
          ? parsed.workflow
          : "caretaker_submitted",
      } as SubmissionMeta,
    };
  } catch {
    // Corrupt envelope: never lose the human text over it.
    return { text, meta: null };
  }
}

/**
 * Writes the envelope after the human text. Idempotent — the previous envelope
 * is removed first, so a row can be re-saved through the review workflow any
 * number of times without growing.
 */
export function encodeMeta(
  humanText: string | null | undefined,
  meta: SubmissionMeta
): string {
  const base = stripMeta(humanText)
    .replace(/<!--/g, "")
    .replace(/-->/g, "")
    .trim();
  const payload = JSON.stringify(meta).replace(/-->/g, "--\\u003e");
  return base ? `${base}\n\n${META_START}${payload}${META_END}` : `${META_START}${payload}${META_END}`;
}

/** Appends a workflow transition to the audit history inside the envelope. */
export function advanceWorkflow(
  meta: SubmissionMeta,
  stage: WorkflowStage,
  actor: { by: string; role: WorkflowEvent["role"]; note?: string },
  now: Date = new Date()
): SubmissionMeta {
  const event: WorkflowEvent = {
    stage,
    at: now.toISOString(),
    by: actor.by,
    role: actor.role,
    note: actor.note ?? "",
  };
  return {
    ...meta,
    workflow: stage,
    history: [...(meta.history ?? []), event].slice(-25),
  };
}

/** Maps a landlord decision to the workflow stage it produces. */
export function stageForLandlordDecision(
  decision: NonNullable<SubmissionMeta["landlord"]>["decision"]
): WorkflowStage {
  switch (decision) {
    case "approved":
    case "confirmed":
      return "approved";
    case "rejected":
      return "rejected";
    case "queried":
    case "disputed":
      return "queried";
    case "on_hold":
      return "on_hold";
    default:
      return "pending_landlord_approval";
  }
}

/**
 * Checks the decoded image header (magic bytes) so a renamed executable or a
 * text file wearing an `image/` data-URL prefix can never be stored as a
 * "photo". JPEG starts FFD8FF, PNG 89504E47, WebP is RIFF....WEBP.
 */
export function hasValidImageHeader(dataUrl: string): boolean {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/.exec(dataUrl);
  if (!match) return false;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(match[2].slice(0, 64), "base64");
  } catch {
    return false;
  }
  if (bytes.length < 12) return false;
  const mime = match[1];
  if (mime === "jpeg" || mime === "jpg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "png") {
    return (
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    );
  }
  // webp
  return (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  );
}

/**
 * Validates compressed photos before they are persisted.
 * Returns the accepted list or a human error for the portal to show.
 */
export function validatePhotos(
  photos: unknown
): { ok: true; photos: SubmissionPhoto[] } | { ok: false; error: string } {
  if (photos === undefined || photos === null) return { ok: true, photos: [] };
  if (!Array.isArray(photos)) {
    return { ok: false, error: "Photos must be sent as a list." };
  }
  if (photos.length > MAX_PHOTOS) {
    return { ok: false, error: `Attach at most ${MAX_PHOTOS} photos per submission.` };
  }

  const accepted: SubmissionPhoto[] = [];
  let total = 0;
  for (const [index, entry] of photos.entries()) {
    const candidate = entry as Partial<SubmissionPhoto> | null;
    const dataUrl = typeof candidate?.dataUrl === "string" ? candidate.dataUrl : "";
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
      return { ok: false, error: "Each photo must be a compressed JPEG, PNG or WebP image." };
    }
    if (!hasValidImageHeader(dataUrl)) {
      return { ok: false, error: "One of the photos is not a valid JPEG, PNG or WebP image." };
    }
    if (dataUrl.length > MAX_PHOTO_CHARS) {
      return { ok: false, error: "Each photo must be under 512 KB after compression." };
    }
    total += dataUrl.length;
    if (total > MAX_PHOTO_TOTAL_CHARS) {
      return { ok: false, error: "Photos are too large together — send fewer or smaller images." };
    }
    accepted.push({
      id: typeof candidate?.id === "string" && candidate.id ? candidate.id.slice(0, 60) : `photo-${index + 1}`,
      dataUrl,
      name: typeof candidate?.name === "string" ? candidate.name.slice(0, 80) : "",
    });
  }
  return { ok: true, photos: accepted };
}

/** Normalises an unknown category to a supported repair category. */
export function normalizeRepairCategory(value: unknown): RepairCategory {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return REPAIR_CATEGORIES.some((category) => category.id === raw)
    ? (raw as RepairCategory)
    : "other";
}

/** Normalises an unknown scope to unit | compound. */
export function normalizeRepairScope(value: unknown): RepairScope {
  return typeof value === "string" && value.trim().toLowerCase() === "compound"
    ? "compound"
    : "unit";
}

/** Safe numeric read used across the submission routes. */
export function toAmount(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}
