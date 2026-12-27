import type { Metadata } from "next";
import Link from "next/link";
import { ScoutActivationForm } from "@/components/scout/ScoutActivationForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Activate Scout account — Ambua Nest Realty", robots: { index: false, follow: false } };

/** One-time activation landing page. The token is consumed only by the POST in the form. */
export default async function ScoutActivatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/scout/login" className="text-xs font-extrabold text-forest">← Scout sign in</Link>
      <ScoutActivationForm token={token} />
    </main>
  );
}
