import type { Metadata } from "next";
import Link from "next/link";
import { AgencyLoginForm } from "@/components/AgencyLoginForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agency sign in — Ambua Nest Realty",
};

export default function AgencyLoginPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/" className="text-xs font-extrabold text-[#064E3B]">
        ← Ambua Nest Realty
      </Link>
      <AgencyLoginForm />
    </main>
  );
}
