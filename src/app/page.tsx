import React from "react";
import { redirect } from "next/navigation";
import { AmbuaDashboard } from "@/components/AmbuaDashboard";
import {
  loadPortalContext,
  loadPortalWorkspace,
  portalPathForRole,
} from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  // The dashboard is the agency admin console. Identity and workspace come from
  // the session cookie — never from the URL or headers.
  const context = await loadPortalContext().catch(() => null);

  if (!context) {
    redirect("/login");
  }

  if (context.info.role !== "admin") {
    redirect(portalPathForRole(context.info.role));
  }

  let initialWorkspace = null;
  try {
    initialWorkspace = await loadPortalWorkspace(context.session);
  } catch (error) {
    console.error(
      "[HomePage] SSR workspace load deferred to client:",
      error instanceof Error ? error.message : error
    );
  }

  return (
    <AmbuaDashboard
      initialWorkspace={initialWorkspace}
      session={context.info}
    />
  );
}
