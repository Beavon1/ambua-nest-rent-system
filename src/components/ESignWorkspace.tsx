"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ClipboardCopy,
  FileSignature,
  FileText,
  Loader2,
  PenLine,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import {
  ESIGN_DOC_TYPES,
  ESIGN_STATUSES,
  docTypeLabel,
  partyLabel,
  statusLabel,
  type EsignDocType,
  type EsignParty,
  type EsignStatus,
} from "@/lib/esign-types";
import { EMPTY_SIGNATURE_VALUE, SignaturePad, type SignatureValue } from "./SignaturePad";
import { DigitalStamp } from "./DigitalStamp";
import { parseStampJson } from "@/lib/signature-types";

/**
 * Agreements register + e-signing console.
 *
 * Draft a document from a plot (and tenant, for a tenancy agreement), issue it
 * to get one tokenized signing link per party, sign the agency side here, print
 * the A4 copy, and inspect the immutable audit trail. Once executed the document
 * is locked — changing anything means voiding and re-issuing.
 */

interface DocumentRow {
  id: string;
  docType: EsignDocType;
  reference: string;
  title: string;
  plotId: string;
  plotName: string;
  tenantId: string;
  landlordName: string;
  status: EsignStatus;
  version: number;
  documentHash: string;
  issuedAt: string;
  executedAt: string;
  voidedAt: string;
  voidReason: string;
  locked: boolean;
  createdAt: string;
  signedParties: EsignParty[];
  pendingParties: EsignParty[];
}

interface SignatureRow {
  id: string;
  party: EsignParty;
  signerName: string;
  signerRole: string;
  signatureKind: string;
  signatureSnapshot: string;
  stampSnapshotJson: string;
  documentHash: string;
  signatureHash: string;
  ip: string;
  userAgent: string;
  createdAt: string;
}

interface PlotOption {
  id: string;
  name: string;
  landlordName: string;
}

interface TenantOption {
  id: string;
  fullName: string;
  unitNumber: string;
  plotId: string;
}

interface LinkRow {
  party: EsignParty;
  token: string;
  url: string;
  name?: string;
  phone?: string;
  expiresAt?: string;
}

const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const labelClass = "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100";

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-600",
  pending_agency: "bg-amber-100 text-amber-900",
  pending_landlord: "bg-amber-100 text-amber-900",
  pending_tenant: "bg-amber-100 text-amber-900",
  executed: "bg-emerald-100 text-emerald-800",
  voided: "bg-rose-100 text-rose-800",
};

export function ESignWorkspace({ onToast }: { onToast?: (type: "success" | "error" | "info", text: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [plots, setPlots] = useState<PlotOption[]>([]);
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [canDraft, setCanDraft] = useState(false);

  const [draft, setDraft] = useState({
    docType: "tenancy" as EsignDocType,
    plotId: "",
    tenantId: "",
  });
  const [filter, setFilter] = useState("");

  const [openId, setOpenId] = useState("");
  const [detail, setDetail] = useState<{
    document: { id: string; reference: string; status: string; documentHash: string; locked: boolean };
    signatures: SignatureRow[];
    tokens: Array<{ party: string; tail: string; expiresAt: string; usedAt: string; revokedAt: string }>;
    pendingParties: EsignParty[];
    hashValid: boolean;
  } | null>(null);
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [signature, setSignature] = useState<SignatureValue>(EMPTY_SIGNATURE_VALUE);
  const [agencySignerName, setAgencySignerName] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/esign", { cache: "no-store" });
      const data = (await res.json()) as {
        documents?: DocumentRow[];
        plots?: PlotOption[];
        tenants?: TenantOption[];
        canDraft?: boolean;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to load agreements");
      setDocuments(data.documents ?? []);
      setPlots(data.plots ?? []);
      setTenants(data.tenants ?? []);
      setCanDraft(Boolean(data.canDraft));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load agreements");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const loadDetail = useCallback(async (id: string) => {
    setOpenId(id);
    setDetail(null);
    setLinks([]);
    try {
      const res = await fetch(`/api/esign/${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load the agreement");
      setDetail(data);
      const agencySignature = (data.signatures as SignatureRow[]).find((row) => row.party === "agency");
      if (agencySignature) setAgencySignerName(agencySignature.signerName);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load the agreement");
    }
  }, []);

  const act = async (id: string, body: Record<string, unknown>, label: string) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/esign/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "That action failed");
      if (Array.isArray(data.links)) setLinks(data.links as LinkRow[]);
      setNotice(data.message ?? "Done.");
      onToast?.("success", data.message ?? "Done.");
      await load();
      if (openId) await loadDetail(openId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "That action failed";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy("");
    }
  };

  const create = async () => {
    if (!draft.plotId) {
      setError("Choose a plot first.");
      return;
    }
    if (draft.docType === "tenancy" && !draft.tenantId) {
      setError("Choose the tenant for the tenancy agreement.");
      return;
    }
    setBusy("create");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/esign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", ...draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to draft the agreement");
      setNotice(`${data.document.reference} drafted. Issue it to create the signing links.`);
      onToast?.("success", `${data.document.reference} drafted.`);
      await load();
      await loadDetail(data.document.id);
      setDraft((prev) => ({ ...prev, tenantId: "" }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to draft the agreement";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy("");
    }
  };

  const signAgency = async () => {
    if (!openId) return;
    await act(
      openId,
      {
        action: "sign",
        signerName: agencySignerName,
        signatureDataUrl: signature.signatureUrl,
        typedSignature: signature.typedSignature,
      },
      "sign"
    );
    setSignature(EMPTY_SIGNATURE_VALUE);
  };

  const voidDocument = async (id: string) => {
    const reason = window.prompt("Why is this agreement being voided? (shown in the audit trail)");
    if (!reason || reason.trim().length < 4) return;
    await act(id, { action: "void", reason }, "void");
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast?.("success", "Copied.");
    } catch {
      onToast?.("error", "Could not copy — select the text instead.");
    }
  };

  const visible = filter ? documents.filter((doc) => doc.status === filter) : documents;
  const plotTenants = tenants.filter((tenant) => tenant.plotId === draft.plotId);
  const openDoc = documents.find((doc) => doc.id === openId) ?? null;

  return (
    <section className={`${cardClass} mt-4`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSignature className="h-4 w-4 text-emerald-700" />
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">Agreements & e-signing</h2>
            <p className="text-[11px] text-slate-500">
              Tenancy and property management agreements, signed online with an immutable audit trail.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      {/* Draft form */}
      {canDraft && (
        <div className="mb-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <p className="mb-2 text-[11px] font-extrabold text-slate-700">Draft a new agreement</p>
          <div className="grid gap-2 sm:grid-cols-4">
            <div>
              <label className={labelClass}>Type</label>
              <select
                className={inputClass}
                value={draft.docType}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    docType: event.target.value as EsignDocType,
                    tenantId: "",
                  }))
                }
              >
                {ESIGN_DOC_TYPES.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Plot</label>
              <select
                className={inputClass}
                value={draft.plotId}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, plotId: event.target.value, tenantId: "" }))
                }
              >
                <option value="">Choose…</option>
                {plots.map((plot) => (
                  <option key={plot.id} value={plot.id}>
                    {plot.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Tenant {draft.docType === "management" && "(not needed)"}</label>
              <select
                className={inputClass}
                value={draft.tenantId}
                disabled={draft.docType === "management" || !draft.plotId}
                onChange={(event) => setDraft((prev) => ({ ...prev, tenantId: event.target.value }))}
              >
                <option value="">Choose…</option>
                {plotTenants.map((tenant) => (
                  <option key={tenant.id} value={tenant.id}>
                    {tenant.unitNumber} · {tenant.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void create()}
                disabled={busy === "create"}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "create" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                Draft
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
      {notice && (
        <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </p>
      )}

      {links.length > 0 && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
          <p className="mb-1.5 text-[11px] font-extrabold text-emerald-900">Signing links (send these once)</p>
          <ul className="space-y-1.5">
            {links.map((link) => {
              const url = `${typeof window !== "undefined" ? window.location.origin : ""}${link.url}`;
              return (
                <li key={link.party} className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="rounded bg-white px-1.5 py-0.5 font-bold text-emerald-900">
                    {partyLabel(link.party)}
                  </span>
                  <code className="max-w-full truncate rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-700">
                    {url}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copy(url)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-800"
                  >
                    <ClipboardCopy className="h-3 w-3" /> Copy
                  </button>
                  {link.phone && (
                    <a
                      href={`https://wa.me/${link.phone.replace(/[^0-9]/g, "").replace(/^0/, "254")}?text=${encodeURIComponent(
                        `Please review and sign: ${url}`
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-800"
                    >
                      <Send className="h-3 w-3" /> WhatsApp
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-1 text-[10px] text-emerald-800">
            Links expire after 14 days and are burned the moment the party signs.
          </p>
        </div>
      )}

      {/* Register */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setFilter("")}
          className={`rounded-lg px-2 py-0.5 text-[10px] font-bold ${filter === "" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}
        >
          All ({documents.length})
        </button>
        {ESIGN_STATUSES.map((status) => {
          const count = documents.filter((doc) => doc.status === status.id).length;
          return (
            <button
              key={status.id}
              type="button"
              onClick={() => setFilter(status.id)}
              className={`rounded-lg px-2 py-0.5 text-[10px] font-bold ${
                filter === status.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"
              }`}
            >
              {status.label} ({count})
            </button>
          );
        })}
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading agreements…
        </p>
      ) : visible.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-[11px] text-slate-500">
          No agreements yet. Draft a tenancy or management agreement above.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[11px]">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
                <th className="py-1.5 pr-2">Reference</th>
                <th className="py-1.5 pr-2">Type</th>
                <th className="py-1.5 pr-2">Property</th>
                <th className="py-1.5 pr-2">Status</th>
                <th className="py-1.5 pr-2">Signed</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {visible.map((doc) => (
                <tr key={doc.id} className="border-b border-slate-100 align-top last:border-0">
                  <td className="py-1.5 pr-2">
                    <button
                      type="button"
                      onClick={() => void loadDetail(doc.id)}
                      className="font-bold text-emerald-800 underline-offset-2 hover:underline"
                    >
                      {doc.reference}
                    </button>
                    {doc.version > 1 && <span className="ml-1 text-[10px] text-slate-500">v{doc.version}</span>}
                  </td>
                  <td className="py-1.5 pr-2 text-slate-600">{docTypeLabel(doc.docType)}</td>
                  <td className="py-1.5 pr-2 text-slate-600">
                    {doc.plotName}
                    {doc.landlordName ? <span className="block text-[10px] text-slate-400">{doc.landlordName}</span> : null}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_STYLE[doc.status] ?? "bg-slate-100 text-slate-600"}`}>
                      {statusLabel(doc.status)}
                    </span>
                    {doc.locked && <span className="ml-1 text-[9px] font-bold text-slate-400">LOCKED</span>}
                  </td>
                  <td className="py-1.5 pr-2">
                    <div className="flex flex-wrap gap-1">
                      {(["agency", "landlord", "tenant"] as EsignParty[]).map((party) => {
                        const signed = doc.signedParties.includes(party);
                        if (!signed && party === "landlord" && doc.docType === "tenancy") return null;
                        return (
                          <span
                            key={party}
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                              signed ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-400"
                            }`}
                          >
                            {partyLabel(party)}
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td className="py-1.5">
                    <div className="flex flex-wrap gap-1">
                      {doc.status === "draft" && canDraft && (
                        <button
                          type="button"
                          onClick={() => void act(doc.id, { action: "issue" }, `issue-${doc.id}`)}
                          disabled={busy === `issue-${doc.id}`}
                          className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 disabled:opacity-50"
                        >
                          Issue
                        </button>
                      )}
                      <a
                        href={`/print/esign/${doc.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] font-bold text-slate-700"
                      >
                        <Printer className="h-3 w-3" /> A4
                      </a>
                      {doc.status !== "voided" && canDraft && (
                        <button
                          type="button"
                          onClick={() => void voidDocument(doc.id)}
                          className="inline-flex items-center gap-1 rounded border border-rose-300 px-1.5 py-0.5 text-[10px] font-bold text-rose-700"
                        >
                          <Ban className="h-3 w-3" /> Void
                        </button>
                      )}
                      {(doc.status === "voided" || doc.status === "executed") && canDraft && (
                        <button
                          type="button"
                          onClick={() => void act(doc.id, { action: "reissue" }, `reissue-${doc.id}`)}
                          disabled={busy === `reissue-${doc.id}`}
                          className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 disabled:opacity-50"
                        >
                          Re-issue
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Detail / audit trail */}
      {openId && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-extrabold text-slate-800">
              {openDoc?.reference ?? "Agreement"} — signing audit trail
            </p>
            <button
              type="button"
              onClick={() => {
                setOpenId("");
                setDetail(null);
              }}
              className="text-[10px] font-bold text-slate-500 hover:text-slate-800"
            >
              Close
            </button>
          </div>

          {!detail ? (
            <p className="flex items-center gap-2 text-[11px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </p>
          ) : (
            <>
              <div className="mb-2 grid gap-1 text-[10px] text-slate-600 sm:grid-cols-2">
                <p>
                  Status: <strong>{statusLabel(detail.document.status)}</strong>
                  {detail.document.locked ? " · locked" : ""}
                </p>
                <p className="truncate">
                  Document hash:{" "}
                  <code className="font-mono text-[9px]">{detail.document.documentHash.slice(0, 24)}…</code>{" "}
                  {detail.hashValid ? (
                    <span className="font-bold text-emerald-700">verified</span>
                  ) : (
                    <span className="font-bold text-rose-700">MISMATCH</span>
                  )}
                </p>
              </div>

              {detail.signatures.length === 0 ? (
                <p className="rounded-lg bg-white px-2 py-1.5 text-[10px] text-slate-500">
                  No signatures yet.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {detail.signatures.map((signatureRow) => {
                    const stamp = parseStampJson(signatureRow.stampSnapshotJson);
                    return (
                      <li
                        key={signatureRow.id}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                            <span className="text-[11px] font-bold text-slate-800">
                              {signatureRow.signerName}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                              {partyLabel(signatureRow.party)}
                            </span>
                            <span className="text-[10px] text-slate-500">{signatureRow.signerRole}</span>
                          </div>
                          <span className="text-[10px] text-slate-500">
                            {new Date(signatureRow.createdAt).toLocaleString("en-KE")}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-end gap-2">
                          {signatureRow.signatureSnapshot.startsWith("data:image/") ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={signatureRow.signatureSnapshot}
                              alt={`${signatureRow.signerName} signature`}
                              className="max-h-12 max-w-[150px] object-contain"
                            />
                          ) : (
                            <span
                              className="text-lg text-[#064E3B] italic"
                              style={{
                                fontFamily:
                                  '"Brush Script MT", "Segoe Script", Georgia, serif',
                              }}
                            >
                              {signatureRow.signatureSnapshot}
                            </span>
                          )}
                          {stamp.mode !== "none" && <DigitalStamp stamp={stamp} size={84} dateText="" />}
                        </div>
                        <p className="mt-1 truncate text-[9px] text-slate-400">
                          hash {signatureRow.signatureHash.slice(0, 20)}… · ip {signatureRow.ip || "—"} ·{" "}
                          {signatureRow.userAgent.slice(0, 48)}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Agency signing block */}
              {openDoc && openDoc.status !== "draft" && openDoc.status !== "executed" && openDoc.status !== "voided" &&
                !openDoc.signedParties.includes("agency") && (
                  <div className="mt-2 rounded-lg border border-emerald-200 bg-white p-2.5">
                    <p className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-emerald-900">
                      <PenLine className="h-3.5 w-3.5" /> Sign as the managing agent
                    </p>
                    <input
                      value={agencySignerName}
                      onChange={(event) => setAgencySignerName(event.target.value)}
                      placeholder="Signer full name"
                      className={`${inputClass} mb-2`}
                    />
                    <SignaturePad
                      value={signature}
                      onChange={setSignature}
                      defaultName={agencySignerName}
                      onNameChange={setAgencySignerName}
                      compact
                    />
                    <button
                      type="button"
                      onClick={() => void signAgency()}
                      disabled={busy === "sign" || !agencySignerName.trim()}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
                    >
                      {busy === "sign" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FileSignature className="h-3.5 w-3.5" />
                      )}
                      Sign agreement
                    </button>
                    <p className="mt-1 text-[10px] text-slate-500">
                      Leave the pad empty to sign with the saved Managing Agent signature from the vault.
                    </p>
                  </div>
                )}

              {/* Outstanding links */}
              {detail.tokens.length > 0 && (
                <div className="mt-2">
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    Signing links
                  </p>
                  <ul className="space-y-1">
                    {detail.tokens.map((token) => (
                      <li key={`${token.party}-${token.tail}`} className="flex flex-wrap items-center gap-2 text-[10px] text-slate-600">
                        <span className="font-bold">{partyLabel(token.party)}</span>
                        <span>…{token.tail}</span>
                        <span>
                          {token.usedAt
                            ? "used"
                            : token.revokedAt
                              ? "revoked"
                              : token.expiresAt
                                ? `expires ${new Date(token.expiresAt).toLocaleDateString("en-KE")}`
                                : "no expiry"}
                        </span>
                        {openDoc && !token.usedAt && !token.revokedAt && openDoc.status !== "executed" && openDoc.status !== "voided" && canDraft && (
                          <button
                            type="button"
                            onClick={() =>
                              void act(
                                openDoc.id,
                                { action: "resend", party: token.party },
                                `resend-${token.party}`
                              )
                            }
                            disabled={busy === `resend-${token.party}`}
                            className="rounded border border-slate-300 px-1.5 py-0.5 font-bold text-slate-700 disabled:opacity-50"
                          >
                            New link
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
