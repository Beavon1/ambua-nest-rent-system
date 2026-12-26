"use client";

/**
 * Eldoret move-in add-ons directory (growth spec §4).
 *
 * `MoveInServicesDirectory` — tenant-facing verified directory (public API,
 * active + verified only). Tenants contact providers directly via call /
 * WhatsApp; v1 has no commission or referral tracking.
 *
 * `MoveInServicesAdmin` — platform-admin CRUD for `/marketplace/admin`,
 * backed by the requireMarketplaceAdmin-gated, audit-logged admin routes.
 */
import React, { useCallback, useEffect, useState } from "react";
import { MessageCircle, Phone, ShieldCheck } from "lucide-react";
import { api, card, errorText, field, Field, Pill, primaryButton, quietButton } from "@/components/ui-kit";
import {
  MOVE_IN_CATEGORIES,
  MOVE_IN_CATEGORY_LABELS,
  type MoveInCategory,
} from "@/lib/marketplace/move-in-services";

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
// Public directory
// ---------------------------------------------------------------------------

export function MoveInServicesDirectory({ estate = "" }: { estate?: string }) {
  const [category, setCategory] = useState<MoveInCategory | "">("");
  const [services, setServices] = useState<MoveInServiceItem[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState("");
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
        setServices(data.services ?? []);
        setError("");
        setLoadedKey(key);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorText(err));
        setLoadedKey(key);
      });
    return () => {
      active = false;
    };
  }, [category, estate, filterKey]);

  return (
    <section className={`${card} space-y-4 p-5`} aria-label="Move-In and Setup services">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Move-In &amp; Setup</h2>
          <p className="text-xs text-slate-500">
            Vetted Eldoret providers to help you settle in — contact them directly. No commissions, no referral fees.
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
            const phoneDigits = (service.phone || "").replace(/[^\d]/g, "");
            return (
              <div key={service.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{service.name}</p>
                    <p className="text-xs text-slate-500">
                      {MOVE_IN_CATEGORY_LABELS[service.category as MoveInCategory] ?? service.category}
                      {service.areaCoverage ? ` · ${service.areaCoverage}` : ""}
                    </p>
                  </div>
                  <Pill tone="good">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck className="h-3 w-3" /> Verified
                    </span>
                  </Pill>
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
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">Contact details coming soon — ask your Ambua Nest agent.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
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

  return (
    <section className={`${card} mt-6 space-y-4 p-5`} aria-label="Move-in services admin">
      <div>
        <h2 className="text-base font-semibold text-slate-900">Move-In &amp; Setup directory — admin</h2>
        <p className="text-xs text-slate-500">
          Eldoret movers, cleaners, gas/water, pest control and WiFi/CCTV. Only active + verified providers appear in the public directory.
        </p>
      </div>

      {error ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div> : null}
      {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div> : null}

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
