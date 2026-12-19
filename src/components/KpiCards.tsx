"use client";

import React from "react";
import {
  Wallet,
  CheckCircle2,
  AlertCircle,
  Percent,
  ArrowUpRight,
} from "lucide-react";
import { formatKES, formatKESDecimal } from "@/lib/format";

export interface DisplayedKpis {
  totalExpected: number;
  totalCollected: number;
  totalBalance: number;
  managementCommission: number;
  netLandlordPayable: number;
  commissionLabel: string;
  collectionRate: number;
  activeTenantsCount: number;
  paidTenantsCount: number;
  arrearsTenantsCount: number;
  scopeLabel: string;
}

interface KpiCardsProps {
  kpis: DisplayedKpis;
  currency?: string;
}

/**
 * The four headline numbers of the workspace.
 *
 * Visual language (shared with the ledger and the printed statements):
 *   • forest   — what the portfolio should collect
 *   • emerald  — money actually collected
 *   • amber    — arrears / partial balances (#B45309)
 *   • gold     — management commission (#9A6B1E)
 * Each card carries a 4px semantic top border and a tinted icon badge, so the
 * numbers stay scannable at a glance on a phone as well as on a 1440px desk.
 */
export function KpiCards({ kpis, currency = "KES" }: KpiCardsProps) {
  return (
    <section
      aria-label="Key Financial Metrics"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
    >
      {/* 1. Total Expected */}
      <div className="relative overflow-hidden rounded-2xl border border-hairline border-t-4 border-t-forest bg-card p-5 shadow-card transition hover:border-hairline-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
              Total Expected
            </p>
            <p className="num mt-2 text-2xl font-bold tracking-tight text-slate-900">
              {formatKES(kpis.totalExpected, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-forest/8 text-forest">
            <Wallet className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-2 text-xs text-slate-500">
          <span className="truncate font-medium text-slate-600">
            {kpis.scopeLabel}
          </span>
          <span className="num shrink-0 rounded-md bg-group px-2 py-0.5 font-semibold text-slate-700">
            {kpis.activeTenantsCount} active units
          </span>
        </div>
      </div>

      {/* 2. Total Collected */}
      <div className="relative overflow-hidden rounded-2xl border border-hairline border-t-4 border-t-collected bg-card p-5 shadow-card transition hover:border-hairline-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wide text-collected uppercase">
              Total Collected
            </p>
            <p className="num mt-2 text-2xl font-bold tracking-tight text-forest">
              {formatKES(kpis.totalCollected, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-collected-soft text-collected">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-forest">
              {kpis.paidTenantsCount} of {kpis.activeTenantsCount} settled
            </span>
            <span className="num font-bold text-collected">
              {kpis.collectionRate}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-collected-soft">
            <div
              className="h-full rounded-full bg-collected transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, kpis.collectionRate))}%` }}
            />
          </div>
        </div>
      </div>

      {/* 3. Balance / Arrears */}
      <div className="relative overflow-hidden rounded-2xl border border-hairline border-t-4 border-t-arrears bg-card p-5 shadow-card transition hover:border-hairline-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wide text-arrears uppercase">
              Balance / Arrears
            </p>
            <p
              className={`num mt-2 text-2xl font-bold tracking-tight ${
                kpis.totalBalance > 0 ? "text-arrears" : "text-collected"
              }`}
            >
              {formatKES(kpis.totalBalance, currency)}
            </p>
          </div>
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              kpis.totalBalance > 0
                ? "bg-arrears-soft text-arrears"
                : "bg-collected-soft text-collected"
            }`}
          >
            <AlertCircle className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-500">
            {kpis.totalBalance > 0
              ? "Outstanding rent balance"
              : "All active units cleared"}
          </span>
          {kpis.arrearsTenantsCount > 0 ? (
            <span className="num rounded-md bg-arrears-soft px-2 py-0.5 font-semibold text-arrears">
              {kpis.arrearsTenantsCount} unpaid
            </span>
          ) : (
            <span className="rounded-md bg-collected-soft px-2 py-0.5 font-semibold text-collected">
              Clear
            </span>
          )}
        </div>
      </div>

      {/* 4. 5% Management Commission */}
      <div className="relative overflow-hidden rounded-2xl border border-hairline border-t-4 border-t-gold bg-card p-5 shadow-card transition hover:border-hairline-strong">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wide text-gold uppercase">
              {kpis.commissionLabel}
            </p>
            <p className="num mt-2 text-2xl font-bold tracking-tight text-gold">
              {formatKESDecimal(kpis.managementCommission, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold">
            <Percent className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between border-t border-hairline pt-2.5 text-xs">
          <span className="inline-flex items-center gap-1 font-medium text-slate-600">
            <ArrowUpRight className="h-3.5 w-3.5 text-gold" />
            Net to Landlord
          </span>
          <span className="num font-bold text-slate-900">
            {formatKESDecimal(kpis.netLandlordPayable, currency)}
          </span>
        </div>
      </div>
    </section>
  );
}
