"use client";

import { clearFieldCache } from "@/lib/offline-queue";
import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Building2,
  Wrench,
  User,
  Layers,
  KeyRound,
  LogOut,
  ExternalLink,
  ChevronDown,
} from "lucide-react";
import type { SessionInfo } from "@/lib/types";

const LINKS = [
  { href: "/portal/landlord", label: "Landlord portal", icon: Building2 },
  { href: "/portal/caretaker", label: "Caretaker portal", icon: Wrench },
  { href: "/portal/tenant", label: "Tenant portal", icon: User },
  { href: "/portal/workspace", label: "Other workspace", icon: Layers },
  { href: "/portal", label: "Portals & access codes", icon: KeyRound },
] as const;

export function PortalMenu({ session }: { session: SessionInfo }) {
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await clearFieldCache();
      await fetch("/api/auth/session", { method: "DELETE" });
    } catch {
      // Ignore and still navigate away.
    }
    window.location.assign("/login");
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
      >
        <Layers className="h-3.5 w-3.5 text-emerald-700" />
        <span className="hidden sm:inline">Portals</span>
        <ChevronDown className="h-3 w-3 text-slate-400" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
        >
          <div className="border-b border-slate-100 px-3 py-2">
            <p className="truncate text-[11px] font-extrabold text-slate-900">
              {session.actorName || "Agency admin"}
            </p>
            <p className="truncate text-[10px] text-slate-500">
              {session.agencyName} · {session.scopeLabel}
            </p>
          </div>
          {LINKS.map((link) => {
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className="flex items-center justify-between gap-2 px-3 py-2 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-3.5 w-3.5 text-forest" />
                  {link.label}
                </span>
                <ExternalLink className="h-3 w-3 text-slate-300" />
              </Link>
            );
          })}
          <div className="border-t border-slate-100">
            <button
              type="button"
              role="menuitem"
              onClick={() => void signOut()}
              disabled={signingOut}
              className="flex w-full items-center gap-2 px-3 py-2 text-[11px] font-bold text-rose-700 transition hover:bg-rose-50 disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
