import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { SignatureConsole } from "@/components/SignatureConsole";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Signatures & agreements",
  robots: { index: false, follow: false },
};

/**
 * /settings/signatures — signature & stamp vault, agreement e-signing and the
 * Stage-3 landlord receipt sign-off.
 *
 * Server-rendered so the page cannot be reached without a workspace session;
 * the APIs enforce the real rules (owner-only vault writes, office-only
 * drafting). Field agents are redirected away — they never sign for the agency.
 */
export default async function SignaturesSettingsPage() {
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

        <SignatureConsole actorRole={staffRole} />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
