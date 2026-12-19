"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserRound,
} from "lucide-react";

interface PlotOption {
  id: string;
  name: string;
  code: string;
}

interface PortalLinkView {
  id: string;
  role: "caretaker" | "landlord";
  recipientName: string;
  recipientPhone: string;
  plotId: string;
  plotIds: string[];
  plotNames: string[];
  permissions: Record<string, boolean>;
  isActive: boolean;
  accessCount: number;
  lastAccessedAt: string;
  createdAt: string;
  url: string;
}

interface PortalLinksManagerProps {
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

const PERMISSION_LABELS: Record<string, string> = {
  roster: "Tenant roster",
  occupancy: "Occupancy",
  water_bills: "Submit water bills",
  maintenance: "Maintenance tickets",
  financials: "Rent collected / arrears",
  statements: "Monthly statement",
  evictions: "Active notices",
};

function formatWhen(iso: string): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Never";
  return date.toLocaleString("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * "Caretaker & Landlord Links" manager.
 *
 * Generates tokenized, plot-scoped portal links, copies them, opens WhatsApp
 * with a ready message, and revokes them. A caretaker link can never be granted
 * rent visibility — that rule is enforced server-side and reflected here.
 */
export function PortalLinksManager({ onToast }: PortalLinksManagerProps) {
  const [links, setLinks] = useState<PortalLinkView[]>([]);
  const [plots, setPlots] = useState<PlotOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const [role, setRole] = useState<"caretaker" | "landlord">("caretaker");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [plotId, setPlotId] = useState("");
  const [plotIds, setPlotIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/portal-links", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not load portal links.");
      setLinks(json.links ?? []);
      setPlots(json.plots ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load portal links.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the agency's links
    void load();
  }, [load]);

  const activeCount = useMemo(
    () => links.filter((link) => link.isActive).length,
    [links]
  );

  const resetForm = () => {
    setRecipientName("");
    setRecipientPhone("");
    setPlotId("");
    setPlotIds([]);
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!recipientName.trim()) {
      setError("Enter the recipient's name.");
      return;
    }
    if (role === "caretaker" && !plotId) {
      setError("Choose the property this caretaker looks after.");
      return;
    }
    if (role === "landlord" && plotIds.length === 0) {
      setError("Choose at least one property for this landlord.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/admin/portal-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role,
          recipientName: recipientName.trim(),
          recipientPhone: recipientPhone.trim(),
          plotId: role === "caretaker" ? plotId : "",
          plotIds: role === "landlord" ? plotIds : [],
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create the link.");

      setLinks((current) => [json.link as PortalLinkView, ...current]);
      setRevealed((current) => ({ ...current, [json.link.id]: true }));

      try {
        await navigator.clipboard.writeText(json.link.url as string);
        onToast("success", "Link created and copied to your clipboard.");
      } catch {
        onToast("success", "Link created. Use Copy to share it.");
      }

      if (json.whatsappMessage && recipientPhone.trim()) {
        const digits = recipientPhone.replace(/[^\d]/g, "").replace(/^0/, "254");
        window.open(
          `https://wa.me/${digits}?text=${encodeURIComponent(json.whatsappMessage)}`,
          "_blank",
          "noreferrer"
        );
      }

      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the link.");
    } finally {
      setSaving(false);
    }
  };

  const copyLink = async (link: PortalLinkView) => {
    if (!link.url) {
      onToast("error", "This link has no stored token. Revoke it and create a new one.");
      return;
    }
    try {
      await navigator.clipboard.writeText(link.url);
      onToast("success", `Link for ${link.recipientName} copied.`);
    } catch {
      onToast("error", "Copy failed — select the link text manually.");
    }
  };

  const sendWhatsApp = (link: PortalLinkView) => {
    if (!link.url) {
      onToast("error", "This link has no stored token. Create a new one.");
      return;
    }
    const digits = link.recipientPhone
      ? link.recipientPhone.replace(/[^\d]/g, "").replace(/^0/, "254")
      : "";
    const message =
      link.role === "landlord"
        ? `Hello ${link.recipientName}, here is your private landlord portal for ${link.plotNames.join(", ")}. You can view rent collected vs arrears, water arrears, notices, maintenance and your monthly statement: ${link.url}`
        : `Hello ${link.recipientName}, here is your private caretaker portal for ${link.plotNames.join(", ")}. You can view the tenant roster, submit water bills and raise maintenance tickets: ${link.url}`;
    const base = digits ? `https://wa.me/${digits}` : "https://wa.me/";
    window.open(`${base}?text=${encodeURIComponent(message)}`, "_blank", "noreferrer");
  };

  const revoke = async (link: PortalLinkView) => {
    if (
      !window.confirm(
        `Revoke the ${link.role} link for ${link.recipientName}? The URL will stop working immediately.`
      )
    ) {
      return;
    }
    setBusyId(link.id);
    try {
      const res = await fetch(`/api/admin/portal-links/${link.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not revoke the link.");
      setLinks((current) =>
        current.map((item) =>
          item.id === link.id ? { ...item, isActive: false } : item
        )
      );
      onToast("success", "Portal link revoked.");
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Could not revoke the link.");
    } finally {
      setBusyId("");
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
            <Link2 className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Caretaker &amp; Landlord Links
            </h2>
            <p className="mt-0.5 max-w-xl text-[11px] leading-relaxed text-slate-500">
              Share a private, revocable link instead of an access code. Caretakers
              see one plot&apos;s roster and water bills; landlords see rent
              collected vs arrears, water arrears, notices and statements.
            </p>
            <p className="mt-1 text-[11px] font-semibold text-emerald-700">
              {activeCount} active link{activeCount === 1 ? "" : "s"} ·{" "}
              {links.length} total
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-50"
          >
            {loading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowForm((value) => !value)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-[#053c2e]"
          >
            <Link2 className="h-3 w-3" />
            {showForm ? "Close" : "Generate link"}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] font-bold text-slate-700">Role</label>
              <div className="mt-1 flex gap-1.5">
                {(["caretaker", "landlord"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setRole(option)}
                    className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold capitalize transition ${
                      role === option
                        ? "border-[#064E3B] bg-emerald-50 text-[#064E3B]"
                        : "border-slate-200 text-slate-500 hover:bg-slate-50"
                    }`}
                  >
                    {option === "caretaker" ? (
                      <ShieldCheck className="h-3 w-3" />
                    ) : (
                      <Building2 className="h-3 w-3" />
                    )}
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-700">
                Recipient name
              </label>
              <input
                value={recipientName}
                onChange={(event) => setRecipientName(event.target.value)}
                placeholder="e.g. Mary Wanjiku"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-700">
                WhatsApp phone (optional)
              </label>
              <input
                value={recipientPhone}
                onChange={(event) => setRecipientPhone(event.target.value)}
                placeholder="07XX XXX XXX"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {role === "caretaker" ? (
              <div>
                <label className="text-[11px] font-bold text-slate-700">
                  Property (one plot)
                </label>
                <select
                  value={plotId}
                  onChange={(event) => setPlotId(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
                >
                  <option value="">Select a property</option>
                  {plots.map((plot) => (
                    <option key={plot.id} value={plot.id}>
                      {plot.name}
                      {plot.code ? ` (${plot.code})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="text-[11px] font-bold text-slate-700">
                  Properties (one or more)
                </label>
                <div className="mt-1 max-h-32 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-1.5">
                  {plots.length === 0 && (
                    <p className="px-1 py-1 text-[11px] text-slate-400">
                      No plots yet — add a plot first.
                    </p>
                  )}
                  {plots.map((plot) => {
                    const checked = plotIds.includes(plot.id);
                    return (
                      <label
                        key={plot.id}
                        className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) =>
                            setPlotIds((current) =>
                              event.target.checked
                                ? [...current, plot.id]
                                : current.filter((id) => id !== plot.id)
                            )
                          }
                          className="h-3 w-3 accent-[#064E3B]"
                        />
                        {plot.name}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <p className="text-[11px] font-bold text-slate-700">
              What this link can do
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {Object.entries(PERMISSION_LABELS).map(([key, label]) => {
                const allowed =
                  role === "caretaker"
                    ? !["financials", "statements", "evictions"].includes(key)
                    : true;
                return (
                  <span
                    key={key}
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      allowed
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-200 text-slate-500 line-through"
                    }`}
                  >
                    {label}
                  </span>
                );
              })}
            </div>
            {role === "caretaker" && (
              <p className="mt-1.5 text-[10px] text-slate-500">
                Caretaker links never expose rent amounts, collections or
                statements.
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#064E3B] px-3 py-2 text-xs font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            Generate private link
          </button>
        </form>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
          <p className="text-xs font-extrabold text-slate-900">Existing links</p>
          <p className="text-[10px] text-slate-400">
            Every open is counted — revoke anything you do not recognise.
          </p>
        </div>

        {loading && links.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading links…
          </div>
        ) : links.length === 0 ? (
          <div className="px-4 py-6 text-[11px] text-slate-500">
            No links yet. Generate one to give a caretaker or landlord their own
            scoped view.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {links.map((link) => (
              <li key={link.id} className="px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                      {link.role === "landlord" ? (
                        <Building2 className="h-3.5 w-3.5 text-[#064E3B]" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5 text-[#064E3B]" />
                      )}
                      {link.recipientName}
                      <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-600">
                        {link.role}
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                          link.isActive
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-rose-100 text-rose-700"
                        }`}
                      >
                        {link.isActive ? "Active" : "Revoked"}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {link.plotNames.join(", ") || "No property"}
                      {link.recipientPhone ? ` · ${link.recipientPhone}` : ""}
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      Opened {link.accessCount} time
                      {link.accessCount === 1 ? "" : "s"} · last{" "}
                      {formatWhen(link.lastAccessedAt)} · created{" "}
                      {formatWhen(link.createdAt)}
                    </p>
                    {link.isActive && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <code className="max-w-[22rem] truncate rounded bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600">
                          {revealed[link.id] || !link.url
                            ? link.url || "No token stored — regenerate this link"
                            : "••••••••••••••••••••••••"}
                        </code>
                        {link.url && (
                          <button
                            type="button"
                            onClick={() =>
                              setRevealed((current) => ({
                                ...current,
                                [link.id]: !current[link.id],
                              }))
                            }
                            className="rounded p-0.5 text-slate-400 hover:text-slate-700"
                            aria-label={
                              revealed[link.id] ? "Hide link" : "Reveal link"
                            }
                          >
                            {revealed[link.id] ? (
                              <EyeOff className="h-3 w-3" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void copyLink(link)}
                      disabled={!link.isActive}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-40"
                    >
                      <Copy className="h-3 w-3" /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => sendWhatsApp(link)}
                      disabled={!link.isActive}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-40"
                    >
                      <MessageCircle className="h-3 w-3" /> WhatsApp
                    </button>
                    {link.isActive && (
                      <button
                        type="button"
                        onClick={() => void revoke(link)}
                        disabled={busyId === link.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-bold text-rose-700 transition hover:bg-rose-100 disabled:opacity-40"
                      >
                        {busyId === link.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                        Revoke
                      </button>
                    )}
                    {!link.isActive && (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-bold text-slate-400">
                        <CheckCircle2 className="h-3 w-3" /> Closed
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="flex items-center gap-1.5 px-1 text-[10px] text-slate-400">
        <UserRound className="h-3 w-3" />
        Links are personal access keys — send them privately and revoke them when a
        caretaker leaves.
      </p>
    </section>
  );
}

export default PortalLinksManager;
