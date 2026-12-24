import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { getServerSession } from "@/lib/session";
import { getPlatformReceipt } from "@/lib/platform-billing";
import { PlatformReceipt } from "@/components/platform-billing/PlatformReceipt";
import { PrintActions } from "@/components/PrintActions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Platform billing receipt — Ambua Nest Realty",
  robots: { index: false, follow: false },
};

/**
 * Printable receipt for a settled platform (agency) invoice — A4 by default,
 * the 80mm slip with `?thermal=1`. `window.print()` / Save-as-PDF is the
 * download path, matching the tenant receipt pages.
 *
 * Access: the billed agency's own admins, or the platform owner. Any other
 * signed-in workspace gets the not-found page (no cross-agency receipts).
 */
export default async function PlatformReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ thermal?: string; paper?: string }>;
}) {
  const session = await getServerSession();
  if (!session || session.role !== "admin") redirect("/agency-login");

  const [{ reference }, { thermal, paper }] = await Promise.all([params, searchParams]);
  const is58mm = thermal === "58" || paper === "58";
  const isThermal = thermal === "1" || thermal === "80" || paper === "80" || is58mm;
  const variant = is58mm ? "thermal58" : isThermal ? "thermal80" : "a4";
  const paperWidth = is58mm ? "58mm" : "80mm";

  const isPlatformOwner = await withDatabaseReady(async () => {
    if (session.userId || session.staffRole) return false;
    const [row] = await db
      .select({ isPlatformOwner: agencies.isPlatformOwner })
      .from(agencies)
      .where(eq(agencies.id, session.agencyId))
      .limit(1);
    return Boolean(row?.isPlatformOwner);
  }).catch(() => false);

  const receipt = await withDatabaseReady(() =>
    getPlatformReceipt(
      decodeURIComponent(reference),
      isPlatformOwner ? null : session.agencyId
    )
  ).catch(() => null);

  if (!receipt) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <p className="text-sm font-bold text-slate-900">Receipt not found</p>
        <p className="mt-1 text-xs text-slate-500">
          A receipt exists only once the invoice is paid and confirmed by M-Pesa.
        </p>
        <Link
          href="/settings/billing"
          className="mt-3 inline-block text-xs font-bold text-emerald-700 underline"
        >
          Back to platform billing
        </Link>
      </main>
    );
  }

  const basePath = `/print/platform-receipt/${encodeURIComponent(reference)}`;

  return (
    <main className="min-h-screen bg-slate-100 px-3 py-6">
      {isThermal && (
        <style>{`
          @page { size: ${paperWidth} auto; margin: 2mm; }
          html, body { background: #fff !important; }
        `}</style>
      )}
      <div className={isThermal ? "mx-auto w-[max-content] max-w-full" : "mx-auto w-full max-w-2xl"}>
        <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2">
          <PrintActions compact={isThermal} />
          <div className="flex flex-wrap gap-1.5">
            <Link
              href={basePath}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${!isThermal ? "bg-forest text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              A4
            </Link>
            <Link
              href={`${basePath}?thermal=1`}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${isThermal && !is58mm ? "bg-forest text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              80mm thermal
            </Link>
            <Link
              href={`${basePath}?thermal=58`}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${is58mm ? "bg-forest text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              58mm thermal
            </Link>
            <Link
              href="/settings/billing"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
            >
              Billing
            </Link>
          </div>
        </div>
        <PlatformReceipt receipt={receipt} variant={variant} />
      </div>
    </main>
  );
}
