import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { actorFromSession } from "@/lib/rbac";
import { findAgentForActor } from "@/lib/marketplace/server";
import { AgentWorkspace } from "@/components/marketplace/AgentWorkspace";
import { MoveInServicesDirectory } from "@/components/marketplace/MoveInServices";
import { PoweredByCredit } from "@/components/ComplianceFooter";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Video marketplace — agent workspace",
  robots: { index: false, follow: false },
};

/** /marketplace — Eldoret agents register, upload walkthrough videos and manage listings. */
export default async function MarketplacePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerSession();
  if (!session) {
    redirect("/agency-login?next=/marketplace");
  }
  // A TikTok share aimed at a scout_only session lands on /scout — keep the
  // shared link/text params across that redirect so the form still pre-fills.
  const params = (await searchParams) ?? {};
  const shared = new URLSearchParams();
  for (const key of ["shared", "url", "text", "title"] as const) {
    const value = params[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (first) shared.set(key, first.slice(0, 4000));
  }
  const sharedQuery = shared.toString() ? `?${shared.toString()}` : "";
  const boundAgent = await findAgentForActor(actorFromSession(session)).catch(() => null);
  if (boundAgent?.accountType === "scout_only" || session.role === "scout_only") {
    redirect(`/scout${sharedQuery}`);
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
        <div className="mt-6">
          <MoveInServicesDirectory />
        </div>
        <footer className="mt-6 text-center">
          <PoweredByCredit className="text-[9.5px]" />
        </footer>
      </div>
    </main>
  );
}
