import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { AgencyTermsCard } from "@/components/AgencyTermsCard";
import { PaymentsRailsSection } from "@/components/PaymentsRailsSection";
import { UtilityBillsPanel } from "@/components/UtilityBillsPanel";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Payments & Commission",
  robots: { index: false, follow: false },
};

/**
 * /settings/payments — commission, due-date and settlement defaults, modes of payment, modes of receiving, STK Push prompts,
 * copy-ready prompts, bulk paste verification and landlord payouts.
 *
 * Server-rendered so the page cannot be reached without a workspace session.
 * The API enforces the real rules (CEO-only approval, office-only posting);
 * field agents are redirected away because they may not prompt or post money.
 */
export default async function PaymentsSettingsPage() {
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
      <div className="mx-auto w-full max-w-5xl">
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

        <AgencyTermsCard canEdit={staffRole === "agency_owner"} />
        <PaymentsRailsSection actorRole={staffRole} />
        <UtilityBillsPanel />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
