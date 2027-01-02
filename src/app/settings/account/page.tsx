import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, agencyUsers } from "@/db/schema";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { AccountPasswordSection } from "@/components/AccountPasswordSection";
import { PasskeySettingsSection } from "@/components/PasskeySettingsSection";
import { FounderProfileCard } from "@/components/FounderProfileCard";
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

  const profileRow = (
    await db
      .select({
        name: agencies.name,
        displayName: agencies.displayName,
        ownerName: agencies.ownerName,
        ownerEmail: agencies.ownerEmail,
        founderName: agencies.founderName,
        founderTitle: agencies.founderTitle,
        founderBio: agencies.founderBio,
        founderPhotoUrl: agencies.founderPhotoUrl,
        cityCounty: agencies.cityCounty,
        socialLinks: agencies.socialLinks,
      })
      .from(agencies)
      .where(eq(agencies.id, session.agencyId))
      .limit(1)
  )[0];

  const agencyRow = session.userId ? undefined : profileRow;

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
              className="text-[11px] font-bold text-forest underline"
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

        <PasskeySettingsSection />

        {/* Public founder & agency profile (migration 0033). CEO-only edit. */}
        <FounderProfileCard
          canEdit={!session.userId || session.staffRole === "agency_owner"}
          initial={{
            founderName: profileRow?.founderName ?? "",
            founderTitle: profileRow?.founderTitle ?? "",
            founderBio: profileRow?.founderBio ?? "",
            founderPhotoUrl: profileRow?.founderPhotoUrl ?? "",
            cityCounty: profileRow?.cityCounty ?? "",
            socialLinks: Array.isArray(profileRow?.socialLinks)
              ? profileRow.socialLinks.map((link) => ({
                  platform: link.platform ?? "",
                  label: link.label ?? "",
                  url: link.url ?? "",
                }))
              : [],
          }}
        />

        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
