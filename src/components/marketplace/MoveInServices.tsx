"use client";

/**
 * Eldoret move-in add-ons directory (growth spec §4).
 *
 * `MoveInServicesDirectory` — tenant-facing verified directory (public API,
 * active + verified only). Tenants contact providers directly via call /
 * WhatsApp; v1 has no commission or referral tracking.
 *
 * The directory is **data-driven**: partners come from the API (backed by
 * the `move_in_services` table and seed data) with a localStorage fallback
 * for offline/portal-down scenarios. A JSON import helper in the admin view
 * lets operators bulk-load partners.
 *
 * `MoveInServicesAdmin` — platform-admin CRUD for `/marketplace/admin`,
 * backed by the requireMarketplaceAdmin-gated, audit-logged admin routes.
 */
import React, { useCallback, useEffect, useState } from "react";
import { MessageCircle, Phone, ShieldCheck, Upload } from "lucide-react";
import { api, card, errorText, field, Field, Pill, primaryButton, quietButton } from "@/components/ui-kit";
import {
  MOVE_IN_CATEGORIES,
  MOVE_IN_CATEGORY_LABELS,
  type MoveInCategory,
} from "@/lib/marketplace/move-in-services";
import { RatingBadge, RatingModal } from "./RatingModal";
import { fetchRatingSummary, type RatingSummary } from "@/lib/marketplace/ratings";

export interface MoveInServiceItem {
  id: string;
  name: string;
  category: string;
  phone: string;
  areaCoverage: string;
  pricingNote: string;
  verified: boolean;
  active: boolean;
}

// ---------------------------------------------------------------------------
// Seed data (used when the API is unreachable or returns empty)
// ---------------------------------------------------------------------------

/**
 * Verified partner seeds. These mirror the server-side seed records and
 * provide the directory with at least one verified entry even before the
 * admin portal populates the database. The cleaning partner is the first
 * real invitee (placeholder phone ready for the cleaner to claim).
 */
const SEED_PARTNERS: MoveInServiceItem[] = [
  {
    id: "movein-eld-cleaning-verified",
    name: "Eldoret Deep Clean Services",
    category: "CLEANING",
    phone: "0700000000",
    areaCoverage: "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD, Racecourse",
    pricingNote: "Deep-clean package from KES 3,500 (bedsitter) · KES 5,000 (2-bedroom) · KES 8,000 (3-bedroom+)",
    verified: true,
    active: true,
  },
];

// ---------------------------------------------------------------------------
// LocalStorage fallback
// ---------------------------------------------------------------------------

const LS_KEY = "ambua-nest-movein-partners";

function readLocalPartners(): MoveInServiceItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalPartners(partners: MoveInServiceItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(partners));
  } catch {
    /* quota exceeded or private mode — silently degrade */
  }
}

// ---------------------------------------------------------------------------
// Public directory
// ---------------------------------------------------------------------------

export function MoveInServicesDirectory({ estate = "" }: { estate?: string }) {
  const [category, setCategory] = useState<MoveInCategory | "">("");
  const [services, setServices] = useState<MoveInServiceItem[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [ratingFor, setRatingFor] = useState<MoveInServiceItem | null>(null);
  const [ratingSummaries, setRatingSummaries] = useState<Record<string, RatingSummary>>({});
  const filterKey = `${category}|${estate}`;
  const loading = loadedKey !== filterKey;

  useEffect(() => {
    let active = true;
    const key = `${category}|${estate}`;
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (estate) params.set("estate", estate);
    const qs = params.toString();
    fetch(`/api/move-in-services${qs ? `?${qs}` : ""}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        return (await res.json()) as { services?: MoveInServiceItem[] };
      })
      .then((data) => {
        if (!active) return;
        const apiServices = data.services ?? [];
        // If the API returns nothing, fall back to seeds + localStorage.
        if (apiServices.length === 0) {
          const local = readLocalPartners();
          const fallback = local.length > 0 ? local : SEED_PARTNERS;
          setServices(fallback.filter(s => s.active && s.verified));
        } else {
          setServices(apiServices);
        }
        setError("");
        setLoadedKey(key);
      })
      .catch((err) => {
        if (!active) return;
        // Portal unreachable — use seed + localStorage data.
        const local = readLocalPartners();
        const fallback = local.length > 0 ? local : SEED_PARTNERS;
        setServices(fallback.filter(s => s.active && s.verified));
        setError(""); // Don't show error for offline fallback.
        setLoadedKey(key);
        void err;
      });
    return () => {
      active = false;
    };
  }, [category, estate, filterKey]);

  // Fetch rating summaries for visible services.
  const partnerIdsKey = services.map(s => s.id).join(",");
  useEffect(() => {
    if (!partnerIdsKey) return;
    const visibleIds = partnerIdsKey.split(",").filter(Boolean);
    let cancelled = false;
    Promise.all(
      visibleIds.map(id =>
        fetchRatingSummary(id, "partner").then(summary => [id, summary] as const)
      )
    ).then(entries => {
      if (cancelled) return;
      const map: Record<string, RatingSummary> = {};
      for (const [id, summary] of entries) map[id] = summary;
      setRatingSummaries(prev => ({ ...prev, ...map }));
    });
    return () => { cancelled = true; };
  }, [partnerIdsKey]);

  return (
    <section className={`${card} space-y-4 p-5`} aria-label="Move-In and Setup services">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Move-In &amp; Setup</h2>
          <p className="text-xs text-slate-500">
            Vetted Eldoret providers to help you settle in — contact them directly.{" "}
            <span className="font-semibold text-slate-700">No commissions, no referral fees.</span>
          </p>
          <p className="mt-1 text-[10px] text-slate-400">
            Partner contacts are separate from the Ambua Nest desk line (0722 712 935) and M-Pesa Till 9597373 (Beavon Atambo).
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategory("")}
            className={`rounded-full px-3 py-1.5 text-xs font-bold ${category === "" ? "bg-[#0f3d2e] text-white" : "border border-slate-300 bg-white text-slate-700"}`}
          >
            All
          </button>
          {MOVE_IN_CATEGORIES.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setCategory(value)}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${category === value ? "bg-[#0f3d2e] text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              {MOVE_IN_CATEGORY_LABELS[value]}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
      ) : null}

      {loading ? (
        <p className="py-6 text-center text-sm text-slate-500">Loading verified providers…</p>
      ) : services.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">
          No verified providers in this category yet — Ambua Nest Realty adds vetted Eldoret partners here first.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {services.map((service) => {
            const rawDigits = (service.phone || "").replace(/[^\d]/g, "");
            // Local 07… numbers become canonical 254… so tel:/wa.me links work.
            const phoneDigits = rawDigits.startsWith("0") ? `254${rawDigits.slice(1)}` : rawDigits;
            const summary = ratingSummaries[service.id] ?? { ratingAvg: 0, ratingCount: 0, reviews: [] };
            return (
              <div key={service.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-semibold text-slate-900">{service.name}</p>
                      {service.verified ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200">
                          <ShieldCheck className="h-2.5 w-2.5" /> Verified
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-slate-500">
                      {MOVE_IN_CATEGORY_LABELS[service.category as MoveInCategory] ?? service.category}
                      {service.areaCoverage ? ` · ${service.areaCoverage}` : ""}
                    </p>
                    <div className="mt-1">
                      <RatingBadge
                        summary={summary}
                        onClick={() => setRatingFor(service)}
                        tone="light"
                      />
                    </div>
                  </div>
                </div>
                {service.pricingNote ? <p className="mt-2 text-xs text-slate-600">{service.pricingNote}</p> : null}
                {phoneDigits ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a href={`tel:+${phoneDigits}`} className={`${primaryButton} inline-flex items-center gap-1.5 px-3 py-1.5 text-xs`}>
                      <Phone className="h-3.5 w-3.5" /> Call
                    </a>
                    <a
                      href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(`Hello ${service.name}, I found you on the Ambua Nest Realty Move-In & Setup directory.`)}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`${quietButton} inline-flex items-center gap-1.5 px-3 py-1.5 text-xs`}
                    >
                      <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                    </a>
                    <button
                      type="button"
                      onClick={() => setRatingFor(service)}
                      className={`${quietButton} inline-flex items-center gap-1.5 px-3 py-1.5 text-xs`}
                    >
                      ★ Rate
                    </button>
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">Contact details coming soon — ask your Ambua Nest agent.</p>
                )}
                <p className="mt-2 text-[10px] italic text-slate-400">
                  Direct contact · no commission · no referral fee
                </p>
              </div>
            );
          })}
        </div>
      )}

      {ratingFor ? (
        <RatingModal
          itemId={ratingFor.id}
          itemType="partner"
          title={ratingFor.name}
          onClose={() => setRatingFor(null)}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Admin CRUD (/marketplace/admin)
// ---------------------------------------------------------------------------

const emptyForm = {
  name: "",
  category: "MOVERS" as MoveInCategory,
  phone: "",
  areaCoverage: "",
  pricingNote: "",
  verified: false,
  active: true,
};

export function MoveInServicesAdmin() {
  const [services, setServices] = useState<MoveInServiceItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [jsonImportOpen, setJsonImportOpen] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState("");

  const reload = useCallback(async () => {
    try {
      const res = await api<{ services: MoveInServiceItem[] }>("/api/marketplace/admin/move-in-services");
      setServices(res.services ?? []);
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api<{ services: MoveInServiceItem[] }>("/api/marketplace/admin/move-in-services")
      .then((res) => {
        if (!active) return;
        setServices(res.services ?? []);
        setLoaded(true);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorText(err));
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/marketplace/admin/move-in-services", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setNotice(`Added ${form.name} to the directory.`);
      setForm(emptyForm);
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>, label: string) => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/marketplace/admin/move-in-services/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setNotice(label);
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (service: MoveInServiceItem) => {
    if (!confirm(`Remove ${service.name} from the move-in directory?`)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/marketplace/admin/move-in-services/${service.id}`, { method: "DELETE" });
      setNotice(`Removed ${service.name}.`);
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * JSON import helper. Accepts an array of partner objects matching the
   * MoveInServiceItem shape. Validates each entry and bulk-creates via the
   * admin API. Also writes to localStorage as a fallback.
   */
  const importJson = async () => {
    setJsonError("");
    setNotice("");
    try {
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setJsonError("JSON must be a non-empty array of partner objects.");
        return;
      }
      let imported = 0;
      for (const item of parsed) {
        if (!item.name || !item.category) {
          setJsonError(`Skipping entry: name and category are required.`);
          continue;
        }
        try {
          await api("/api/marketplace/admin/move-in-services", {
            method: "POST",
            body: JSON.stringify({
              name: item.name,
              category: item.category,
              phone: item.phone || "",
              areaCoverage: item.areaCoverage || "",
              pricingNote: item.pricingNote || "",
              verified: item.verified === true,
              active: item.active !== false,
            }),
          });
          imported++;
        } catch {
          // Individual import failure — continue with the rest.
        }
      }
      // Also mirror to localStorage for offline resilience.
      const local = readLocalPartners();
      for (const item of parsed) {
        if (item.name && item.category) {
          local.push({
            id: item.id || `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: item.name,
            category: item.category,
            phone: item.phone || "",
            areaCoverage: item.areaCoverage || "",
            pricingNote: item.pricingNote || "",
            verified: item.verified === true,
            active: item.active !== false,
          });
        }
      }
      writeLocalPartners(local);
      setNotice(`Imported ${imported} partner${imported === 1 ? "" : "s"}.`);
      setJsonText("");
      setJsonImportOpen(false);
      await reload();
    } catch (err) {
      setJsonError("Invalid JSON: " + (err instanceof Error ? err.message : "parse error"));
    }
  };

  return (
    <section className={`${card} mt-6 space-y-4 p-5`} aria-label="Move-in services admin">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Move-In &amp; Setup directory — admin</h2>
          <p className="text-xs text-slate-500">
            Eldoret movers, cleaners, gas/water, pest control and WiFi/CCTV. Only active + verified providers appear in the public directory.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setJsonImportOpen(!jsonImportOpen)}
          className={`${quietButton} inline-flex items-center gap-1.5 px-3 py-1.5 text-xs`}
        >
          <Upload className="h-3.5 w-3.5" /> JSON Import
        </button>
      </div>

      {error ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div> : null}

      {/* JSON import panel */}
      {jsonImportOpen ? (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-bold text-slate-700">Import partners from JSON</p>
          <p className="text-[11px] text-slate-500">
            Paste a JSON array of partner objects. Each must have <code className="rounded bg-slate-200 px-1">name</code> and <code className="rounded bg-slate-200 px-1">category</code>.
          </p>
          <textarea
            className={field}
            rows={6}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            placeholder={`[{"name":"Eldoret Movers","category":"MOVERS","phone":"0712345678","areaCoverage":"Langas, Pioneer","pricingNote":"From KES 3,000","verified":true,"active":true}]`}
          />
          {jsonError ? <p className="text-xs font-semibold text-rose-600">{jsonError}</p> : null}
          <div className="flex gap-2">
            <button type="button" onClick={importJson} className={`${primaryButton} px-4 py-2 text-xs`}>
              Import
            </button>
            <button type="button" onClick={() => { setJsonImportOpen(false); setJsonText(""); setJsonError(""); }} className={`${quietButton} px-4 py-2 text-xs`}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={(e) => void create(e)} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
        <Field label="Provider name">
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} placeholder="e.g. Eldoret Family Movers" />
        </Field>
        <Field label="Category">
          <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as MoveInCategory })} className={field}>
            {MOVE_IN_CATEGORIES.map((value) => (
              <option key={value} value={value}>{MOVE_IN_CATEGORY_LABELS[value]}</option>
            ))}
          </select>
        </Field>
        <Field label="Phone (07XX…)">
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={field} placeholder="e.g. 0712 345 678" />
        </Field>
        <Field label="Area coverage">
          <input value={form.areaCoverage} onChange={(e) => setForm({ ...form, areaCoverage: e.target.value })} className={field} placeholder="e.g. Langas, Pioneer, Kapsoya" />
        </Field>
        <Field label="Pricing note">
          <input value={form.pricingNote} onChange={(e) => setForm({ ...form, pricingNote: e.target.value })} className={field} placeholder="e.g. From KES 3,000 per trip within Eldoret" />
        </Field>
        <div className="flex items-end gap-4 pb-1">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <input type="checkbox" checked={form.verified} onChange={(e) => setForm({ ...form, verified: e.target.checked })} /> Verified
          </label>
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active
          </label>
        </div>
        <button type="submit" disabled={busy} className={`${primaryButton} sm:col-span-2`}>
          {busy ? "Saving…" : "Add provider"}
        </button>
      </form>

      {!loaded ? (
        <p className="py-4 text-center text-sm text-slate-500">Loading directory…</p>
      ) : services.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500">No providers yet.</p>
      ) : (
        <div className="space-y-2">
          {services.map((service) => (
            <div key={service.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {service.name}{" "}
                  <span className="font-normal text-slate-500">
                    · {MOVE_IN_CATEGORY_LABELS[service.category as MoveInCategory] ?? service.category}
                  </span>
                </p>
                <p className="text-xs text-slate-500">
                  {service.phone ? `+${service.phone.replace(/[^\d]/g, "")}` : "No phone yet"}
                  {service.areaCoverage ? ` · ${service.areaCoverage}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone={service.verified ? "good" : "warn"}>{service.verified ? "Verified" : "Unverified"}</Pill>
                <Pill tone={service.active ? "good" : "neutral"}>{service.active ? "Active" : "Hidden"}</Pill>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void patch(service.id, { verified: !service.verified }, `${service.name} ${service.verified ? "unverified" : "verified"}.`)}
                  className={`${quietButton} px-2.5 py-1 text-xs`}
                >
                  {service.verified ? "Unverify" : "Verify"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void patch(service.id, { active: !service.active }, `${service.name} ${service.active ? "hidden" : "shown"}.`)}
                  className={`${quietButton} px-2.5 py-1 text-xs`}
                >
                  {service.active ? "Hide" : "Show"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove(service)}
                  className={`${quietButton} px-2.5 py-1 text-xs text-rose-700`}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
