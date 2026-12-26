import type { Metadata } from "next";
import Link from "next/link";
import { ScoutForgotPasswordForm } from "@/components/scout/ScoutForgotPasswordForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Set Scout password — Ambua Nest Realty", robots: { index: false, follow: false } };

export default async function ScoutSetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const first = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/scout/login" className="text-xs font-extrabold text-forest">← Scout sign in</Link>
      {/* ?token=… comes from the admin-issued one-time "Copy Reset Link"
          (temporary SKIP_SCOUT_LOGIN_OTP support flow) and pre-fills the
          secure reset form instead of the 6-digit SMS/WhatsApp OTP. */}
      <ScoutForgotPasswordForm initialPhone={first("phone") ?? ""} initialToken={first("token") ?? ""} initialMode="set_password" />
    </main>
  );
}
