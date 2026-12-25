import type { Metadata } from "next";
import Link from "next/link";
import { ScoutRegistrationForm } from "@/components/scout/ScoutRegistrationForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scout registration — Ambua Nest Realty", robots: { index: false, follow: false } };

export default function ScoutRegisterPage() {
  return (
    <main className="min-h-screen bg-slate-50 px-3 py-8">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <Link href="/scout" className="text-xs font-extrabold text-forest">← Scout sign in</Link>
        <ScoutRegistrationForm />
      </div>
    </main>
  );
}
