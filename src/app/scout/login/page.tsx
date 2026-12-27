import type { Metadata } from "next";
import Link from "next/link";
import { ScoutLoginForm } from "@/components/scout/ScoutLoginForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scout sign in — Ambua Nest Realty", robots: { index: false, follow: false } };

export default async function ScoutLoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const activated = (Array.isArray(params.activated) ? params.activated[0] : params.activated) === "1";
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/" className="text-xs font-extrabold text-forest">← Ambua Nest Realty</Link>
      <ScoutLoginForm activated={activated} />
    </main>
  );
}
