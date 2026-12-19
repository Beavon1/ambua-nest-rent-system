import type { Metadata } from "next";
import Link from "next/link";
import {
  buildPortalPayload,
  resolvePortalLink,
  touchPortalLink,
} from "@/lib/portal-link-server";
import { PortalTokenWorkspace } from "@/components/PortalTokenWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Landlord portal",
  robots: { index: false, follow: false },
};

/** Tokenized landlord portal: collections vs arrears, water, notices, statements. */
export default async function LandlordTokenPortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const resolved = await resolvePortalLink(token).catch(() => null);

  if (!resolved || !resolved.ok) {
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

  if (resolved.value.role !== "landlord") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-slate-900">This is a caretaker link</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            Open the caretaker portal with this link instead.
          </p>
          <Link
            href={`/portal/caretaker/${encodeURIComponent(token)}`}
            className="mt-4 inline-block rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white"
          >
            Open caretaker portal
          </Link>
        </div>
      </main>
    );
  }

  const payload = await buildPortalPayload(resolved.value);
  await touchPortalLink(resolved.value.link.id);

  return (
    <main className="min-h-screen bg-slate-50">
      <PortalTokenWorkspace token={token} initial={payload} />
    </main>
  );
}
