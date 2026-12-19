import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { loadPortalContext, portalPathForRole } from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in — Ambua Nest Realty",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const context = await loadPortalContext().catch(() => null);

  if (context) {
    redirect(portalPathForRole(context.session.role));
  }

  const params = await searchParams;
  const rawNext = params?.next ?? "";
  // Only allow same-origin relative redirects.
  const next =
    rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : undefined;

  return (
    <>
      <PortalAuthGate
        portalRole="admin"
        title="Sign in to Ambua Nest"
        description="Enter your agency access code to open the management console. Landlords, caretakers and tenants should use the portal link their agency sent them."
        next={next}
      />
      <div className="fixed inset-x-0 bottom-3 z-10 text-center text-[11px] text-slate-500">
        <p>
          Agency owner?{" "}
          <Link href="/agency-login" className="font-bold text-[#064E3B] underline">
            Sign in with email
          </Link>{" "}
          ·{" "}
          <Link href="/onboarding" className="font-bold text-[#064E3B] underline">
            Start a 30-day free trial
          </Link>
        </p>
        <p className="mt-0.5 text-[9.5px] text-slate-400">
          Ambua Nest Realty · Reg BN-P7SEBWY7 · KRA PIN A017460595Z · +254 722 712 935
        </p>
      </div>
    </>
  );
}
