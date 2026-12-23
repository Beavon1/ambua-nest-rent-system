"use client";

/** Desktop navigation: a 240px sidebar that folds to a 64px icon rail. */
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, MoreHorizontal, PanelLeftClose, PanelLeftOpen } from "lucide-react";

type Icon = React.ComponentType<{ className?: string }>;

export interface NavItem {
  id: string;
  label: string;
  icon: Icon;
  badge?: number;
  /** The count is work waiting for someone, not just a total. */
  alert?: boolean;
  /** A page of its own instead of a dashboard screen. */
  href?: string;
}

export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
  /** Less used screens, folded behind "More". */
  extra: NavItem[];
}

const STORAGE_KEY = "ambua-nest-sidebar-v1";
interface Saved {
  rail: boolean;
  closed: string[];
  more: string[];
}
const DEFAULTS: Saved = { rail: false, closed: [], more: [] };

function useSidebarState(): [Saved, (change: Partial<Saved>) => void] {
  const [state, setState] = useState<Saved>(DEFAULTS);
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Saved> | null;
        // Small laptops and tablets start with the rail, so the ledger has room.
        setState({ ...DEFAULTS, rail: window.innerWidth < 1024, ...saved });
      } catch {
        // Private browsing: the defaults still work.
      }
    });
  }, []);
  const update = (change: Partial<Saved>) => {
    const next = { ...state, ...change };
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Not remembered, but it still applies to this visit.
    }
  };
  return [state, update];
}

const toggled = (list: string[], id: string) =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

export function DashboardSidebar({
  sections,
  active,
  onSelect,
  header,
  footer,
  railFooter,
  children,
}: {
  /** Empty while another role's view is shown. */
  sections: NavSection[];
  active: string;
  onSelect: (id: string) => void;
  header: (rail: boolean) => React.ReactNode;
  footer: React.ReactNode;
  railFooter?: React.ReactNode;
  /** Shown instead of the links while another role's view is open. */
  children?: React.ReactNode;
}) {
  const [{ rail, closed, more }, update] = useSidebarState();
  // Fixed to the window, because the scrolling list would clip it.
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  const tipProps = (label: string) =>
    rail
      ? {
          onMouseEnter: (event: React.MouseEvent<HTMLElement>) => showTip(event.currentTarget, label),
          onFocus: (event: React.FocusEvent<HTMLElement>) => showTip(event.currentTarget, label),
          onMouseLeave: () => setTip(null),
          onBlur: () => setTip(null),
        }
      : {};
  const showTip = (element: HTMLElement, label: string) => {
    const box = element.getBoundingClientRect();
    setTip({ label, top: box.top + box.height / 2 });
  };

  const renderItem = (item: NavItem) => {
    const current = !item.href && active === item.id;
    const className = `relative flex min-h-9 w-full items-center rounded-lg text-left text-[13px] font-semibold transition ${
      rail ? "justify-center px-0" : "gap-2.5 px-3"
    } ${current ? "bg-white/15 text-white" : "text-emerald-100/90 hover:bg-white/10 hover:text-white"}`;
    const content = (
      <>
        <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
        {rail ? (
          item.alert ? (
            <span className="absolute top-1.5 right-2.5 h-2 w-2 rounded-full bg-amber-400" aria-hidden />
          ) : null
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.badge ? (
              <span
                className={`num shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
                  item.alert ? "bg-amber-400 text-forest-deep" : "bg-white/15"
                }`}
              >
                {item.badge}
              </span>
            ) : null}
          </>
        )}
      </>
    );
    const label = item.badge ? `${item.label} (${item.badge})` : item.label;
    return item.href ? (
      <Link key={item.id} href={item.href} prefetch={false} aria-label={label} className={className} {...tipProps(label)}>
        {content}
      </Link>
    ) : (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelect(item.id)}
        aria-current={current ? "page" : undefined}
        aria-label={label}
        className={className}
        {...tipProps(label)}
      >
        {content}
      </button>
    );
  };

  return (
    <aside
      className={`no-print sticky top-0 z-40 hidden h-dvh shrink-0 flex-col bg-forest text-white transition-[width] duration-150 md:flex ${
        rail ? "w-16" : "w-60"
      }`}
    >
      <div className={`border-b border-white/10 ${rail ? "px-2 py-3" : "px-3 py-3"}`}>{header(rail)}</div>

      {sections.length === 0 ? (
        <div className="flex-1 overflow-y-auto">{rail ? null : children}</div>
      ) : (
        <nav aria-label="Main navigation" className={`no-scrollbar flex-1 overflow-y-auto py-2 ${rail ? "px-2" : "px-3"}`}>
          {sections.map((section, index) => {
            const inExtra = section.extra.some((item) => item.id === active);
            const holdsActive = inExtra || section.items.some((item) => item.id === active);
            const open = rail || !closed.includes(section.id);
            const extraAlert = section.extra.some((item) => item.alert);
            const showMore = !rail && (more.includes(section.id) || inExtra);
            return (
              <div key={section.id} className={rail && index > 0 ? "mt-2 border-t border-white/15 pt-2" : "mb-1"}>
                {rail ? null : (
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => update({ closed: toggled(closed, section.id) })}
                    className="nav-section-label flex w-full items-center justify-between gap-2 rounded-lg hover:text-white"
                  >
                    <span>
                      {section.label}
                      {!open && holdsActive ? <span className="sr-only"> (current screen is here)</span> : null}
                    </span>
                    <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "" : "-rotate-90"}`} aria-hidden />
                  </button>
                )}
                {open ? (
                  <div className="space-y-0.5">
                    {section.items.map(renderItem)}
                    {showMore ? section.extra.map(renderItem) : null}
                    {section.extra.length === 0 ? null : rail ? (
                      <button
                        type="button"
                        aria-label={`More in ${section.label}`}
                        onClick={() => {
                          setTip(null);
                          update({
                            rail: false,
                            closed: closed.filter((id) => id !== section.id),
                            more: [...new Set([...more, section.id])],
                          });
                        }}
                        className={`relative flex min-h-9 w-full items-center justify-center rounded-lg hover:bg-white/10 hover:text-white ${
                          inExtra ? "bg-white/15 text-white" : "text-emerald-100/70"
                        }`}
                        {...tipProps(`More in ${section.label}`)}
                      >
                        <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden />
                        {extraAlert ? (
                          <span className="absolute top-1.5 right-2.5 h-2 w-2 rounded-full bg-amber-400" aria-hidden />
                        ) : null}
                      </button>
                    ) : inExtra ? null : (
                      <button
                        type="button"
                        aria-expanded={showMore}
                        onClick={() => update({ more: toggled(more, section.id) })}
                        className="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-xs font-semibold text-emerald-100/70 hover:bg-white/10 hover:text-white"
                      >
                        <MoreHorizontal className="h-4 w-4" aria-hidden />
                        {showMore ? "Show less" : `${section.extra.length} more`}
                        {extraAlert && !showMore ? (
                          <span className="h-2 w-2 rounded-full bg-amber-400">
                            <span className="sr-only">Needs attention</span>
                          </span>
                        ) : null}
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </nav>
      )}

      <div className={`border-t border-white/10 ${rail ? "p-2" : "p-3"}`}>
        {rail ? railFooter : footer}
        <button
          type="button"
          onClick={() => {
            setTip(null);
            update({ rail: !rail });
          }}
          aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
          className={`flex min-h-10 w-full items-center rounded-lg text-xs font-semibold text-emerald-100/90 hover:bg-white/10 hover:text-white ${
            rail ? "justify-center" : "gap-2.5 px-3"
          }`}
          {...tipProps("Expand sidebar")}
        >
          {rail ? <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden /> : <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden />}
          {rail ? null : "Collapse"}
        </button>
      </div>

      {rail && tip ? (
        <span
          role="tooltip"
          style={{ top: tip.top }}
          className="pointer-events-none fixed left-[72px] z-50 -translate-y-1/2 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white shadow-lg"
        >
          {tip.label}
        </span>
      ) : null}
    </aside>
  );
}
