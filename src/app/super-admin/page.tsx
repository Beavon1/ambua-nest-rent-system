import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { getServerSession } from "@/lib/session";
import { normalizeStaffRole } from "@/lib/staff";
import { SuperAdminDashboard } from "@/components/SuperAdminDashboard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Partner Agencies & Trials — Ambua Nest Realty",
  robots: { index: false, follow: false },
};

/**
 * Server gate for /super-admin. The page (and every /api/super-admin route) is
 * restricted to the platform owner — `agencies.is_platform_owner = TRUE`.
 */
async function isPlatformOwner(): Promise<boolean> {
  return withDatabaseReady(async () => {
    const session = await getServerSession();
    if (!session || session.role !== "admin" || !session.agencyId) return false;
    // Field agents and office managers are never platform owners, even inside
    // the platform agency's own workspace.
    if (session.userId) return false;
    if (session.staffRole && normalizeStaffRole(session.staffRole) !== "agency_owner") {
      return false;
    }
    const [row] = await db
      .select({ isPlatformOwner: agencies.isPlatformOwner })
      .from(agencies)
      .where(eq(agencies.id, session.agencyId))
      .limit(1);
    return Boolean(row?.isPlatformOwner);
  });
}

export default async function SuperAdminPage() {
  const allowed = await isPlatformOwner().catch(() => false);

  if (!allowed) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">
            Platform owner access only
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            This dashboard belongs to Ambua Nest Realty. Sign in with the platform
            owner account, or contact Beavon Atambo on +254 722 712 935.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              href="/agency-login"
              className="rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white"
            >
              Agency sign in
            </Link>
            <Link
              href="/dashboard"
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
            >
              Back to workspace
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-3 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href="/dashboard" className="text-xs font-extrabold text-[#064E3B]">
            ← Workspace
          </Link>
          <p className="text-[10px] text-slate-400">
            Ambua Nest Realty · platform administration
          </p>
        </div>
        <SuperAdminDashboard />
      </div>
    </main>
  );
}
