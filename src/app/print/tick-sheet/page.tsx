import { formatShortDate } from "@/lib/format";
import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { agencies, payments, plots, tenants } from "@/db/schema";
import { ComplianceFooter } from "@/components/ComplianceFooter";
import { PrintActions } from "@/components/PrintActions";
import { TickSheetToggle } from "@/components/TickSheetToggle";
import { loadPortalContext } from "@/lib/portal-server";
import { formatKES, formatPeriodLabel } from "@/lib/format";
import { eatDateISO, formatEAT } from "@/lib/time-eat";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Payment & code-matching tick sheet",
  robots: { index: false, follow: false },
};

/**
 * A4 landlord payment & M-Pesa code-matching tick sheet.
 *
 * Deliberately printable on paper: each row carries a blank [ ] box for
 * offline pen-and-paper reconciliation, plus a synced online tick so the same
 * sheet can be reconciled on a phone when there is no printer.
 */
export default async function TickSheetPage({
  searchParams,
}: {
  searchParams: Promise<{ plotId?: string; period?: string }>;
}) {
  const { plotId = "", period = "" } = await searchParams;
  const context = await loadPortalContext().catch(() => null);
  if (!context) redirect("/login");

  const agencyId = context.session.agencyId;
  const billingPeriod = /^\d{4}-\d{2}$/.test(period) ? period : undefined;

  const plotRows = await db.select().from(plots).where(eq(plots.agencyId, agencyId));
  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  const scopedPlots = plotRows.filter((plot) => {
    if (plotId) return plot.id === plotId;
    if (context.info.role === "landlord") {
      return (
        !context.session.landlordName ||
        plot.landlordName.toLowerCase() === context.session.landlordName.toLowerCase()
      );
    }
    if (context.info.role === "caretaker") {
      return (
        !context.session.caretakerName ||
        plot.caretakerName.toLowerCase() === context.session.caretakerName.toLowerCase()
      );
    }
    return true;
  });

  if (scopedPlots.length === 0) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <p className="text-sm font-bold">No properties available for this account.</p>
        <Link href="/dashboard" className="mt-2 inline-block text-xs font-bold text-emerald-700 underline">
          Back
        </Link>
      </main>
    );
  }

  const plotIds = scopedPlots.map((plot) => plot.id);
  const rows = await db
    .select({ payment: payments, tenant: tenants, plot: plots })
    .from(payments)
    .leftJoin(tenants, eq(payments.tenantId, tenants.id))
    .leftJoin(plots, eq(payments.plotId, plots.id))
    .where(
      and(
        eq(payments.agencyId, agencyId),
        inArray(payments.plotId, plotIds),
        ne(payments.approvalStage, "voided"),
        billingPeriod ? eq(payments.billingPeriod, billingPeriod) : undefined
      )
    )
    .orderBy(payments.plotId, payments.paymentDate);

  const total = rows.reduce((sum, row) => sum + (Number(row.payment.amount) || 0), 0);
  const ticked = rows.filter((row) => row.payment.offlineTickedAt).length;

  return (
    <main className="mx-auto max-w-[297mm] bg-white px-4 py-6 text-slate-900 print:px-0 print:py-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <PrintActions />
        <div className="no-print flex flex-wrap gap-2 text-[11px] font-bold">
          <Link
            href={`/print/tick-sheet?plotId=${encodeURIComponent(plotIds[0])}${billingPeriod ? `&period=${billingPeriod}` : ""}`}
            className="rounded-lg border border-slate-300 px-2 py-1 text-slate-600"
          >
            This plot only
          </Link>
          <Link href="/dashboard" className="rounded-lg border border-slate-300 px-2 py-1 text-slate-600">
            Back to console
          </Link>
        </div>
      </div>

      <article className="printable-sheet rounded-2xl border border-slate-300 p-6">
        <header className="flex items-start justify-between gap-4 border-b-2 border-forest pb-3">
          <div>
            <p className="text-[18px] font-black tracking-tight text-forest">
              {(agency?.name || "Tick sheet").toUpperCase()}
            </p>
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">
              Landlord payment &amp; M-Pesa code-matching tick sheet
            </p>
            <p className="mt-1 text-[10px] text-slate-600">
              {billingPeriod ? formatPeriodLabel(billingPeriod) : "All periods"} ·{" "}
              {scopedPlots.length} propert{scopedPlots.length === 1 ? "y" : "ies"} · printed{" "}
              {formatEAT(new Date())} EAT
            </p>
          </div>
          <div className="text-right text-[10px]">
            <p className="font-mono text-[11px] font-bold">{eatDateISO()}</p>
            <p className="text-slate-500">
              {rows.length} rows · {formatKES(total)}
            </p>
            <p className="text-slate-500">
              {ticked}/{rows.length} synced online
            </p>
          </div>
        </header>

        <table className="mt-3 w-full border-collapse text-[9.5px]">
          <thead>
            <tr className="bg-slate-100 text-left">
              {[
                "[ ]",
                "Unit / room",
                "Tenant & phone",
                "M-Pesa code",
                "Amount",
                "Payment date/time (EAT)",
                "System entry (EAT)",
                "Status",
                "Online",
              ].map((header) => (
                <th key={header} className="border border-slate-300 px-1.5 py-1 font-black uppercase tracking-wide">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.payment.id} className="avoid-break">
                <td className="border border-slate-300 px-1.5 py-1 text-center font-mono text-[11px]">
                  [ ]
                </td>
                <td className="border border-slate-300 px-1.5 py-1">
                  {row.tenant?.unitNumber || "—"}
                  <span className="block text-[8px] text-slate-500">{row.plot?.name || ""}</span>
                </td>
                <td className="border border-slate-300 px-1.5 py-1">
                  {row.tenant?.fullName || "—"}
                  <span className="block text-[8px] text-slate-500">{row.tenant?.phone || ""}</span>
                </td>
                <td className="border border-slate-300 px-1.5 py-1 font-mono">{row.payment.mpesaCode || "—"}</td>
                <td className="border border-slate-300 px-1.5 py-1 text-right font-bold">
                  {formatKES(Number(row.payment.amount) || 0)}
                </td>
                <td className="border border-slate-300 px-1.5 py-1">{formatShortDate(row.payment.paymentDate)}</td>
                <td className="border border-slate-300 px-1.5 py-1">{formatEAT(row.payment.createdAt)}</td>
                <td className="border border-slate-300 px-1.5 py-1">
                  {row.payment.approvalStage.replace("_", " ")}
                </td>
                <td className="border border-slate-300 px-1.5 py-1">
                  <TickSheetToggle
                    paymentId={row.payment.id}
                    initialTicked={Boolean(row.payment.offlineTickedAt)}
                    initialAt={row.payment.offlineTickedAt}
                    initialBy={row.payment.offlineTickedBy}
                  />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="border border-slate-300 px-2 py-6 text-center text-slate-500">
                  No payments to reconcile for this selection.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50 font-black">
              <td className="border border-slate-300 px-1.5 py-1" colSpan={4}>
                Total
              </td>
              <td className="border border-slate-300 px-1.5 py-1 text-right">{formatKES(total)}</td>
              <td className="border border-slate-300 px-1.5 py-1" colSpan={4} />
            </tr>
          </tfoot>
        </table>

        <div className="mt-4 grid grid-cols-2 gap-6 text-[10px]">
          <div>
            <p className="font-bold">Reconciled offline by</p>
            <p className="mt-6 border-t border-slate-400 pt-1 text-slate-500">Name &amp; signature / date</p>
          </div>
          <div>
            <p className="font-bold">Verified by {agency?.name || "the agency"}</p>
            <p className="mt-6 border-t border-slate-400 pt-1 text-slate-500">Stamp &amp; signature / date</p>
          </div>
        </div>

        <footer className="mt-4 border-t border-slate-300 pt-2">
          <ComplianceFooter agency={agency} />
        </footer>
      </article>
    </main>
  );
}
