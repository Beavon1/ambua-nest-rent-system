"use client";

/** One row: month, view mode, sync state, Quick Add and Record Payment. */
import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  DoorOpen,
  Eye,
  Home,
  LogOut,
  Plus,
  ShieldCheck,
  Smartphone,
  UserCheck,
  Users,
  Wrench,
} from "lucide-react";
import { formatPeriodLabel, formatRelativeSync, shiftPeriod } from "@/lib/format";
import { clearFieldCache } from "@/lib/offline-queue";
import type { SessionInfo, ViewRole } from "@/lib/types";

export type SyncState = "synced" | "syncing" | "offline" | "error";

type Icon = React.ComponentType<{ className?: string }>;

const VIEWS: Array<{ id: ViewRole; label: string; icon: Icon }> = [
  { id: "admin", label: "Admin", icon: ShieldCheck },
  { id: "caretaker", label: "Caretaker", icon: Wrench },
  { id: "landlord", label: "Landlord", icon: Home },
  { id: "tenant", label: "Tenant", icon: UserCheck },
];
const PORTALS = [
  { href: "/portal/landlord", label: "Landlord portal" },
  { href: "/portal/caretaker", label: "Caretaker portal" },
  { href: "/portal/tenant", label: "Tenant portal" },
  { href: "/portal/workspace", label: "Other workspace" },
  { href: "/portal", label: "Portals and access codes" },
];

const barButton =
  "inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-hairline-strong bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-group";
const menuItem = "flex min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm font-medium text-slate-800 hover:bg-group";

export async function signOut(): Promise<void> {
  try {
    await clearFieldCache();
    await fetch("/api/auth/session", { method: "DELETE" });
  } catch {
    // Offline: still leave the workspace.
  }
  window.location.assign("/login");
}

function Dropdown({
  label,
  icon: ButtonIcon,
  title,
  width,
  children,
}: {
  label: string;
  icon: Icon;
  /** Read out instead of the label, which phones hide. */
  title: string;
  width: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={title}
        onClick={() => setOpen(!open)}
        className={barButton}
      >
        <ButtonIcon className="h-4 w-4 text-forest" aria-hidden />
        <span className="hidden whitespace-nowrap lg:inline">{label}</span>
        <ChevronDown className={`hidden h-3.5 w-3.5 text-slate-500 transition sm:block ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open ? (
        <div className={`absolute right-0 z-50 mt-1.5 max-h-[75dvh] overflow-y-auto rounded-xl border border-hairline bg-card py-1 shadow-xl ${width}`}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

export function DashboardTopBar({
  period,
  periods,
  onPeriod,
  session,
  viewRole,
  onViewRole,
  syncState,
  isOnline,
  lastSyncedAt,
  pendingOffline,
  onSync,
  pendingMpesa,
  onAddPlot,
  onAddTenant,
  onAddVacantUnit,
  onPasteMpesa,
  onRecordPayment,
}: {
  period: string;
  periods: string[];
  onPeriod: (period: string) => void;
  session: SessionInfo;
  viewRole: ViewRole;
  onViewRole: (role: ViewRole) => void;
  syncState: SyncState;
  isOnline: boolean;
  lastSyncedAt: string | null;
  pendingOffline: number;
  onSync: () => void;
  /** Pasted messages waiting for approval. */
  pendingMpesa: number;
  onAddPlot: () => void;
  onAddTenant: () => void;
  onAddVacantUnit: () => void;
  onPasteMpesa: () => void;
  onRecordPayment: () => void;
}) {
  const admin = viewRole === "admin";
  const view = VIEWS.find((item) => item.id === viewRole) ?? VIEWS[0];
  const quickAdd: Array<{ label: string; icon: Icon; run: () => void; count?: number }> = [
    { label: "Add plot", icon: Building2, run: onAddPlot },
    { label: "Add tenant", icon: Users, run: onAddTenant },
    { label: "Add vacant unit", icon: DoorOpen, run: onAddVacantUnit },
    { label: "Paste M-Pesa message", icon: Smartphone, run: onPasteMpesa, count: pendingMpesa },
  ];
  return (
    <header className="no-print sticky top-0 z-30 h-14 border-b border-hairline bg-white">
      <div className="flex h-full items-center gap-1.5 px-3 sm:gap-2 sm:px-6">
        <div className="flex h-10 items-center rounded-lg border border-hairline-strong bg-white">
          <button
            type="button"
            onClick={() => onPeriod(shiftPeriod(period, -1))}
            aria-label="Previous month"
            className="flex h-full w-8 items-center justify-center rounded-l-lg text-slate-600 hover:bg-group sm:w-9"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <select
            value={period}
            onChange={(event) => onPeriod(event.target.value)}
            aria-label="Month"
            className="h-full w-[7.5rem] appearance-none bg-transparent text-center text-sm font-semibold text-ellipsis text-slate-900 sm:w-36"
          >
            {(periods.includes(period) ? periods : [period, ...periods]).map((item) => (
              <option key={item} value={item}>
                {formatPeriodLabel(item)}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onPeriod(shiftPeriod(period, 1))}
            aria-label="Next month"
            className="flex h-full w-8 items-center justify-center rounded-r-lg text-slate-600 hover:bg-group sm:w-9"
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <SyncDot
            syncState={syncState}
            isOnline={isOnline}
            lastSyncedAt={lastSyncedAt}
            pending={pendingOffline}
            onSync={onSync}
          />
          <Dropdown label={admin ? "View Mode" : `${view.label} view`} icon={Eye} title={`View mode: ${view.label}`} width="w-64">
            {(close) => (
              <>
                <p className="px-3 pt-2 pb-1 text-xs font-semibold text-slate-500">See the workspace as</p>
                {VIEWS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={item.id === viewRole}
                    onClick={() => {
                      close();
                      onViewRole(item.id);
                    }}
                    className={`${menuItem} ${item.id === viewRole ? "bg-accent-soft font-semibold text-forest" : ""}`}
                  >
                    <item.icon className="h-4 w-4 text-forest" aria-hidden />
                    {item.label}
                  </button>
                ))}
                <p className="mt-1 border-t border-hairline px-3 pt-2.5 pb-1 text-xs font-semibold text-slate-500">
                  Open a portal page
                </p>
                {PORTALS.map((item) => (
                  <Link key={item.href} href={item.href} prefetch={false} className={menuItem}>
                    {item.label}
                  </Link>
                ))}
                <div className="mt-1 border-t border-hairline pt-1">
                  <p className="truncate px-3 pt-1.5 text-xs text-slate-600">
                    {session.actorName || "Agency admin"}, {session.agencyName}
                  </p>
                  <button type="button" onClick={() => void signOut()} className={`${menuItem} text-rose-700`}>
                    <LogOut className="h-4 w-4" aria-hidden />
                    Sign out
                  </button>
                </div>
              </>
            )}
          </Dropdown>
          {admin ? (
            <>
              <Dropdown label="Quick Add" icon={Plus} title="Quick Add" width="w-60">
                {(close) =>
                  quickAdd.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        close();
                        item.run();
                      }}
                      className={menuItem}
                    >
                      <item.icon className="h-4 w-4 text-forest" aria-hidden />
                      <span className="flex-1">{item.label}</span>
                      {item.count ? (
                        <span className="num rounded-full bg-arrears-soft px-1.5 text-xs font-bold text-arrears">{item.count}</span>
                      ) : null}
                    </button>
                  ))
                }
              </Dropdown>
              <button
                type="button"
                onClick={onRecordPayment}
                className="hidden h-10 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 text-sm font-semibold text-white hover:bg-emerald-800 md:inline-flex"
              >
                <Plus className="h-4 w-4" aria-hidden />
                Record Payment
              </button>
            </>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function SyncDot({
  syncState,
  isOnline,
  lastSyncedAt,
  pending,
  onSync,
}: {
  syncState: SyncState;
  isOnline: boolean;
  lastSyncedAt: string | null;
  pending: number;
  onSync: () => void;
}) {
  // Keeps "synced 2 min ago" right while the page stays open.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 15000);
    return () => clearInterval(id);
  }, []);
  const [dot, label] =
    !isOnline || syncState === "offline"
      ? ["bg-slate-400", "Offline"]
      : syncState === "error"
        ? ["bg-rose-600", "Not synced"]
        : syncState === "syncing"
          ? ["animate-pulse bg-amber-500", "Syncing"]
          : pending > 0
            ? ["bg-amber-500", "Waiting to sync"]
            : ["bg-emerald-600", "Synced"];
  const detail = [
    label,
    pending > 0 ? `${pending} ${pending === 1 ? "payment" : "payments"} saved on this device` : "",
    lastSyncedAt ? `last synced ${formatRelativeSync(lastSyncedAt).toLowerCase()}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <button
      type="button"
      onClick={onSync}
      disabled={syncState === "syncing"}
      aria-label={`${detail}. Sync now`}
      title={`${detail}. Click to sync now.`}
      className="inline-flex h-10 min-w-9 shrink-0 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium text-slate-600 enabled:hover:bg-group"
    >
      <span className={`h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden />
      <span className="hidden xl:inline">{label}</span>
      {pending > 0 ? <span className="num text-xs font-bold text-amber-800">{pending}</span> : null}
    </button>
  );
}
