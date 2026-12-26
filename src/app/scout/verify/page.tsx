import type { Metadata } from "next";
import Link from "next/link";
import { ScoutVerificationForm } from "@/components/scout/ScoutVerificationForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verify Scout phone — Ambua Nest Realty", robots: { index: false, follow: false } };

export default async function ScoutVerifyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawPhone = params.phone;
  const phone = Array.isArray(rawPhone) ? rawPhone[0] : rawPhone;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/scout/login" className="text-xs font-extrabold text-forest">← Scout sign in</Link>
      <ScoutVerificationForm initialPhone={phone ?? ""} />
    </main>
  );
}
