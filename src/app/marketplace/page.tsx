import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { actorFromSession } from "@/lib/rbac";
import { findAgentForActor } from "@/lib/marketplace/server";
import { AgentWorkspace } from "@/components/marketplace/AgentWorkspace";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Video marketplace — agent workspace",
  robots: { index: false, follow: false },
};

/** /marketplace — Eldoret agents register, upload walkthrough videos and manage listings. */
export default async function MarketplacePage() {
  const session = await getServerSession();
  if (!session) {
    redirect("/agency-login?next=/marketplace");
  }
  const boundAgent = await findAgentForActor(actorFromSession(session)).catch(() => null);
  if (boundAgent?.accountType === "scout_only" || session.role === "scout_only") {
    redirect("/scout");
  }
  if (session.role !== "admin") {
    redirect("/agency-login?next=/marketplace");
  }
  return (
    <main className="min-h-screen bg-[#F8FAFC] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-4xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link href="/dashboard" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
            ← Back to console
          </Link>
          <div className="flex gap-2">
            <Link href="/houses" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
              Public feed ↗
            </Link>
            <Link href="/marketplace/admin" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
              Admin queue
            </Link>
          </div>
        </div>
        <AgentWorkspace actorName={session.actorName || "Agency workspace"} />
        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
