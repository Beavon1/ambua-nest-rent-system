import type { Metadata } from "next";
import Link from "next/link";
import { ScoutForgotPasswordForm } from "@/components/scout/ScoutForgotPasswordForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scout password recovery — Ambua Nest Realty", robots: { index: false, follow: false } };

export default async function ScoutForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const first = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const initialMode = first("mode") === "set-password" ? "set_password" as const : "password_reset" as const;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-3 py-8">
      <Link href="/scout/login" className="text-xs font-extrabold text-forest">← Scout sign in</Link>
      <ScoutForgotPasswordForm initialPhone={first("phone") ?? ""} initialMode={initialMode} />
    </main>
  );
}
