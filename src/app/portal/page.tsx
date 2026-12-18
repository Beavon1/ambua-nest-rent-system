import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Building2, KeyRound, Users, Wrench } from "lucide-react";
import { PortalAuthGate } from "@/components/PortalAuthGate";
import { PortalShell } from "@/components/PortalShell";
import { AccessCodesPanel } from "@/components/AccessCodesPanel";
import {
  loadPortalContext,
  loadPortalWorkspace,
  portalPathForRole,
} from "@/lib/portal-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Portals & access — Ambua Nest Realty",
};

export default async function PortalHubPage() {
  const context = await loadPortalContext().catch(() => null);

  if (!context) {
    return <PortalAuthGate portalRole="workspace" next="/portal" />;
  }

  const { session, info } = context;
  if (info.role !== "admin") {
    redirect(portalPathForRole(info.role));
  }

  const workspace = await loadPortalWorkspace(session).catch(() => null);

  const landlords = Array.from(
    new Set(
      (workspace?.plots ?? []).map((plot) => plot.landlordName.trim()).filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const caretakers = Array.from(
    new Set(
      (workspace?.plots ?? []).map((plot) => plot.caretakerName.trim()).filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const tenants = (workspace?.tenants ?? [])
    .map((tenant) => ({
      id: tenant.id,
      label: `${tenant.fullName} — ${tenant.plotName} · ${tenant.unitNumber}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <PortalShell
      session={info}
      agencyName={workspace?.agency.name}
      agencyDisplayName="Portals & access"
      active="workspace"
    >
      <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h1 className="text-sm font-extrabold text-slate-900">
          Standalone portals
        </h1>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          Each portal has its own URL, its own session and its own scope. Share
          the link together with the access code — the code decides exactly what
          that person can see, and revoking the code ends their session
          immediately.
        </p>

        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Link
            href="/portal/landlord"
            className="rounded-xl border border-slate-200 p-3 transition hover:border-[#064E3B]"
          >
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <Building2 className="h-3.5 w-3.5 text-[#064E3B]" /> Landlord
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
              /portal/landlord
            </p>
          </Link>
          <Link
            href="/portal/caretaker"
            className="rounded-xl border border-slate-200 p-3 transition hover:border-[#064E3B]"
          >
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <Wrench className="h-3.5 w-3.5 text-[#064E3B]" /> Caretaker
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
              /portal/caretaker
            </p>
          </Link>
          <Link
            href="/portal/tenant"
            className="rounded-xl border border-slate-200 p-3 transition hover:border-[#064E3B]"
          >
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <Users className="h-3.5 w-3.5 text-[#064E3B]" /> Tenant
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
              /portal/tenant
            </p>
          </Link>
          <Link
            href="/portal/workspace"
            className="rounded-xl border border-slate-200 p-3 transition hover:border-[#064E3B]"
          >
            <p className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <KeyRound className="h-3.5 w-3.5 text-[#064E3B]" /> Workspaces
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
              /portal/workspace
            </p>
          </Link>
        </div>
      </div>

      <AccessCodesPanel
        landlords={landlords}
        caretakers={caretakers}
        tenants={tenants}
        portalPaths={{
          landlord: "/portal/landlord",
          caretaker: "/portal/caretaker",
          tenant: "/portal/tenant",
        }}
      />
    </PortalShell>
  );
}
