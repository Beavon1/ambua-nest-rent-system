"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Camera, LayoutDashboard, Menu, Plus, Users, Wallet, X } from "lucide-react";

import type { NavItem, NavSection } from "./DashboardSidebar";

const MAIN: Array<Pick<NavItem, "id" | "label" | "icon">> = [
  { id: "overview", label: "Ledger", icon: LayoutDashboard },
  { id: "payments", label: "Payments", icon: Wallet },
  { id: "tenants", label: "Tenants", icon: Users },
  { id: "inspections", label: "Inspect", icon: Camera },
];

/** Bottom bar, "Record Payment" button and the sheet with every other screen. */
export function MobileNav({
  active,
  groups,
  onSelect,
  onRecordPayment,
  children,
}: {
  active: string;
  groups: NavSection[];
  onSelect: (id: string) => void;
  onRecordPayment: () => void;
  /** Extra controls at the end of the "More" sheet. */
  children?: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const inMain = MAIN.some((item) => item.id === active);
  const waiting = groups.some((group) =>
    [...group.items, ...group.extra].some((item) => item.alert && !MAIN.some((main) => main.id === item.id))
  );
  const go = (id: string) => {
    setOpen(false);
    onSelect(id);
    window.scrollTo({ top: 0 });
  };
  const tab = (selected: boolean) =>
    `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold ${
      selected ? "text-forest" : "text-slate-500"
    }`;

  return (
    <div className="no-print md:hidden">
      {open ? (
        <div className="fixed inset-0 z-40 flex flex-col justify-end bg-slate-950/50" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More screens"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
            className="max-h-[80dvh] overflow-y-auto rounded-t-2xl bg-card px-4 pt-3 pb-24"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">More</h2>
              <button
                type="button"
                autoFocus
                aria-label="Close"
                onClick={() => setOpen(false)}
                className="tap-target inline-flex items-center justify-center rounded-lg text-slate-500"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            {groups.map((group) => {
              const items = [...group.items, ...group.extra].filter((item) => !MAIN.some((main) => main.id === item.id));
              return items.length === 0 ? null : (
                <div key={group.id} className="mt-3">
                  <h3 className="text-sm font-semibold text-slate-500">{group.label}</h3>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    {items.map((item) => {
                      const current = active === item.id;
                      const className = `flex min-h-12 items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-semibold ${
                        current ? "border-forest bg-forest text-white" : "border-hairline bg-white text-slate-800"
                      }`;
                      const content = (
                        <>
                          <item.icon className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1">{item.label}</span>
                          {item.badge ? <span className="num text-xs font-bold">{item.badge}</span> : null}
                        </>
                      );
                      return item.href ? (
                        <Link key={item.id} href={item.href} prefetch={false} className={className}>
                          {content}
                        </Link>
                      ) : (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => go(item.id)}
                          aria-current={current ? "page" : undefined}
                          className={className}
                        >
                          {content}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {children?.(() => setOpen(false))}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={onRecordPayment}
          className="fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-30 inline-flex min-h-14 items-center gap-2 rounded-full bg-emerald-700 px-5 text-sm font-bold text-white shadow-lg active:bg-emerald-800"
        >
          <Plus className="h-5 w-5" aria-hidden />
          Record Payment
        </button>
      )}
      <nav
        aria-label="Main screens"
        className="safe-bottom fixed inset-x-0 bottom-0 z-40 flex border-t border-hairline-strong bg-white"
      >
        {MAIN.map((item) => {
          const selected = !open && active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => go(item.id)}
              aria-current={selected ? "page" : undefined}
              className={tab(selected)}
            >
              <item.icon className="h-5 w-5" aria-hidden />
              {item.label}
            </button>
          );
        })}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={tab(open || !inMain)}>
          <span className="relative">
            <Menu className="h-5 w-5" aria-hidden />
            {waiting ? (
              <span className="absolute -top-0.5 -right-1.5 h-2 w-2 rounded-full bg-amber-500" aria-hidden />
            ) : null}
          </span>
          More
          {waiting ? <span className="sr-only">, something needs attention</span> : null}
        </button>
      </nav>
    </div>
  );
}
