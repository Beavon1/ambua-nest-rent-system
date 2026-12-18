import type { Metadata } from "next";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { PortalWorkspace } from "@/components/PortalWorkspace";
import { loadPortalContext, loadPortalWorkspace } from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Tenant portal — Ambua Nest Realty",
};

export default async function TenantPortalPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  const params = await searchParams;
  const initialCode =
    typeof params?.code === "string" ? params.code : undefined;

  const context = await loadPortalContext().catch(() => null);

  if (!context) {
    return (
      <PortalAuthGate
        portalRole="tenant"
        initialCode={initialCode}
        next="/portal/tenant"
      />
    );
  }

  const { session, info } = context;

  if (info.role !== "admin" && info.role !== "tenant") {
    return (
      <PortalAuthGate
        portalRole="tenant"
        title="Tenant portal"
        description={`You are signed in as a ${info.role}. Enter a tenant access code to switch portals, or sign out from this page.`}
        next="/portal/tenant"
      />
    );
  }

  const workspace = await loadPortalWorkspace(session).catch(() => null);
  if (!workspace || workspace.tenants.length === 0) {
    return (
      <PortalAuthGate
        portalRole="tenant"
        title="Tenant portal unavailable"
        description="No tenancy is linked to this session yet. Ask your agency to issue a fresh tenant portal link."
        next="/portal/tenant"
      />
    );
  }

  return (
    <PortalWorkspace
      session={info}
      initialWorkspace={workspace}
      portalRole="tenant"
    />
  );
}
