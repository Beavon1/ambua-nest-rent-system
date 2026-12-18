import type { Metadata } from "next";
import Link from "next/link";
import { Building2, Layers, ShieldCheck } from "lucide-react";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { PortalShell } from "@/components/PortalShell";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import { loadPortalContext, loadPortalWorkspace } from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Workspace portal — Ambua Nest Realty",
};

export default async function WorkspacePortalPage({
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
        portalRole="workspace"
        initialCode={initialCode}
        next="/portal/workspace"
      />
    );
  }

  const { session, info } = context;

  if (info.role !== "admin") {
    return (
      <PortalAuthGate
        portalRole="workspace"
        title="Workspace switching is admin-only"
        description={`You are signed in as a ${info.role}, which is permanently scoped to this workspace. Sign in with an agency access code to open another workspace.`}
        next="/portal/workspace"
      />
    );
  }

  const workspace = await loadPortalWorkspace(session).catch(() => null);
  const agencies = workspace?.agenciesList ?? [];

  return (
    <PortalShell
      session={info}
      agencyName={workspace?.agency.name}
      agencyDisplayName="Workspace portal"
      active="workspace"
    >
      <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
            <Layers className="h-4 w-4" />
          </span>
          <div>
            <h1 className="text-sm font-extrabold text-slate-900">
              Agency &amp; workspace portals
            </h1>
            <p className="text-[11px] text-slate-500">
              Switch the active workspace for your admin session. Portals for
              landlords, caretakers and tenants are always pinned to the
              workspace their access code was issued in.
            </p>
          </div>
        </div>

        <WorkspaceSwitcher
          agencies={agencies}
          activeAgencyId={workspace?.agency.id ?? info.agencyId}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Link
          href="/portal/landlord"
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-[#064E3B]"
        >
          <p className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
            <Building2 className="h-4 w-4 text-[#064E3B]" /> Landlord portal
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            Portfolio collections, commission, remitted statements and lease
            stamping — scoped to a single landlord.
          </p>
        </Link>
        <Link
          href="/portal/caretaker"
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-[#064E3B]"
        >
          <p className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-[#064E3B]" /> Caretaker portal
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            Only the plots and rooms assigned to that caretaker — strict
            per-caretaker isolation on tenants, inspections and notes.
          </p>
        </Link>
        <Link
          href="/portal/tenant"
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-[#064E3B]"
        >
          <p className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
            <Building2 className="h-4 w-4 text-[#064E3B]" /> Tenant portal
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            A single tenant&apos;s balance, stamped receipts, notices and lease
            signing.
          </p>
        </Link>
        <Link
          href="/portal"
          className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 shadow-sm transition hover:border-[#064E3B]"
        >
          <p className="flex items-center gap-2 text-xs font-extrabold text-emerald-950">
            <ShieldCheck className="h-4 w-4 text-[#064E3B]" /> Portals &amp;
            access
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-emerald-800">
            Issue, review and revoke landlord, caretaker and tenant access
            codes.
          </p>
        </Link>
      </div>
    </PortalShell>
  );
}
