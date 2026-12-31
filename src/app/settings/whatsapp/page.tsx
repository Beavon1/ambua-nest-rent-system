import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { WhatsAppSettingsSection } from "@/components/WhatsAppSettingsSection";
import { WhatsAppChannelsSection } from "@/components/WhatsAppChannelsSection";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "WhatsApp settings",
  robots: { index: false, follow: false },
};

/**
 * /settings/whatsapp — the agency's own WhatsApp integration.
 *
 * Server-rendered so the page can never be reached without a workspace session.
 * Office managers get a read-only view; field agents are redirected with the
 * rest of the settings surface.
 */
export default async function WhatsAppSettingsPage() {
  const session = await getServerSession();
  if (!session || session.role !== "admin") {
    redirect("/agency-login");
  }

  const staffRole = normalizeStaffRole(session.staffRole);
  // Field agents never see WhatsApp credentials — not even read-only.
  if (staffRole === "field_agent") {
    redirect("/dashboard");
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-4xl">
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

        <WhatsAppSettingsSection actorRole={staffRole} />

        {/* Per-agency channel mappings: attach, rotate and toggle the Meta
            numbers that route to this workspace (migration 0037). */}
        <WhatsAppChannelsSection actorRole={staffRole} />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
