import React from "react";
import { AmbuaDashboard } from "@/components/AmbuaDashboard";
import { getWorkspacePayload } from "@/lib/workspace-server";
import type { WorkspacePayload } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let initialWorkspace: WorkspacePayload | null = null;
  try {
    initialWorkspace = await getWorkspacePayload();
  } catch (error) {
    console.error(
      "[HomePage] SSR workspace load deferred to client:",
      error instanceof Error ? error.message : error
    );
  }

  return <AmbuaDashboard initialWorkspace={initialWorkspace} />;
}
