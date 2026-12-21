import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import {
  PORTAL_FAIL_LIMIT,
  PORTAL_FAIL_WINDOW_MS,
  buildPortalPayload,
  resolvePortalLink,
  touchPortalLink,
} from "@/lib/portal-link-server";
import { portalPathForRole } from "@/lib/portal-links";
import {
  checkFailureRateLimit,
  recordRateLimitFailure,
} from "@/lib/rate-limit";
import { TenantTokenPortal } from "@/components/TenantTokenPortal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Tenant portal",
  robots: { index: false, follow: false },
};

/** Tokenized tenant portal: strictly scoped to one active tenancy. */
export default async function TenantTokenPortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const hdrs = await headers();
  const forwarded = hdrs.get("x-forwarded-for");
  const ip =
    (forwarded ? forwarded.split(",")[0]?.trim() : "") ||
    hdrs.get("x-real-ip")?.trim() ||
    "unknown";

  const failGate = checkFailureRateLimit({
    key: "portal-token",
    identity: ip,
    limit: PORTAL_FAIL_LIMIT,
    windowMs: PORTAL_FAIL_WINDOW_MS,
  });

  if (!failGate.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">Too many attempts</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            Please wait a few minutes before trying this portal link again.
          </p>
        </div>
      </main>
    );
  }

  const resolved = await resolvePortalLink(token).catch(() => null);

  if (!resolved || !resolved.ok) {
    recordRateLimitFailure({
      key: "portal-token",
      identity: ip,
      windowMs: PORTAL_FAIL_WINDOW_MS,
    });
    const message =
      resolved && !resolved.ok
        ? resolved.error
        : "This portal could not be opened right now. Please try again shortly.";
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">Portal unavailable</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{message}</p>
          <p className="mt-3 text-[11px] text-slate-400">
            Ask the agency that sent you this link for a fresh one.
          </p>
          <p className="powered-by mt-1 text-[10px] font-semibold text-slate-400">
            Powered by Ambua Nest Realty
          </p>
          <Link
            href="/login"
            className="mt-4 inline-block rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white"
          >
            Portal sign-in
          </Link>
        </div>
      </main>
    );
  }

  if (resolved.value.role !== "tenant") {
    const correctBase = portalPathForRole(resolved.value.role);
    const label =
      resolved.value.role === "landlord" ? "landlord portal" : "caretaker portal";
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">
            This is a {resolved.value.role} link
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            Open the {label} with this link instead.
          </p>
          <Link
            href={`${correctBase}/${encodeURIComponent(token)}`}
            className="mt-4 inline-block rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white"
          >
            Open {label}
          </Link>
        </div>
      </main>
    );
  }

  const payload = await buildPortalPayload(resolved.value);
  await touchPortalLink(resolved.value.link.id);

  return (
    <main className="min-h-screen bg-slate-50">
      <TenantTokenPortal token={token} initial={payload} />
    </main>
  );
}
