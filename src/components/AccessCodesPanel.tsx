"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  KeyRound,
  Loader2,
  Copy,
  Check,
  Trash2,
  AlertCircle,
  Link2,
} from "lucide-react";
import type { PortalAccessCodeItem, ViewRole } from "@/lib/types";

interface AccessCodesPanelProps {
  landlords: string[];
  caretakers: string[];
  tenants: Array<{ id: string; label: string }>;
  portalPaths: Record<string, string>;
}

type MintRole = "landlord" | "caretaker" | "tenant";

export function AccessCodesPanel({
  landlords,
  caretakers,
  tenants,
  portalPaths,
}: AccessCodesPanelProps) {
  const [role, setRole] = useState<MintRole>("caretaker");
  const [landlordName, setLandlordName] = useState(landlords[0] ?? "");
  const [caretakerName, setCaretakerName] = useState(caretakers[0] ?? "");
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const [label, setLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(180);
  const [minting, setMinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mintedCode, setMintedCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [codes, setCodes] = useState<PortalAccessCodeItem[]>([]);
  const [loadingCodes, setLoadingCodes] = useState(true);

  const loadCodes = useCallback(async () => {
    // NB: no setState before the first await — that keeps React's
    // `set-state-in-effect` rule happy and avoids a cascading render.
    try {
      const res = await fetch("/api/auth/access-codes", { cache: "no-store" });
      if (!res.ok) throw new Error("Unable to load access codes");
      const json = await res.json();
      setCodes(Array.isArray(json.codes) ? json.codes : []);
    } catch {
      setCodes([]);
    } finally {
      setLoadingCodes(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCodes();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadCodes]);

  const mint = async () => {
    setMinting(true);
    setError(null);
    setMintedCode(null);
    setCopied(false);
    try {
      const res = await fetch("/api/auth/access-codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role,
          landlordName: role === "landlord" ? landlordName : "",
          caretakerName: role === "caretaker" ? caretakerName : "",
          tenantId: role === "tenant" ? tenantId : "",
          label,
          expiresInDays,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || "Unable to issue that access code");
        return;
      }
      setMintedCode(json.code);
      await loadCodes();
    } catch {
      setError("Network error while issuing the access code.");
    } finally {
      setMinting(false);
    }
  };

  const revoke = async (id: string) => {
    if (!window.confirm("Revoke this code and end every session it issued?")) {
      return;
    }
    const res = await fetch(
      `/api/auth/access-codes/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      setError(json.error || "Unable to revoke that code");
      return;
    }
    await loadCodes();
  };

  const portalPath =
    role === "landlord"
      ? portalPaths.landlord
      : role === "caretaker"
      ? portalPaths.caretaker
      : portalPaths.tenant;

  const mintedLink = mintedCode
    ? `${typeof window !== "undefined" ? window.location.origin : ""}${portalPath}?code=${encodeURIComponent(mintedCode)}`
    : "";

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <header className="mb-3 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
          <KeyRound className="h-4 w-4" />
        </span>
        <div>
          <h2 className="text-sm font-extrabold text-slate-900">
            Issue portal access codes
          </h2>
          <p className="text-[11px] text-slate-500">
            Each code unlocks exactly one landlord, caretaker or tenant scope.
            Codes are stored hashed and can be revoked at any time.
          </p>
        </div>
      </header>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Portal
          </span>
          <select
            value={role}
            onChange={(event) => setRole(event.target.value as MintRole)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-800"
          >
            <option value="caretaker">Caretaker</option>
            <option value="landlord">Landlord</option>
            <option value="tenant">Tenant</option>
          </select>
        </label>

        {role === "landlord" && (
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
              Landlord
            </span>
            <select
              value={landlordName}
              onChange={(event) => setLandlordName(event.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              {landlords.length === 0 && <option value="">No landlords yet</option>}
              {landlords.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {role === "caretaker" && (
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
              Caretaker
            </span>
            <select
              value={caretakerName}
              onChange={(event) => setCaretakerName(event.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              {caretakers.length === 0 && (
                <option value="">No caretakers assigned yet</option>
              )}
              {caretakers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {role === "tenant" && (
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
              Tenant
            </span>
            <select
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              {tenants.length === 0 && <option value="">No tenants yet</option>}
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Label (optional)
          </span>
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="e.g. Caretaker Daniel — phone handset"
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Expires in (days, 0 = never)
          </span>
          <input
            type="number"
            min={0}
            max={730}
            value={expiresInDays}
            onChange={(event) => setExpiresInDays(Number(event.target.value))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
          />
        </label>
      </div>

      {error && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] font-semibold text-rose-800">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="button"
        onClick={() => void mint()}
        disabled={minting}
        className="mt-3 flex items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-900 disabled:opacity-60"
      >
        {minting ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Issuing…
          </>
        ) : (
          <>Issue access code</>
        )}
      </button>

      {mintedCode && (
        <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
          <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">
            New {role} access code — copy it now, it is shown once
          </p>
          <p className="mt-1 font-mono text-base font-extrabold tracking-wider text-emerald-950">
            {mintedCode}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(mintedCode)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
              className="flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 ring-1 ring-emerald-200"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" /> Copy code
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(mintedLink)}
              className="flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 ring-1 ring-emerald-200"
            >
              <Link2 className="h-3.5 w-3.5" /> Copy portal link
            </button>
          </div>
          <p className="mt-1.5 break-all font-mono text-[10px] text-emerald-800">
            {mintedLink}
          </p>
        </div>
      )}

      <div className="mt-4 border-t border-slate-100 pt-3">
        <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
          Issued codes
        </h3>
        {loadingCodes ? (
          <p className="text-[11px] text-slate-500">Loading…</p>
        ) : codes.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            No portal codes issued yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {codes.map((item) => {
              const isRevoked = Boolean(item.revokedAt);
              const roleLabel = item.role as ViewRole;
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-bold text-slate-800">
                      {roleLabel === "admin"
                        ? "Agency admin"
                        : item.landlordName ||
                          item.caretakerName ||
                          item.tenantId ||
                          roleLabel}
                      <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-600">
                        {roleLabel}
                      </span>
                      {isRevoked && (
                        <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-700">
                          revoked
                        </span>
                      )}
                    </p>
                    <p className="truncate text-[10px] text-slate-500">
                      {item.label ? `${item.label} · ` : ""}
                      used {item.useCount}× ·{" "}
                      {item.expiresAt
                        ? `expires ${item.expiresAt.slice(0, 10)}`
                        : "no expiry"}
                    </p>
                  </div>
                  {roleLabel !== "admin" && !isRevoked && (
                    <button
                      type="button"
                      onClick={() => void revoke(item.id)}
                      className="flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-[10px] font-bold text-rose-700 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" /> Revoke
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
