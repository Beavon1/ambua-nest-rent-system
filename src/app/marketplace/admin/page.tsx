import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { actorFromSession } from "@/lib/rbac";
import { findAgentForActor, isPlatformOwnerActor } from "@/lib/marketplace/server";
import { AdminQueue } from "@/components/marketplace/AdminQueue";
import { MoveInServicesAdmin } from "@/components/marketplace/MoveInServices";
import { EnableNotificationsBanner } from "@/components/notifications/EnableNotificationsBanner";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Marketplace verification queue",
  robots: { index: false, follow: false },
};

/** /marketplace/admin — Ambua Nest Realty (platform owner) only. */
export default async function MarketplaceAdminPage() {
  const session = await getServerSession();
  if (!session) {
    redirect("/agency-login?next=/marketplace/admin");
  }
  const actor = actorFromSession(session);
  const boundAgent = await findAgentForActor(actor).catch(() => null);
  if (boundAgent?.accountType === "scout_only" || session.role === "scout_only") {
    redirect("/scout");
  }
  if (session.role !== "admin") {
    redirect("/agency-login?next=/marketplace/admin");
  }
  const isOwner = await isPlatformOwnerActor(actor).catch(() => false);
  if (!isOwner) {
    redirect("/marketplace");
  }
  return (
    <main className="min-h-screen bg-[#F8FAFC] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-5xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link href="/dashboard" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
            ← Back to console
          </Link>
          <div className="flex gap-2">
            <Link href="/marketplace" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">My listings</Link>
            <Link href="/houses" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">Public feed ↗</Link>
          </div>
        </div>
        <div className="mb-4">
          <EnableNotificationsBanner role="admin" />
        </div>
        <AdminQueue />
        <MoveInServicesAdmin />
        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
