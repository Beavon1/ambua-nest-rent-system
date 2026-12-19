import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, agencyUsers } from "@/db/schema";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { AccountPasswordSection } from "@/components/AccountPasswordSection";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "My account",
  robots: { index: false, follow: false },
};

/**
 * /settings/account — every signed-in staff member (and the legacy agency
 * owner) can replace their own password here by confirming the current one.
 *
 * Server-rendered: the page reads the live row so `must_change_password` is
 * always the database truth, never a stale client flag.
 */
export default async function AccountSettingsPage() {
  const session = await getServerSession();
  if (!session || session.role !== "admin") {
    redirect("/agency-login");
  }

  const staffRow = session.userId
    ? (
        await db
          .select({
            fullName: agencyUsers.fullName,
            email: agencyUsers.email,
            role: agencyUsers.role,
            status: agencyUsers.status,
            mustChangePassword: agencyUsers.mustChangePassword,
          })
          .from(agencyUsers)
          .where(eq(agencyUsers.id, session.userId))
          .limit(1)
      )[0]
    : undefined;

  // A suspended login cannot rotate its own credentials.
  if (session.userId && staffRow && staffRow.status !== "active") {
    redirect("/agency-login?suspended=1");
  }

  const agencyRow = session.userId
    ? undefined
    : (
        await db
          .select({ name: agencies.name, ownerName: agencies.ownerName, ownerEmail: agencies.ownerEmail })
          .from(agencies)
          .where(eq(agencies.id, session.agencyId))
          .limit(1)
      )[0];

  const fullName = staffRow?.fullName || agencyRow?.ownerName || session.actorName || "Agency owner";
  const email = staffRow?.email || agencyRow?.ownerEmail || "";
  const roleLabel = staffRow
    ? STAFF_ROLE_LABELS[normalizeStaffRole(staffRow.role)]
    : "Agency Owner / CEO";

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
          {!session.userId && (
            <Link
              href="/settings/team"
              className="text-[11px] font-bold text-[#064E3B] underline"
            >
              Office Team & Roles
            </Link>
          )}
        </div>

        <AccountPasswordSection
          fullName={fullName}
          email={email}
          roleLabel={roleLabel}
          mustChangePassword={Boolean(staffRow?.mustChangePassword)}
          accountKind={session.userId ? "staff" : "agency"}
        />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
