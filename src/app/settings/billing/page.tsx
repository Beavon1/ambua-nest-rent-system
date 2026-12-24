import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { AgencyBillingPanel } from "@/components/platform-billing/AgencyBillingPanel";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Platform Billing — Ambua Nest Realty",
  robots: { index: false, follow: false },
};

/**
 * /settings/billing — the agency's own Ambua Nest platform bill: subscription
 * invoices, M-Pesa Till 9597373 checkout (STK Push + manual fallback) and
 * receipts. Server-gated like the other settings pages; the API re-checks
 * agency scope on every call and billing stays reachable on an expired trial
 * (paying is how a trial is cured).
 */
export default async function PlatformBillingPage() {
  const session = await getServerSession();
  if (!session || session.role !== "admin") {
    redirect("/agency-login");
  }
  const staffRole = normalizeStaffRole(session.staffRole);
  if (staffRole === "field_agent") {
    redirect("/dashboard");
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-3xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
          >
            ← Back to console
          </Link>
          <p className="text-[11px] text-slate-500">
            {session.actorName} · {STAFF_ROLE_LABELS[staffRole]}
          </p>
        </div>

        <AgencyBillingPanel />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
