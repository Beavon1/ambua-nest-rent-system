"use client";

import React, { useState } from "react";
import { ArrowRight, Building2, Loader2 } from "lucide-react";
import type { AgencySummaryItem } from "@/lib/types";

interface WorkspaceSwitcherProps {
  agencies: AgencySummaryItem[];
  activeAgencyId: string;
}

export function WorkspaceSwitcher({
  agencies,
  activeAgencyId,
}: WorkspaceSwitcherProps) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const switchTo = async (agencyId: string) => {
    if (agencyId === activeAgencyId) {
      window.location.assign("/dashboard");
      return;
    }
    setPendingId(agencyId);
    setError(null);
    try {
      const res = await fetch("/api/auth/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agencyId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || "Unable to switch workspace");
        setPendingId(null);
        return;
      }
      window.location.assign("/dashboard");
    } catch {
      setError("Network error while switching workspace");
      setPendingId(null);
    }
  };

  return (
    <div>
      {error && (
        <p className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-800">
          {error}
        </p>
      )}
      <ul className="grid gap-2 sm:grid-cols-2">
        {agencies.map((agency) => {
          const isActive = agency.id === activeAgencyId;
          return (
            <li
              key={agency.id}
              className={`rounded-xl border p-3 ${
                isActive
                  ? "border-[#064E3B] bg-emerald-50/60"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 truncate text-xs font-extrabold text-slate-900">
                    <Building2 className="h-3.5 w-3.5 text-[#064E3B]" />
                    {agency.name}
                  </p>
                  <p className="truncate text-[11px] text-slate-500">
                    {agency.displayName || agency.slug}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-600">
                      {agency.planTier}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                        agency.subscriptionStatus === "active"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {agency.subscriptionStatus}
                    </span>
                    {agency.isPrimary && (
                      <span className="rounded bg-[#064E3B] px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                        primary
                      </span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void switchTo(agency.id)}
                  disabled={pendingId !== null}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[10px] font-bold text-white transition hover:bg-emerald-900 disabled:opacity-60"
                >
                  {pendingId === agency.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <>
                      {isActive ? "Open" : "Switch"}
                      <ArrowRight className="h-3 w-3" />
                    </>
                  )}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
