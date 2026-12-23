"use client";

import { clearFieldCache } from "@/lib/offline-queue";
import React, { useState } from "react";
import Link from "next/link";
import {
  Building2,
  Wrench,
  User,
  Layers,
  LogOut,
  ShieldCheck,
  Menu,
  X,
} from "lucide-react";
import type { SessionInfo } from "@/lib/types";
import { PoweredByCredit } from "./ComplianceFooter";

interface PortalShellProps {
  session: SessionInfo;
  agencyName?: string;
  agencyDisplayName?: string;
  active?: "landlord" | "caretaker" | "tenant" | "workspace";
  children: React.ReactNode;
}

const PORTAL_LINKS = [
  { href: "/portal/workspace", label: "Workspaces", icon: Layers, key: "workspace" },
  { href: "/portal/landlord", label: "Landlord", icon: Building2, key: "landlord" },
  { href: "/portal/caretaker", label: "Caretaker", icon: Wrench, key: "caretaker" },
  { href: "/portal/tenant", label: "Tenant", icon: User, key: "tenant" },
] as const;

export function PortalShell({
  session,
  agencyName,
  agencyDisplayName,
  active,
  children,
}: PortalShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const isAdmin = session.role === "admin";

  const signOut = async () => {
    setSigningOut(true);
    try {
      await clearFieldCache();
      await fetch("/api/auth/session", { method: "DELETE" });
    } catch {
      // Ignore network errors and still leave the page.
    }
    window.location.assign("/login");
  };

  return (
    <div className="min-h-screen bg-canvas">
      <header className="no-print sticky top-0 z-30 border-b border-forest-deep/40 bg-forest text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
              <ShieldCheck className="h-5 w-5 text-emerald-200" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-tight">
                {agencyName || "Workspace"}
              </p>
              <p className="truncate text-[11px] font-medium text-amber-200/95">
                {agencyDisplayName || session.scopeLabel}
              </p>
            </div>
          </div>

          <div className="hidden items-center gap-1 md:flex">
            {isAdmin &&
              PORTAL_LINKS.map((link) => {
                const Icon = link.icon;
                const isActive = active === link.key;
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-bold transition ${
                      isActive
                        ? "bg-white text-forest"
                        : "text-emerald-100/90 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {link.label}
                  </Link>
                );
              })}
            {isAdmin && (
              <Link
                href="/dashboard"
                className="ml-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-white/20"
              >
                Console
              </Link>
            )}
            <button
              type="button"
              onClick={() => void signOut()}
              disabled={signingOut}
              className="ml-1 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-emerald-100/90 transition hover:bg-rose-500/20 hover:text-white disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>

          <button
            type="button"
            aria-label="Toggle portal menu"
            onClick={() => setMenuOpen((prev) => !prev)}
            className="tap-target rounded-lg p-2 text-emerald-100 hover:bg-white/10 md:hidden"
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {menuOpen && (
          <div className="border-t border-white/10 px-4 py-2 md:hidden">
            <div className="grid grid-cols-2 gap-1.5">
              {isAdmin &&
                PORTAL_LINKS.map((link) => {
                  const Icon = link.icon;
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      onClick={() => setMenuOpen(false)}
                      className="tap-target flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-2 text-[11px] font-bold text-white"
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {link.label}
                    </Link>
                  );
                })}
              {isAdmin && (
                <Link
                  href="/dashboard"
                  className="flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-2 text-[11px] font-bold text-forest"
                >
                  Console
                </Link>
              )}
              <button
                type="button"
                onClick={() => void signOut()}
                className="tap-target flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-2.5 py-2 text-[11px] font-bold text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="mx-auto max-w-7xl px-3 py-4 sm:px-4">{children}</div>

      {/* Locked platform credit: subtle, non-editable, links to the landing page. */}
      <footer className="no-print border-t border-hairline px-4 py-3 text-center">
        <PoweredByCredit />
      </footer>
    </div>
  );
}
