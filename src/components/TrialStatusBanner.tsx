"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  CheckCircle2,
  Copy,
  Loader2,
  MessageCircle,
  Phone,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";

export interface SubscriptionSnapshotView {
  agencyId: string;
  agencyName: string;
  planTier: string;
  state: "trialing" | "active" | "expired" | "suspended";
  trialDaysRemaining: number | null;
  writeAllowed: boolean;
  readAllowed: boolean;
  expiresAt: string;
  message: string;
  isPlatformOwner: boolean;
  maxUnitsLimit: number;
  contactPhone: string;
  whatsappMode: string;
}

const CONTACT_PHONE_DIGITS = "254722712935";

const PLANS = [
  {
    tier: "starter",
    name: "Starter",
    units: "Up to 100 units",
    blurb: "Single-plot agencies getting off spreadsheets.",
  },
  {
    tier: "pro",
    name: "Pro",
    units: "Up to 500 units",
    blurb: "Multi-plot portfolios with caretaker and landlord links.",
  },
  {
    tier: "unlimited",
    name: "Unlimited",
    units: "Unlimited units",
    blurb: "Full platform: unlimited plots, all portals, priority support.",
  },
] as const;

function whatsappHref(message: string): string {
  return `https://wa.me/${CONTACT_PHONE_DIGITS}?text=${encodeURIComponent(message)}`;
}

export function useSubscription(): {
  subscription: SubscriptionSnapshotView | null;
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const [subscription, setSubscription] = useState<SubscriptionSnapshotView | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/subscription", { cache: "no-store" });
      if (!res.ok) {
        setSubscription(null);
        return;
      }
      const json = (await res.json()) as { subscription?: SubscriptionSnapshotView };
      setSubscription(json.subscription ?? null);
    } catch {
      setSubscription(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount-time fetch; the setState happens after an await
    void refresh();
  }, [refresh]);

  return { subscription, loading, refresh };
}

interface TrialStatusBannerProps {
  /** Compact = single line strip; full = card with the renewal panel. */
  variant?: "compact" | "card";
  onUpgrade?: () => void;
  className?: string;
}

/**
 * Trial / subscription banner.
 *
 * Reads `/api/subscription` for the signed-in workspace and only renders when
 * there is something to say: trials with ≤ 14 days left, an expired trial, or a
 * suspended workspace. A lapsed trial keeps the whole app readable and
 * exportable — this banner is the place that says so.
 */
export function TrialStatusBanner({
  variant = "compact",
  onUpgrade,
  className = "",
}: TrialStatusBannerProps) {
  const { subscription, loading, refresh } = useSubscription();
  const [modalOpen, setModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const handler = () => void refresh();
    window.addEventListener("ambua:subscription-changed", handler);
    return () => window.removeEventListener("ambua:subscription-changed", handler);
  }, [refresh]);

  useEffect(() => {
    // The header pill asks this banner to open its plans modal.
    const open = () => setModalOpen(true);
    window.addEventListener("ambua:open-plans", open);
    return () => window.removeEventListener("ambua:open-plans", open);
  }, []);

  if (loading || !subscription) return null;
  if (subscription.isPlatformOwner) return null;
  if (subscription.state === "active") return null;

  const trialDays = subscription.trialDaysRemaining;
  const isExpired = subscription.state === "expired";
  const isSuspended = subscription.state === "suspended";
  const isEndingSoon = subscription.state === "trialing" && trialDays !== null && trialDays <= 14;

  // Give trialing workspaces breathing room until the last fortnight.
  if (subscription.state === "trialing" && !isEndingSoon) return null;

  const openPlans = () => {
    setModalOpen(true);
    onUpgrade?.();
  };

  const tone = isSuspended
    ? "border-red-300 bg-red-50 text-red-900"
    : isExpired
      ? "border-rose-300 bg-rose-50 text-rose-900"
      : "border-amber-300 bg-amber-50 text-amber-900";

  const Icon = isSuspended ? ShieldAlert : isExpired ? AlertTriangle : CalendarClock;

  const title = isSuspended
    ? "Workspace suspended"
    : isExpired
      ? "Your 30-day free trial has ended"
      : `${trialDays} day${trialDays === 1 ? "" : "s"} left in your free trial`;

  const body = isSuspended
    ? "Every page is locked until Ambua Nest Realty restores this workspace. Your records are safe."
    : isExpired
      ? "You can still view and export every record — new payments, tenants, water bills and notices are paused until you activate a plan."
      : "Activate a plan before the trial ends to avoid any interruption to payments, receipts and notices.";

  const copyContact = async () => {
    try {
      await navigator.clipboard.writeText(subscription.contactPhone);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <>
      <div
        className={`no-print ${variant === "card" ? "rounded-2xl border p-4 shadow-sm" : "rounded-xl border px-3 py-2"} ${tone} ${className}`}
        role="status"
      >
        <div className="flex flex-wrap items-start gap-2.5">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-extrabold sm:text-[13px]">{title}</p>
            <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">{body}</p>
            {isExpired && (
              <p className="mt-1 text-[11px] font-semibold">
                Contact Ambua Nest Realty · {subscription.contactPhone}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={openPlans}
              className="inline-flex items-center gap-1 rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-forest-deep"
            >
              <Sparkles className="h-3 w-3" />
              {isExpired ? "Renew plan" : "View plans"}
            </button>
            <a
              href={whatsappHref(
                `Hello Ambua Nest Realty, I would like to activate a plan for ${subscription.agencyName}.`
              )}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-current/30 bg-white/70 px-2.5 py-1.5 text-[11px] font-bold transition hover:bg-white"
            >
              <MessageCircle className="h-3 w-3" /> WhatsApp
            </a>
            <button
              type="button"
              onClick={() => void copyContact()}
              className="inline-flex items-center gap-1 rounded-lg border border-current/30 bg-white/70 px-2.5 py-1.5 text-[11px] font-bold transition hover:bg-white"
            >
              <Copy className="h-3 w-3" />
              {copied ? "Copied" : "Copy number"}
            </button>
          </div>
        </div>
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Activate a plan"
        >
          <div className="max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <p className="text-sm font-extrabold text-slate-900">
                  Activate your plan
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Plans are activated by Ambua Nest Realty — no card details are
                  collected in the app. Your data stays yours either way.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 px-5 py-4 sm:grid-cols-3">
              {PLANS.map((plan) => {
                const current = subscription.planTier === plan.tier;
                return (
                  <div
                    key={plan.tier}
                    className={`rounded-xl border p-3 ${
                      current ? "border-forest bg-emerald-50/60" : "border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-extrabold text-slate-900">{plan.name}</p>
                      {current && (
                        <BadgeCheck className="h-3.5 w-3.5 text-forest" />
                      )}
                    </div>
                    <p className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                      {plan.units}
                    </p>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                      {plan.blurb}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="mx-5 mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="flex items-center gap-1.5 text-[11px] font-extrabold text-slate-800">
                <Phone className="h-3 w-3 text-forest" /> Activate with platform billing
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                Platform billing support · {subscription.contactPhone}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Link
                  href="/settings/billing"
                  className="rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white"
                >
                  Pay online · M-Pesa Till 9597373
                </Link>
                <a
                  href={`tel:${subscription.contactPhone.replace(/\s+/g, "")}`}
                  className="rounded-lg bg-forest px-2.5 py-1.5 text-[11px] font-bold text-white"
                >
                  Call now
                </a>
                <a
                  href={whatsappHref(
                    `Hello Ambua Nest Realty, I would like to activate the ${subscription.planTier} plan for ${subscription.agencyName}.`
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                >
                  WhatsApp
                </a>
              </div>
            </div>

            <div className="border-t border-slate-200 px-5 py-3 text-[10px] text-slate-500">
              <p className="flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                Reads and exports (CSV, receipts, statements) stay available on an
                expired trial.
              </p>
              <p className="mt-1 flex items-center gap-1">
                <Loader2 className="h-3 w-3 text-slate-400" />
                Activation is applied to this workspace instantly once Beavon
                confirms payment.
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default TrialStatusBanner;


/**
 * Header pill: the always-visible trial countdown.
 *
 * The banner above only appears in the last fortnight or once the trial lapses;
 * this pill sits in the workspace header so a `trialing` agency can see exactly
 * how many days are left on any tab. Clicking it opens the plan list (the
 * banner modal when it is mounted, the public pricing section otherwise).
 */
export function TrialHeaderPill({ className = "" }: { className?: string }) {
  const { subscription, loading } = useSubscription();
  if (loading || !subscription) return null;
  if (subscription.isPlatformOwner) return null;

  if (subscription.state === "active") return null;

  if (subscription.state === "trialing") {
    const days = subscription.trialDaysRemaining;
    const label =
      days === null
        ? "Trial active"
        : days <= 0
          ? "Trial ends today"
          : `Trial · ${days} day${days === 1 ? "" : "s"} left`;
    const urgent = days !== null && days <= 7;
    return (
      <Link
        href="/#pricing"
        title={subscription.message}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-black transition ${
          urgent
            ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : "border-gold/30 bg-gold-soft text-gold hover:bg-gold-soft/70"
        } ${className}`}
      >
        <CalendarClock className="h-3 w-3" aria-hidden />
        {label}
      </Link>
    );
  }

  const suspended = subscription.state === "suspended";
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent("ambua:open-plans"))}
      title={subscription.message}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-black transition ${
        suspended
          ? "border-red-300 bg-red-50 text-red-800 hover:bg-red-100"
          : "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
      } ${className}`}
    >
      <ShieldAlert className="h-3 w-3" aria-hidden />
      {suspended ? "Workspace suspended" : "Trial ended · read-only"}
      <Sparkles className="h-3 w-3" aria-hidden />
    </button>
  );
}
