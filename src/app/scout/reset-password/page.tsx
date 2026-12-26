import type { Metadata } from "next";
import Link from "next/link";
import { ScoutForgotPasswordForm } from "@/components/scout/ScoutForgotPasswordForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reset Scout password — Ambua Nest Realty", robots: { index: false, follow: false } };

export default async function ScoutResetPasswordPage({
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
      <ScoutForgotPasswordForm initialPhone={phone ?? ""} />
    </main>
  );
}
