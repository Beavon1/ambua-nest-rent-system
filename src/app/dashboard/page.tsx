import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AmbuaDashboard } from "@/components/AmbuaDashboard";
import {
  loadPortalContext,
  loadPortalWorkspace,
  portalPathForRole,
} from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agency workspace — Ambua Nest Realty",
  description: "The Ambua Nest Realty rent, commission and receipt console.",
  // Private application shell: never indexed, never cached by crawlers.
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: { index: false, follow: false, noimageindex: true },
  },
};

export default async function DashboardPage() {
  // The dashboard is the agency admin console. Identity and workspace come from
  // the session cookie — never from the URL or headers.
  const context = await loadPortalContext().catch(() => null);

  if (!context) {
    redirect("/login?next=/dashboard");
  }

  if (context.info.role !== "admin") {
    redirect(portalPathForRole(context.info.role));
  }

  let initialWorkspace = null;
  try {
    initialWorkspace = await loadPortalWorkspace(context.session);
  } catch (error) {
    console.error(
      "[DashboardPage] SSR workspace load deferred to client:",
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
