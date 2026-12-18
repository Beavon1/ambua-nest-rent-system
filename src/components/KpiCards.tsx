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

export function KpiCards({ kpis, currency = "KES" }: KpiCardsProps) {
  return (
    <section
      aria-label="Key Financial Metrics"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
    >
      {/* 1. Total Expected */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs transition hover:border-slate-300">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
              Total Expected
            </p>
            <p className="font-numeric mt-2 text-2xl font-bold tracking-tight text-slate-900">
              {formatKES(kpis.totalExpected, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <Wallet className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between text-xs text-slate-500">
          <span className="truncate font-medium text-slate-600">
            {kpis.scopeLabel}
          </span>
          <span className="font-numeric shrink-0 rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
            {kpis.activeTenantsCount} active units
          </span>
        </div>
      </div>

      {/* 2. Total Collected */}
      <div className="relative overflow-hidden rounded-2xl border border-emerald-200/80 bg-white p-5 shadow-xs transition hover:border-emerald-300">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-emerald-700 uppercase">
              Total Collected
            </p>
            <p className="font-numeric mt-2 text-2xl font-bold tracking-tight text-emerald-950">
              {formatKES(kpis.totalCollected, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="font-medium text-emerald-800">
              {kpis.paidTenantsCount} of {kpis.activeTenantsCount} settled
            </span>
            <span className="font-numeric font-bold text-emerald-700">
              {kpis.collectionRate}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-100">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, kpis.collectionRate))}%` }}
            />
          </div>
        </div>
      </div>

      {/* 3. Balance / Arrears */}
      <div className="relative overflow-hidden rounded-2xl border border-red-200/70 bg-white p-5 shadow-xs transition hover:border-red-300">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-red-600 uppercase">
              Balance / Arrears
            </p>
            <p
              className={`font-numeric mt-2 text-2xl font-bold tracking-tight ${
                kpis.totalBalance > 0 ? "text-red-700" : "text-emerald-700"
              }`}
            >
              {formatKES(kpis.totalBalance, currency)}
            </p>
          </div>
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              kpis.totalBalance > 0
                ? "bg-red-50 text-red-600"
                : "bg-emerald-50 text-emerald-600"
            }`}
          >
            <AlertCircle className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between text-xs">
          <span className="text-slate-500">
            {kpis.totalBalance > 0
              ? "Outstanding rent balance"
              : "All active units cleared"}
          </span>
          {kpis.arrearsTenantsCount > 0 ? (
            <span className="font-numeric rounded-md bg-red-50 px-2 py-0.5 font-semibold text-red-700">
              {kpis.arrearsTenantsCount} unpaid
            </span>
          ) : (
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
              Clear
            </span>
          )}
        </div>
      </div>

      {/* 4. 5% Management Commission */}
      <div className="relative overflow-hidden rounded-2xl border border-amber-200/90 bg-gradient-to-br from-amber-50/70 via-white to-white p-5 shadow-xs transition hover:border-amber-300">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-amber-800 uppercase">
              {kpis.commissionLabel}
            </p>
            <p className="font-numeric mt-2 text-2xl font-bold tracking-tight text-amber-900">
              {formatKESDecimal(kpis.managementCommission, currency)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100/80 text-amber-800">
            <Percent className="h-5 w-5" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between border-t border-amber-100 pt-2.5 text-xs">
          <span className="inline-flex items-center gap-1 font-medium text-slate-600">
            <ArrowUpRight className="h-3.5 w-3.5 text-amber-700" />
            Net to Landlord
          </span>
          <span className="font-numeric font-bold text-slate-900">
            {formatKESDecimal(kpis.netLandlordPayable, currency)}
          </span>
        </div>
      </div>
    </section>
  );
}
