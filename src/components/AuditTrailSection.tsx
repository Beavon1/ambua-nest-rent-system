"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, History, RefreshCw, Search } from "lucide-react";

interface AuditItem {
  id: string;
  actorRole: string;
  actorName: string;
  actorPortal: string;
  actorScope: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  before: string;
  after: string;
  createdAt: string;
}

const PORTAL_OPTIONS = [
  { value: "", label: "Any portal" },
  { value: "admin", label: "Admin" },
  { value: "landlord", label: "Landlord" },
  { value: "caretaker", label: "Caretaker" },
  { value: "tenant", label: "Tenant" },
  { value: "system", label: "System" },
];

export default function AuditTrailSection({
  onToast,
}: {
  onToast: (type: "success" | "error" | "info", message: string) => void;
}) {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [portal, setPortal] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string>("");

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (portal) params.set("actorPortal", portal);
      if (query.trim()) params.set("q", query.trim());
      const response = await fetch(`/api/audit-logs?${params.toString()}`, {
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) {
        onToast("error", "Only agency admins can read the audit trail.");
        setItems([]);
        return;
      }
      if (!response.ok) throw new Error("failed");
      const data = (await response.json()) as { items: AuditItem[] };
      setItems(data.items ?? []);
    } catch {
      onToast("error", "Could not load the audit trail.");
    } finally {
      setLoading(false);
    }
  }, [portal, query, onToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portal]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-slate-900 p-2 text-white">
              <History className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">Audit trail</h2>
              <p className="mt-0.5 max-w-2xl text-xs text-slate-500">
                Access-code changes, manual ledger edits, M-Pesa approvals,
                commission and status changes — with the acting portal, scope and
                a concise before/after snapshot.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a
              href="/api/audit-logs?format=csv"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV
            </a>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void load();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={portal}
            onChange={(e) => {
              setLoading(true);
              setPortal(e.target.value);
            }}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            aria-label="Filter by portal"
          >
            {PORTAL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void load();
              }}
              placeholder="Search action, actor or target ID…"
              className="w-full rounded-lg border border-slate-300 pl-8 pr-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void load();
            }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Apply
          </button>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading audit entries…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No audit entries match these filters yet.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <ul className="divide-y divide-slate-100">
            {items.map((item) => {
              const open = expanded === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded(open ? "" : item.id)}
                    className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50"
                  >
                    <span className="mt-0.5 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600">
                      {item.actorPortal || item.actorRole}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-slate-800">
                        {item.summary}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">
                        {item.actorName} · {item.action} · {item.entityType}
                        {item.entityId ? ` ${item.entityId.slice(0, 14)}` : ""} ·{" "}
                        {new Date(item.createdAt).toLocaleString("en-KE")}
                      </span>
                      {open && (
                        <span className="mt-2 block space-y-1 rounded-lg bg-slate-50 p-2 font-mono text-[10px] text-slate-600">
                          {item.actorScope && (
                            <span className="block">scope: {item.actorScope}</span>
                          )}
                          {item.before && (
                            <span className="block break-all">before: {item.before}</span>
                          )}
                          {item.after && (
                            <span className="block break-all">after: {item.after}</span>
                          )}
                          {!item.before && !item.after && (
                            <span className="block">no field snapshot</span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
