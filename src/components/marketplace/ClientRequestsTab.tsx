"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Lock, MessageCircle, Phone, Send, ShieldCheck, Unlock } from "lucide-react";
import {
  api,
  apiErrorDetail,
  card,
  errorText,
  field,
  Pill,
  primaryButton,
  quietButton,
} from "@/components/ui-kit";
import {
  ALL_AREAS_LABEL,
  HOUSE_REQUEST_AREA_OPTIONS,
  formatKesShort,
  isAllAreasActive,
  selectedAreaLabels,
  toggleAreaSelection,
  UNIT_TYPE_LABELS,
  type UnitType,
} from "@/lib/marketplace/constants";
import { FEED_FILTER_CATEGORIES, UNIT_CATEGORY_LABELS } from "@/lib/marketplace/unit-categories";

export interface ClientRequestItem {
  id: string;
  requestCode: string;
  clientName: string;
  unitType: string;
  unitCategory?: string;
  estate?: string;
  budgetKes?: number;
  expiresAt?: string | null;
  statusUpper?: string;
  clientCheck?: { level: "clear" | "warning" | "blocked"; blocking: boolean; message: string };
  area: string;
  /** `["all"]` for All Eldoret Areas, else canonical labels. */
  selectedAreas?: string[];
  selectedAreaLabels?: string[];
  preferredAreas: string[];
  budgetMaxKes: number;
  notes: string;
  source: string;
  status: string;
  createdAt: string;
  maskedPhone: string;
  requesterPhone?: string;
  isUnlocked: boolean;
  hasActiveClaim: boolean;
  myClaimExpiresAt: string | null;
  activeClaimsCount: number;
  maxActiveClaims: number;
}

interface ListResponse {
  requests: ClientRequestItem[];
}

const BOARD_ENDPOINT = "/api/house-requests";

/** Strip phone-like digit runs from a server reason before logging it. */
function redactLogReason(reason: string): string {
  return reason.replace(/\+?\d[\d\s()-]{7,}\d/g, "[redacted]").slice(0, 160);
}

/**
 * Metadata-only diagnostic for a non-200 board response. Never logs request
 * bodies, query parameters, phone numbers or any other client PII.
 */
function logBoardFailure(error: unknown, action: string): void {
  const { status, code, message } = apiErrorDetail(error);
  console.warn("[ClientRequestsBoard] non-200", {
    action,
    endpoint: BOARD_ENDPOINT,
    status,
    code,
    reason: redactLogReason(message),
  });
}

// Module-level fetch helper: pure (no setState), so the effect can call it
// directly and only setState inside the async callbacks — never synchronously
// in the effect body (react-hooks/set-state-in-effect).
async function fetchOpenRequests(
  areaFilters: readonly string[],
  unitTypeFilter: string
): Promise<ClientRequestItem[]> {
  const params = new URLSearchParams({ status: "open" });
  // An empty filter (or the `all` sentinel) means "every area" — send no
  // area params so the API returns the whole open board.
  areaFilters.filter((area) => area && !isAllAreasActive([area])).forEach((area) => params.append("area", area));
  if (unitTypeFilter) params.set("unitType", unitTypeFilter);
  const res = await api<ListResponse>(`${BOARD_ENDPOINT}?${params.toString()}`);
  // A 200 with 0 open requests is a valid empty board, never an error.
  return Array.isArray(res.requests) ? res.requests : [];
}

export function ClientRequestsTab() {
  const [requests, setRequests] = useState<ClientRequestItem[]>([]);
  const [areaFilters, setAreaFilters] = useState<string[]>([]);
  const [unitTypeFilter, setUnitTypeFilter] = useState("");
  // Loading is derived, not stored: it is true whenever the requests on screen
  // were fetched for a different filter set than the current one. This shows
  // the spinner on first mount and on filter changes without calling setState
  // synchronously inside an effect.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // Bumping the nonce forces a refetch with unchanged filters (Retry button
  // on the API-error banner) without deriving loading from a stored flag.
  const [retryNonce, setRetryNonce] = useState(0);
  const filterKey = JSON.stringify([areaFilters, unitTypeFilter, retryNonce]);
  const loading = loadedKey !== filterKey;
  // `error` is strictly for board load failures (drives the red Retry banner).
  const [error, setError] = useState("");
  // Action failures (unlock/claim/pitch) get their own inline message so they
  // never masquerade as "Could not load client requests.".
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [respondingId, setRespondingId] = useState("");
  const [pitchNote, setPitchNote] = useState("");
  const [pitchListingCode, setPitchListingCode] = useState("");

  // Reloads the board from event handlers (unlock / claim). setState runs only
  // after the await settles, which is allowed outside effects.
  const reload = useCallback(async () => {
    const key = filterKey;
    try {
      const reqs = await fetchOpenRequests(areaFilters, unitTypeFilter);
      setRequests(reqs);
      setError("");
    } catch (err) {
      logBoardFailure(err, "reload");
      setError(errorText(err));
    } finally {
      setLoadedKey(key);
    }
  }, [areaFilters, unitTypeFilter, filterKey]);

  // Initial load + reload on filter change. Calls the pure fetch helper
  // directly; setState happens only inside the async callbacks, guarded by
  // `active` so a slow response for a previous filter cannot overwrite a
  // newer one.
  useEffect(() => {
    let active = true;
    const key = filterKey;
    fetchOpenRequests(areaFilters, unitTypeFilter)
      .then((reqs) => {
        if (!active) return;
        setRequests(reqs);
        setError("");
        setLoadedKey(key);
      })
      .catch((err) => {
        if (!active) return;
        logBoardFailure(err, "load");
        setError(errorText(err));
        setLoadedKey(key);
      });
    return () => {
      active = false;
    };
  }, [areaFilters, unitTypeFilter, filterKey]);

  const handleUnlockWithLiveUnit = async (req: ClientRequestItem) => {
    const code = prompt(
      `Enter your LIVE ANR-ELD- listing code matching ${req.area} (${UNIT_TYPE_LABELS[req.unitType as UnitType] ?? req.unitType}):`
    );
    if (!code?.trim()) return;
    setBusyId(req.id);
    setNotice("");
    setActionError("");
    try {
      const res = await api<{ unlocked: boolean; requesterPhone?: string }>(
        `/api/house-requests/${req.id}/unlock`,
        {
          method: "POST",
          body: JSON.stringify({ listingCode: code.trim().toUpperCase() }),
        }
      );
      if (res.unlocked) {
        setNotice(`Unlocked ${req.requestCode || "request"} with live unit ${code.trim().toUpperCase()}.`);
        await reload();
      }
    } catch (err) {
      logBoardFailure(err, "unlock");
      setActionError(errorText(err));
    } finally {
      setBusyId("");
    }
  };

  const handleClaim24h = async (req: ClientRequestItem) => {
    setBusyId(req.id);
    setNotice("");
    setActionError("");
    try {
      const res = await api<{ unlocked: boolean; expiresAt?: string }>(
        `/api/house-requests/${req.id}/unlock`,
        {
          method: "POST",
          body: JSON.stringify({}),
        }
      );
      if (res.unlocked) {
        setNotice(`Claimed ${req.requestCode || "request"} for 24h scouting.`);
        await reload();
      }
    } catch (err) {
      logBoardFailure(err, "claim");
      setActionError(errorText(err));
    } finally {
      setBusyId("");
    }
  };

  const handleSendPitch = async (requestId: string) => {
    if (!pitchNote.trim()) {
      setActionError("Please enter a short pitch note.");
      return;
    }
    setBusyId(requestId);
    setActionError("");
    try {
      const res = await api<{ clientCheck?: { level: string; message: string } }>(
        `/api/house-requests/${requestId}/pitches`,
        {
          method: "POST",
          headers: { "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({
            message: pitchNote.trim(),
            pitchNote: pitchNote.trim(),
            listingCode: pitchListingCode.trim().toUpperCase() || undefined,
          }),
        }
      );
      setNotice(
        res.clientCheck?.level === "warning"
          ? `Pitch sent. Note: ${res.clientCheck.message}`
          : "Pitch sent successfully."
      );
      setRespondingId("");
      setPitchNote("");
      setPitchListingCode("");
    } catch (err) {
      logBoardFailure(err, "pitch");
      setActionError(errorText(err));
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="space-y-4">
      <div className={`${card} p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Open Requests — Client Requests Board</h2>
            <p className="text-xs text-slate-500">
              Match live Eldoret units to unlock immediately, or claim a 24-hour scouting slot (max 2 scouts per request).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800"
              aria-label="Live open requests"
            >
              {loading ? "Loading…" : `${requests.length} live`}
            </span>
            <select
              value={unitTypeFilter}
              onChange={(e) => setUnitTypeFilter(e.target.value)}
              className={`${field} w-44`}
              aria-label="Filter by unit type"
            >
              <option value="">All Unit Types</option>
              {FEED_FILTER_CATEGORIES.map((type) => (
                <option key={type} value={type}>
                  {UNIT_CATEGORY_LABELS[type]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="mt-3">
          <legend className="mb-1 text-xs font-bold text-slate-600">Filter by Eldoret area (choose one or more)</legend>
          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label="Filter by Eldoret area">
            <button
              type="button"
              aria-label={ALL_AREAS_LABEL}
              aria-pressed={!areaFilters.length || isAllAreasActive(areaFilters)}
              onClick={() => setAreaFilters([])}
              className={`rounded-full border px-2.5 py-1 text-xs font-bold ${!areaFilters.length || isAllAreasActive(areaFilters) ? "border-forest bg-forest text-white" : "border-slate-300 bg-white text-slate-700"}`}
            >
              All Areas
            </button>
            {HOUSE_REQUEST_AREA_OPTIONS.map((area) => (
              <button
                type="button"
                key={area}
                aria-pressed={!isAllAreasActive(areaFilters) && areaFilters.includes(area)}
                onClick={() => setAreaFilters((current) => toggleAreaSelection(current, area))}
                className={`rounded-full border px-2.5 py-1 text-xs font-bold ${!isAllAreasActive(areaFilters) && areaFilters.includes(area) ? "border-forest bg-forest text-white" : "border-slate-300 bg-white text-slate-700"}`}
              >
                {area}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <span>
            <strong>Could not load client requests.</strong> {error}
          </span>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className={`${quietButton} shrink-0 px-3 py-1.5 text-xs`}
          >
            Retry
          </button>
        </div>
      ) : null}

      {actionError ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          {actionError}
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      ) : null}

      {loading ? (
        <div className={`${card} p-8 text-center text-sm text-slate-500`}>
          Loading open tenant requests…
        </div>
      ) : requests.length === 0 && error ? (
        // An API failure is NOT an empty board: the banner above carries the
        // Retry action; never render the "no requests" copy for an error.
        <div className={`${card} p-8 text-center text-sm text-slate-500`}>
          Nothing is loaded yet — tap <strong>Retry</strong> above. If the problem
          persists, sign out and sign back in as a verified scout.
        </div>
      ) : requests.length === 0 ? (
        <div className={`${card} p-8 text-center text-sm text-slate-500`}>
          No open house requests match your filters right now.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {requests.map((req) => {
            const label =
              (req.unitCategory ? UNIT_CATEGORY_LABELS[req.unitCategory as keyof typeof UNIT_CATEGORY_LABELS] : undefined) ??
              UNIT_TYPE_LABELS[req.unitType as UnitType] ??
              req.unitType;
            const phone = req.requesterPhone ?? "";
            const isFull =
              req.activeClaimsCount >= req.maxActiveClaims && !req.hasActiveClaim;
            const waUrl = phone
              ? `https://wa.me/${phone.replace(/^\+/, "")}?text=${encodeURIComponent(
                  `Hello ${req.clientName || "there"}, I saw your ${label} request (${req.requestCode}) in ${req.area || "Eldoret"} on Ambua Nest Realty.`
                )}`
              : "";

            return (
              <div key={req.id} className={`${card} flex flex-col justify-between gap-4 p-4`}>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-500">
                        {req.requestCode || "REQ"}
                      </span>
                      <Pill tone={req.isUnlocked ? "good" : "warn"}>
                        {req.isUnlocked ? (
                          <span className="inline-flex items-center gap-1">
                            <Unlock className="h-3 w-3" /> Unlocked
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Lock className="h-3 w-3" /> Locked
                          </span>
                        )}
                      </Pill>
                    </div>
                    <span className="text-xs font-medium text-slate-600">
                      {req.activeClaimsCount}/{req.maxActiveClaims} active claims
                    </span>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {label} in {req.area || "Eldoret"}
                    </h3>
                    <p className="text-xs font-medium text-emerald-700">
                      Budget up to {formatKesShort(req.budgetMaxKes)}/mo
                    </p>
                    {(() => {
                      // One badge for `["all"]`, otherwise one compact pill per
                      // area so multi-corridor demand reads at a glance.
                      const selection = req.selectedAreas ?? req.preferredAreas ?? [];
                      const labels = req.selectedAreaLabels?.length
                        ? req.selectedAreaLabels
                        : selectedAreaLabels(selection.length ? selection : [req.area || req.estate || ""]);
                      const isAll = labels.length === 1 && labels[0] === ALL_AREAS_LABEL;
                      return (
                        <div className="mt-1 flex flex-wrap gap-1" aria-label="Selected areas">
                          {labels.map((label) => (
                            <span
                              key={label}
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${isAll ? "border-slate-800 bg-slate-900 text-white" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}
                            >
                              {label}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </div>

                  {req.notes ? (
                    <p className="text-xs text-slate-600">{req.notes}</p>
                  ) : null}

                  {req.clientCheck?.blocking ? (
                    <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                      Active client blacklist — pitching this request is blocked. {req.clientCheck.message}
                    </p>
                  ) : req.clientCheck?.level === "warning" ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                      Client-flag warning: {req.clientCheck.message}
                    </p>
                  ) : null}

                  <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
                    <span className="text-slate-600">
                      {req.clientName || "Tenant"}
                    </span>
                    <span className="font-mono font-medium text-slate-800">
                      {req.isUnlocked && phone ? `+${phone}` : req.maskedPhone}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  {req.isUnlocked && phone ? (
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={`tel:+${phone}`}
                        className={`${primaryButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <Phone className="h-3.5 w-3.5" /> Call
                      </a>
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noreferrer"
                        className={`${quietButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          setRespondingId(respondingId === req.id ? "" : req.id)
                        }
                        className={`${quietButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <Send className="h-3.5 w-3.5" /> Pitch Unit
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === req.id}
                        onClick={() => void handleUnlockWithLiveUnit(req)}
                        className={`${primaryButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" /> Unlock with Live Unit
                      </button>
                      <button
                        type="button"
                        disabled={busyId === req.id || isFull}
                        onClick={() => void handleClaim24h(req)}
                        className={`${quietButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        {isFull ? "2/2 Claims Full" : "Claim 24h Scouting"}
                      </button>
                      <button
                        type="button"
                        disabled={req.clientCheck?.blocking === true}
                        onClick={() =>
                          setRespondingId(respondingId === req.id ? "" : req.id)
                        }
                        className={`${quietButton} inline-flex items-center gap-1.5 text-xs`}
                      >
                        <Send className="h-3.5 w-3.5" /> Pitch Unit
                      </button>
                    </div>
                  )}

                  {respondingId === req.id ? (
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <input
                        type="text"
                        value={pitchListingCode}
                        onChange={(e) => setPitchListingCode(e.target.value)}
                        placeholder="Optional listing code (e.g. ANR-ELD-012)"
                        className={`${field} text-xs`}
                      />
                      <textarea
                        value={pitchNote}
                        onChange={(e) => setPitchNote(e.target.value)}
                        placeholder="Short pitch note to the tenant…"
                        rows={2}
                        className={`${field} text-xs`}
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setRespondingId("")}
                          className={`${quietButton} text-xs`}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busyId === req.id}
                          onClick={() => void handleSendPitch(req.id)}
                          className={`${primaryButton} text-xs`}
                        >
                          Send Pitch
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
