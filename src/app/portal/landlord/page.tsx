import type { Metadata } from "next";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { PortalWorkspace } from "@/components/PortalWorkspace";
import { loadPortalContext, loadPortalWorkspace } from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Landlord portal — Ambua Nest Realty",
};

export default async function LandlordPortalPage({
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
        portalRole="landlord"
        initialCode={initialCode}
        next="/portal/landlord"
      />
    );
  }

  const { session, info } = context;

  if (info.role !== "admin" && info.role !== "landlord") {
    return (
      <PortalAuthGate
        portalRole="landlord"
        title="Landlord portal"
        description={`You are signed in as a ${info.role}. Enter a landlord access code to switch portals, or sign out from this page.`}
        next="/portal/landlord"
      />
    );
  }

  const workspace = await loadPortalWorkspace(session).catch(() => null);
  if (!workspace) {
    return (
      <PortalAuthGate
        portalRole="landlord"
        title="Landlord portal unavailable"
        description="The workspace could not be loaded right now. Please refresh in a moment."
        next="/portal/landlord"
      />
    );
  }

  return (
    <PortalWorkspace
      session={info}
      initialWorkspace={workspace}
      portalRole="landlord"
    />
  );
}
