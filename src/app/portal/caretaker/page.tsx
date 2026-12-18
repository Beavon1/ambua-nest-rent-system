import type { Metadata } from "next";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { PortalWorkspace } from "@/components/PortalWorkspace";
import { loadPortalContext, loadPortalWorkspace } from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Caretaker portal — Ambua Nest Realty",
};

export default async function CaretakerPortalPage({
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
        portalRole="caretaker"
        initialCode={initialCode}
        next="/portal/caretaker"
      />
    );
  }

  const { session, info } = context;

  if (info.role !== "admin" && info.role !== "caretaker") {
    return (
      <PortalAuthGate
        portalRole="caretaker"
        title="Caretaker portal"
        description={`You are signed in as a ${info.role}. Enter a caretaker access code to switch portals, or sign out from this page.`}
        next="/portal/caretaker"
      />
    );
  }

  const workspace = await loadPortalWorkspace(session).catch(() => null);
  if (!workspace) {
    return (
      <PortalAuthGate
        portalRole="caretaker"
        title="Caretaker portal unavailable"
        description="The workspace could not be loaded right now. Please refresh in a moment."
        next="/portal/caretaker"
      />
    );
  }

  return (
    <PortalWorkspace
      session={info}
      initialWorkspace={workspace}
      portalRole="caretaker"
    />
  );
}
