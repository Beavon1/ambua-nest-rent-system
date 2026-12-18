import type { Metadata } from "next";
import { redirect } from "next/navigation";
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
    <PortalAuthGate
      portalRole="admin"
      title="Sign in to Ambua Nest"
      description="Enter your agency access code to open the management console. Landlords, caretakers and tenants should use the portal link their agency sent them."
      next={next}
    />
  );
}
