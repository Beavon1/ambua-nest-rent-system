"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Building2,
  CalendarClock,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { PLATFORM_COMPLIANCE, formatYearEnd } from "./ComplianceFooter";

interface AgencyRow {
  id: string;
  slug: string;
  name: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  planTier: string;
  subscriptionStatus: string;
  state: "trialing" | "active" | "expired" | "suspended";
  trialDaysRemaining: number | null;
  trialEndsAt: string;
  subscriptionEndsAt: string;
  maxUnitsLimit: number;
  isPlatformOwner: boolean;
  plotCount: number;
  unitCount: number;
  createdAt: string;
  statusLabel: string;
}

interface InviteRow {
  id: string;
  url: string;
  trialDays: number;
  status: string;
  statusLabel: string;
  invitedAgencyName: string;
  invitedPhone: string;
  expiresAt: string;
  createdAt: string;
}

interface Summary {
  totalAgencies: number;
  trialing: number;
  active: number;
  expired: number;
  suspended: number;
  totalPlots: number;
  totalUnits: number;
}

const PAID_TIERS = ["starter", "pro", "unlimited"] as const;

function stateBadge(state: AgencyRow["state"]): string {
  switch (state) {
    case "trialing":
      return "bg-amber-100 text-amber-800";
    case "active":
      return "bg-emerald-100 text-emerald-800";
    case "expired":
      return "bg-rose-100 text-rose-800";
    default:
      return "bg-slate-200 text-slate-700";
  }
}

function trialBadge(agency: AgencyRow): string {
  if (agency.state === "trialing" && agency.trialDaysRemaining !== null) {
    return `${agency.trialDaysRemaining} day${agency.trialDaysRemaining === 1 ? "" : "s"} left`;
  }
  if (agency.state === "expired") return "Expired";
  if (agency.state === "suspended") return "Suspended";
  return "Active";
}

/**
 * /super-admin — "Partner Agencies & Trials".
 *
 * Only reachable by the platform owner (Ambua Nest Realty). Generates 30-day
 * trial invite links, tracks every partner agency's plan and trial, and applies
 * the quick actions (+14d / +30d, activate paid, suspend, reactivate).
 */
export function SuperAdminDashboard() {
  const [agencies, setAgencies] = useState<AgencyRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const [inviteName, setInviteName] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [latestInvite, setLatestInvite] = useState<InviteRow | null>(null);
  const [copied, setCopied] = useState(false);

  const [tierChoice, setTierChoice] = useState<Record<string, string>>({});
  const [monthsChoice, setMonthsChoice] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [agenciesRes, invitesRes] = await Promise.all([
        fetch("/api/super-admin/agencies", { cache: "no-store" }),
        fetch("/api/super-admin/invites", { cache: "no-store" }),
      ]);
      const agenciesJson = await agenciesRes.json();
      const invitesJson = await invitesRes.json();
      if (!agenciesRes.ok) {
        throw new Error(agenciesJson.error || "Could not load agencies.");
      }
      setAgencies(agenciesJson.agencies ?? []);
      setSummary(agenciesJson.summary ?? null);
      if (invitesRes.ok) setInvites(invitesJson.invites ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the dashboard.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of agencies + invites
    void load();
  }, [load]);

  const flash = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 3200);
  };

  const createInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreatingInvite(true);
    setError(null);
    try {
      const res = await fetch("/api/super-admin/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invitedAgencyName: inviteName.trim(),
          invitedPhone: invitePhone.trim(),
          trialDays: 30,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create the invite.");
      setLatestInvite(json.invite as InviteRow);
      setInvites((current) => [json.invite as InviteRow, ...current]);
      try {
        await navigator.clipboard.writeText(json.invite.url as string);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      } catch {
        setCopied(false);
      }
      setInviteName("");
      setInvitePhone("");
      flash("30-day trial invite created and copied.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the invite.");
    } finally {
      setCreatingInvite(false);
    }
  };

  const applyAction = async (
    agency: AgencyRow,
    payload: Record<string, unknown>,
    label: string
  ) => {
    setBusyKey(`${agency.id}:${label}`);
    setError(null);
    try {
      const res = await fetch(`/api/super-admin/agencies/${agency.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Action failed.");
      flash(`${agency.name}: ${json.message || label}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyKey("");
    }
  };

  const inviteWhatsApp = (invite: InviteRow) => {
    const message =
      `Hello, Ambua Nest Realty invites you to start a ${invite.trialDays}-day FREE trial of our ` +
      `Property & Rent Management System (tenants, M-Pesa rent, water billing, receipts).\n\n` +
      `Start here: ${invite.url}\n\nAmbua Nest Realty · Reg BN-P7SEBWY7 · +254 722 712 935`;
    const digits = invite.invitedPhone.replace(/[^\d]/g, "").replace(/^0/, "254");
    window.open(
      `${digits ? `https://wa.me/${digits}` : "https://wa.me/"}?text=${encodeURIComponent(message)}`,
      "_blank",
      "noreferrer"
    );
  };

  return (
    <div className="space-y-4">
      {toast && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white shadow-lg">
          {toast}
        </div>
      )}

      <header className="rounded-3xl bg-[#064E3B] p-5 text-white shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-amber-200">
              <ShieldCheck className="h-3 w-3" /> Platform owner
            </p>
            <h1 className="mt-2 text-xl font-black sm:text-2xl">
              Partner Agencies &amp; Trials
            </h1>
            <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-emerald-100/80">
              Every agency running on the Ambua Nest platform, its trial countdown
              and plan. Invite a partner with a 30-day link, extend a trial, or
              activate a paid plan.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-white/20"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>

        {summary && (
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: "Agencies", value: summary.totalAgencies, icon: Building2 },
              { label: "On trial", value: summary.trialing, icon: CalendarClock },
              { label: "Active plans", value: summary.active, icon: CheckCircle2 },
              {
                label: "Expired / suspended",
                value: summary.expired + summary.suspended,
                icon: ShieldAlert,
              },
            ].map((stat) => (
              <div key={stat.label} className="rounded-xl bg-white/10 px-3 py-2">
                <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-emerald-100/80">
                  <stat.icon className="h-3 w-3" /> {stat.label}
                </p>
                <p className="mt-0.5 text-lg font-black">{stat.value}</p>
              </div>
            ))}
          </div>
        )}
        {summary && (
          <p className="mt-2 text-[10px] text-emerald-100/70">
            {summary.totalPlots} plots · {summary.totalUnits} units under management
            across the platform.
          </p>
        )}
      </header>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Trial invite card */}
      <section className="grid gap-3 lg:grid-cols-[1.1fr_1fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Generate 30-Day Trial Invite Link
              </h2>
              <p className="text-[11px] text-slate-500">
                Single use · expires in 14 days · carries the 30-day trial.
              </p>
            </div>
          </div>

          <form onSubmit={createInvite} className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              value={inviteName}
              onChange={(event) => setInviteName(event.target.value)}
              placeholder="Agency name (optional)"
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
            />
            <input
              value={invitePhone}
              onChange={(event) => setInvitePhone(event.target.value)}
              placeholder="Phone (optional)"
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={creatingInvite}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#064E3B] px-3 py-2 text-xs font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-60 sm:col-span-2"
            >
              {creatingInvite ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Generate 30-day trial link
            </button>
          </form>

          {latestInvite && (
            <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                Latest invite link
              </p>
              <code className="mt-1 block break-all rounded bg-white px-2 py-1 text-[10.5px] text-slate-700">
                {latestInvite.url}
              </code>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(latestInvite.url);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2500);
                      flash("Invite link copied.");
                    } catch {
                      flash("Copy failed — select the link manually.");
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[10px] font-bold text-white"
                >
                  <Copy className="h-3 w-3" /> {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={() => inviteWhatsApp(latestInvite)}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[10px] font-bold text-emerald-700"
                >
                  <MessageCircle className="h-3 w-3" /> Send on WhatsApp
                </button>
                <a
                  href={latestInvite.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-600"
                >
                  <ExternalLink className="h-3 w-3" /> Preview
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Platform credentials */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Platform Credentials
              </h2>
              <p className="text-[11px] text-slate-500">
                Printed on every receipt, notice and statement.
              </p>
            </div>
          </div>
          <dl className="mt-3 space-y-1.5 text-[11px]">
            {[
              ["Business name", PLATFORM_COMPLIANCE.legalName],
              ["Trading as", PLATFORM_COMPLIANCE.tradingName],
              ["Registration no.", PLATFORM_COMPLIANCE.businessRegNo],
              ["KRA PIN", PLATFORM_COMPLIANCE.kraPin],
              ["Registered address", PLATFORM_COMPLIANCE.registeredAddress],
              ["Email", PLATFORM_COMPLIANCE.contactEmail],
              ["Telephone", PLATFORM_COMPLIANCE.phone],
              [
                "Financial year end",
                `${formatYearEnd(PLATFORM_COMPLIANCE.accountingYearEnd)} (${PLATFORM_COMPLIANCE.accountingYearEnd})`,
              ],
            ].map(([label, value]) => (
              <div key={label} className="flex items-start justify-between gap-3">
                <dt className="shrink-0 font-semibold text-slate-500">{label}</dt>
                <dd className="text-right font-bold text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[10px] text-slate-500">
            {PLATFORM_COMPLIANCE.brigadierNote}
          </p>
        </div>
      </section>

      {/* Agencies table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
            <Building2 className="h-3.5 w-3.5 text-[#064E3B]" /> Partner agencies
          </p>
          <p className="text-[10px] text-slate-400">
            Quick actions apply immediately and are written to the audit trail.
          </p>
        </div>

        {loading && agencies.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading agencies…
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[62rem] text-left text-[11px]">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Agency</th>
                  <th className="px-3 py-2">Owner</th>
                  <th className="px-3 py-2">Phone</th>
                  <th className="px-3 py-2 text-right">Plots / Units</th>
                  <th className="px-3 py-2">Plan</th>
                  <th className="px-3 py-2">Trial</th>
                  <th className="px-3 py-2">Quick actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {agencies.map((agency) => {
                  const tier = tierChoice[agency.id] ?? "starter";
                  const months = monthsChoice[agency.id] ?? 1;
                  return (
                    <tr key={agency.id} className={agency.isPlatformOwner ? "bg-emerald-50/40" : ""}>
                      <td className="px-3 py-2">
                        <p className="font-extrabold text-slate-900">{agency.name}</p>
                        <p className="text-[10px] text-slate-400">
                          {agency.slug}
                          {agency.isPlatformOwner ? " · platform owner" : ""}
                        </p>
                      </td>
                      <td className="px-3 py-2 text-slate-700">{agency.ownerName || "—"}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {agency.ownerPhone || "—"}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {agency.plotCount} / {agency.unitCount}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${stateBadge(agency.state)}`}
                        >
                          {agency.planTier}
                        </span>
                        {agency.subscriptionEndsAt && agency.state === "active" && (
                          <p className="mt-0.5 text-[9.5px] text-slate-400">
                            until {agency.subscriptionEndsAt.slice(0, 10)}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                          <CalendarClock className="h-3 w-3" />
                          {trialBadge(agency)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {agency.isPlatformOwner ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> Always active
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                void applyAction(agency, { action: "extend_trial", days: 14 }, "extend_trial")
                              }
                              disabled={busyKey.startsWith(agency.id)}
                              className="rounded-md border border-slate-200 px-1.5 py-1 text-[10px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-40"
                            >
                              +14d
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void applyAction(agency, { action: "extend_trial", days: 30 }, "extend_trial")
                              }
                              disabled={busyKey.startsWith(agency.id)}
                              className="rounded-md border border-slate-200 px-1.5 py-1 text-[10px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-40"
                            >
                              +30d
                            </button>
                            <select
                              value={tier}
                              onChange={(event) =>
                                setTierChoice((current) => ({
                                  ...current,
                                  [agency.id]: event.target.value,
                                }))
                              }
                              className="rounded-md border border-slate-200 bg-white px-1 py-1 text-[10px] font-bold text-slate-700"
                            >
                              {PAID_TIERS.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                            <select
                              value={months}
                              onChange={(event) =>
                                setMonthsChoice((current) => ({
                                  ...current,
                                  [agency.id]: Number(event.target.value),
                                }))
                              }
                              className="rounded-md border border-slate-200 bg-white px-1 py-1 text-[10px] font-bold text-slate-700"
                            >
                              {[1, 3, 6, 12].map((option) => (
                                <option key={option} value={option}>
                                  {option}m
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                void applyAction(
                                  agency,
                                  { action: "activate_plan", planTier: tier, months },
                                  "activate_plan"
                                )
                              }
                              disabled={busyKey.startsWith(agency.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-[#064E3B] px-1.5 py-1 text-[10px] font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-40"
                            >
                              {busyKey === `${agency.id}:activate_plan` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CreditCard className="h-3 w-3" />
                              )}
                              Activate
                            </button>
                            {agency.state === "suspended" ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void applyAction(agency, { action: "reactivate" }, "reactivate")
                                }
                                disabled={busyKey.startsWith(agency.id)}
                                className="rounded-md border border-emerald-300 bg-emerald-50 px-1.5 py-1 text-[10px] font-bold text-emerald-700 disabled:opacity-40"
                              >
                                Reactivate
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  void applyAction(agency, { action: "suspend" }, "suspend")
                                }
                                disabled={busyKey.startsWith(agency.id)}
                                className="rounded-md border border-rose-200 bg-rose-50 px-1.5 py-1 text-[10px] font-bold text-rose-700 disabled:opacity-40"
                              >
                                Suspend
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Invites */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
          <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
            <Users className="h-3.5 w-3.5 text-[#064E3B]" /> Trial invites
          </p>
          <p className="text-[10px] text-slate-400">Newest first · 14-day link life</p>
        </div>
        {invites.length === 0 ? (
          <p className="px-4 py-4 text-[11px] text-slate-500">
            No invites yet — generate one above and send it on WhatsApp.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {invites.slice(0, 12).map((invite) => (
              <li
                key={invite.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-slate-800">
                    {invite.invitedAgencyName || "Unnamed prospect"}{" "}
                    <span
                      className={`ml-1 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                        invite.status === "available"
                          ? "bg-emerald-100 text-emerald-700"
                          : invite.status === "used"
                            ? "bg-slate-200 text-slate-600"
                            : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {invite.statusLabel}
                    </span>
                  </p>
                  <p className="truncate text-[10px] text-slate-400">{invite.url}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(invite.url);
                        flash("Invite link copied.");
                      } catch {
                        flash("Copy failed.");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-1 text-[10px] font-bold text-slate-600"
                  >
                    <Copy className="h-3 w-3" /> Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => inviteWhatsApp(invite)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10px] font-bold text-emerald-700"
                  >
                    <MessageCircle className="h-3 w-3" /> WhatsApp
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default SuperAdminDashboard;
