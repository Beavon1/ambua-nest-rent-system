import type { Metadata } from "next";
import Link from "next/link";
import { ScoutLoginForm } from "@/components/scout/ScoutLoginForm";
import { ScoutPortal } from "@/components/scout/ScoutPortal";
import { getServerSession } from "@/lib/session";
import { findScoutProfileForSession, scoutAgentDto } from "@/lib/marketplace/scout-server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scout Portal — Ambua Nest Realty", robots: { index: false, follow: false } };

/** The dedicated least-privilege Scout Portal. No landlord workspace is rendered. */
export default async function ScoutPage() {
  const session = await getServerSession().catch(() => null);
  const agent = session ? await findScoutProfileForSession(session).catch(() => null) : null;
  if (!agent) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
        <Link href="/" className="text-xs font-extrabold text-forest">← Ambua Nest Realty</Link>
        <ScoutLoginForm />
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-[#F8FAFC] px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-5xl"><ScoutPortal initialAgent={scoutAgentDto(agent)} /></div>
    </main>
  );
}
