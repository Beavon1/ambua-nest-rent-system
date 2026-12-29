"use client";

import React, { useState } from "react";
import { CheckCircle2, Loader2, Plus, Trash2, UserRound } from "lucide-react";
import { FounderAvatar } from "./FounderAvatar";

/**
 * Public "About Ambua Nest Realty & Meet the Founder" profile editor (0033).
 *
 * Lives on /settings/account. Saves through the existing `PATCH /api/agency`
 * (CEO-only — `edit_branding`), so the same rule that protects the logo, stamp
 * and Paybill protects the founder profile. The public landing and houses pages
 * render whatever is saved here.
 */
export interface FounderProfileValues {
  founderName: string;
  founderTitle: string;
  founderBio: string;
  founderPhotoUrl: string;
  cityCounty: string;
  socialLinks: Array<{ platform: string; label: string; url: string }>;
}

const PLATFORMS = ["tiktok", "facebook", "instagram", "x", "youtube", "website"] as const;

export function FounderProfileCard({
  initial,
  canEdit,
}: {
  initial: FounderProfileValues;
  canEdit: boolean;
}) {
  const [form, setForm] = useState<FounderProfileValues>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const set = <K extends keyof FounderProfileValues>(key: K, value: FounderProfileValues[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  const setLink = (index: number, patch: Partial<FounderProfileValues["socialLinks"][number]>) => {
    setForm((current) => ({
      ...current,
      socialLinks: current.socialLinks.map((link, i) => (i === index ? { ...link, ...patch } : link)),
    }));
    setSaved(false);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const res = await fetch("/api/agency", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          founderName: form.founderName,
          founderTitle: form.founderTitle,
          founderBio: form.founderBio,
          founderPhotoUrl: form.founderPhotoUrl,
          cityCounty: form.cityCounty,
          socialLinks: form.socialLinks.filter((link) => link.url.trim()),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save the founder profile.");
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the founder profile.");
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canEdit || saving;
  const inputClass =
    "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[12px] text-slate-900 outline-none focus:border-emerald-600 disabled:bg-slate-50";

  return (
    <form
      onSubmit={save}
      className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-black text-slate-900">
            <UserRound className="h-4 w-4 text-emerald-700" />
            About Ambua Nest Realty &amp; Meet the Founder
          </h2>
          <p className="mt-1 text-[11.5px] text-slate-600">
            Shown on the public landing page and the Eldoret houses feed. The agency desk and the
            penalty Till come from the split payment rails, so rent and penalty destinations can
            never be confused.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Live preview: photo when the URL resolves, else the BA initials. */}
          <FounderAvatar
            src={form.founderPhotoUrl}
            name={form.founderName}
            className="h-14 w-14"
            initialsClassName="text-base"
            rounded="rounded-xl"
          />
          {!canEdit ? (
            <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600">
              Owner only
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            Founder name
          </span>
          <input
            className={inputClass}
            value={form.founderName}
            maxLength={160}
            disabled={disabled}
            onChange={(e) => set("founderName", e.target.value)}
            placeholder="Beavon Atambo"
          />
        </label>
        <label className="block">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            Title
          </span>
          <input
            className={inputClass}
            value={form.founderTitle}
            maxLength={160}
            disabled={disabled}
            onChange={(e) => set("founderTitle", e.target.value)}
            placeholder="Founder & CEO (Chief)"
          />
        </label>
        <label className="block">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            City / county
          </span>
          <input
            className={inputClass}
            value={form.cityCounty}
            maxLength={200}
            disabled={disabled}
            onChange={(e) => set("cityCounty", e.target.value)}
            placeholder="Eldoret, Uasin Gishu County, Kenya"
          />
        </label>
        <label className="block">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            Photo URL (optional)
          </span>
          <input
            className={inputClass}
            value={form.founderPhotoUrl}
            maxLength={300}
            disabled={disabled}
            onChange={(e) => set("founderPhotoUrl", e.target.value)}
            placeholder="/images/founder-beavon-atambo.png"
          />
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
            Empty or broken links show the founder&apos;s initials (BA).
            {canEdit ? (
              <button
                type="button"
                onClick={() => set("founderPhotoUrl", "/images/founder-beavon-atambo.png")}
                className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 font-bold text-slate-600 hover:bg-slate-50"
              >
                Use shipped portrait
              </button>
            ) : null}
          </span>
        </label>
        <label className="block sm:col-span-2">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            Profile / bio
          </span>
          <textarea
            className={`${inputClass} min-h-[120px] leading-relaxed`}
            value={form.founderBio}
            maxLength={4000}
            disabled={disabled}
            onChange={(e) => set("founderBio", e.target.value)}
          />
        </label>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-black uppercase tracking-wide text-slate-500">
            Social accounts
          </span>
          {canEdit && form.socialLinks.length < 6 ? (
            <button
              type="button"
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  socialLinks: [...current.socialLinks, { platform: "tiktok", label: "", url: "" }],
                }))
              }
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-bold text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3 w-3" /> Add link
            </button>
          ) : null}
        </div>
        <div className="mt-2 space-y-2">
          {form.socialLinks.length === 0 ? (
            <p className="text-[11px] text-slate-500">No social accounts yet.</p>
          ) : null}
          {form.socialLinks.map((link, index) => (
            <div key={index} className="grid gap-2 sm:grid-cols-[110px_minmax(0,1fr)_minmax(0,1.4fr)_auto]">
              <select
                className={inputClass}
                value={link.platform}
                disabled={disabled}
                onChange={(e) => setLink(index, { platform: e.target.value })}
                aria-label="Platform"
              >
                {PLATFORMS.map((platform) => (
                  <option key={platform} value={platform}>
                    {platform}
                  </option>
                ))}
              </select>
              <input
                className={inputClass}
                value={link.label}
                maxLength={60}
                disabled={disabled}
                onChange={(e) => setLink(index, { label: e.target.value })}
                placeholder="Explore Eldoret"
                aria-label="Label"
              />
              <input
                className={inputClass}
                value={link.url}
                maxLength={300}
                disabled={disabled}
                onChange={(e) => setLink(index, { url: e.target.value })}
                placeholder="https://www.tiktok.com/@exploreeldoret"
                aria-label="URL"
              />
              {canEdit ? (
                <button
                  type="button"
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      socialLinks: current.socialLinks.filter((_, i) => i !== index),
                    }))
                  }
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-2 text-slate-500 hover:text-rose-600"
                  aria-label="Remove link"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      </div>

      {error ? <p className="mt-3 text-[11.5px] font-semibold text-rose-700">{error}</p> : null}
      {saved ? (
        <p className="mt-3 inline-flex items-center gap-1 text-[11.5px] font-semibold text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" /> Founder profile saved — the public pages are
          updated.
        </p>
      ) : null}

      {canEdit ? (
        <button
          type="submit"
          disabled={saving}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-[12px] font-black text-white disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Save founder profile
        </button>
      ) : null}
    </form>
  );
}
