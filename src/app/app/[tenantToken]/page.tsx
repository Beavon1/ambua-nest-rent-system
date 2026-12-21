import type { Metadata } from "next";
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, plots, tenants } from "@/db/schema";
import { verifyAccessCode } from "@/lib/access-codes";
import { resolvePortalLink } from "@/lib/portal-link-server";
import { PwaInstallButton } from "@/components/PwaInstallButton";
import { Download, ExternalLink, Smartphone } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your portal & app — Ambua Nest Realty",
  description:
    "Open your personal tenant portal or download the Ambua Nest Realty Android app.",
  // The URL carries a personal access code — never let it be indexed.
  robots: { index: false, follow: false },
};

const APK_URL = process.env.NEXT_PUBLIC_ANDROID_APK_URL?.trim() ?? "";

function InvalidLink({ message }: { message: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/ambua-nest-realty-logo.png"
          alt="Ambua Nest Realty"
          className="mx-auto mb-4 h-16 w-auto"
        />
        <p className="text-sm font-extrabold text-slate-900">Link not valid</p>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{message}</p>
        <p className="mt-3 text-[11px] text-slate-400">
          Ask the agency that sent you this link for a fresh one.
        </p>
        <Link
          href="/login"
          className="mt-4 inline-block rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white"
        >
          Portal sign-in
        </Link>
      </div>
    </main>
  );
}

/**
 * Public tenant app-access page (`/app/<token>`).
 *
 * Accepts BOTH credential shapes tenants actually receive:
 *   • a long portal token (`/portal/tenant/<token>` links) — opens the
 *     tokenized tenant portal directly; and
 *   • a tenant access code (`ANR-XXXX-XXXX`) — opens the one-click session
 *     portal (`/portal/tenant?code=…`).
 * Either way the tenant can open the web portal immediately or download the
 * Android app, with a PWA install prompt for tenants who prefer the browser.
 */
export default async function TenantAppAccessPage({
  params,
}: {
  params: Promise<{ tenantToken: string }>;
}) {
  const { tenantToken } = await params;
  const rawToken = (tenantToken ?? "").trim();
  if (!rawToken || rawToken.length > 120) {
    return (
      <InvalidLink message="This app link is not valid." />
    );
  }

  // Long portal tokens resolve server-side to a bound tenancy; short access
  // codes fall through to the code verifier. Neither trusts the client.
  const portalResolved = await resolvePortalLink(rawToken).catch(() => null);
  const scope = await verifyAccessCode(rawToken).catch(() => null);
  const directTenantId =
    portalResolved && portalResolved.ok && portalResolved.value.role === "tenant"
      ? portalResolved.value.tenantId
      : "";
  const directAgencyId =
    portalResolved && portalResolved.ok && portalResolved.value.role === "tenant"
      ? portalResolved.value.link.agencyId
      : "";
  if (!directTenantId && (!scope || scope.role !== "tenant" || !scope.tenantId)) {
    return (
      <InvalidLink message="This app link was not found, has expired, or has been revoked." />
    );
  }
  const tenantId = directTenantId || scope!.tenantId;
  const agencyId = directAgencyId || scope!.agencyId;

  const [row] = await db
    .select({
      fullName: tenants.fullName,
      unitNumber: tenants.unitNumber,
      status: tenants.status,
      plotName: plots.name,
      agencyName: agencies.name,
      agencyDisplayName: agencies.displayName,
    })
    .from(tenants)
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .innerJoin(agencies, eq(agencies.id, plots.agencyId))
    .where(
      and(eq(tenants.id, tenantId), eq(plots.agencyId, agencyId))
    )
    .limit(1);

  if (!row) {
    return (
      <InvalidLink message="This tenancy is no longer on record. Ask the agency for a new link." />
    );
  }

  const firstName = row.fullName.split(/\s+/)[0] || "there";
  const agency = row.agencyDisplayName || row.agencyName || "your agency";
  const portalHref = directTenantId
    ? `/portal/tenant/${encodeURIComponent(rawToken)}`
    : `/portal/tenant?code=${encodeURIComponent(rawToken)}`;
  const apkHref = APK_URL || "/download";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl">
        <div className="bg-[#064E3B] px-6 pt-6 pb-5 text-center text-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/ambua-nest-realty-logo.png"
            alt="Ambua Nest Realty"
            className="mx-auto mb-3 h-16 w-auto"
          />
          <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-200">
            {agency}
          </p>
          <h1 className="mt-1 text-xl font-black leading-tight">
            Hi {firstName}, your portal is ready
          </h1>
          <p className="mt-1 text-xs text-emerald-100/90">
            Unit {row.unitNumber} · {row.plotName}
          </p>
        </div>

        <div className="space-y-3 p-5">
          <a
            href={portalHref}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-4 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#047857]"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            Open My Web Portal
          </a>

          <a
            href={apkHref}
            download={APK_URL ? true : undefined}
            rel="nofollow"
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-amber-600"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Download Android App (.apk)
          </a>

          <PwaInstallButton className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-extrabold text-[#064E3B] shadow-sm transition hover:bg-emerald-50" />

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-700">
              <Smartphone className="h-3.5 w-3.5 text-[#064E3B]" aria-hidden="true" />
              Install as an app (PWA)
            </p>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-slate-600">
              <li>
                <strong className="text-slate-800">Android:</strong> open this page in
                Chrome, tap the ⋮ menu, then <em>Add to Home screen</em> →{" "}
                <em>Install</em>.
              </li>
              <li>
                <strong className="text-slate-800">iPhone / iPad:</strong> tap the Share
                icon in Safari, then <em>Add to Home Screen</em>.
              </li>
              <li>
                The app opens full-screen and keeps your rent balance, receipts and
                water bills one tap away.
              </li>
            </ul>
          </div>

          <p className="text-center text-[10px] leading-relaxed text-slate-400">
            This link is personal to you — please keep it private.
            <br />
            Powered by Ambua Nest Realty
          </p>
        </div>
      </div>
    </main>
  );
}
