"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Copy,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  RotateCw,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";

interface ScopedLink {
  id: string;
  role: "caretaker" | "landlord" | "tenant";
  recipientName: string;
  plotNames: string[];
  unitNumber?: string;
  isActive: boolean;
  url: string;
  accessCount: number;
  deliveryStatus?: string;
  deliveryError?: string;
  deliveryAt?: string;
}

interface DeliveryReply {
  status: string;
  alreadySent: boolean;
  error: string;
  manualLink: string;
}

const DELIVERY_LABELS: Record<string, { label: string; className: string }> = {
  sent: { label: "Sent on WhatsApp", className: "bg-emerald-100 text-emerald-900" },
  sending: { label: "Sending", className: "bg-slate-100 text-slate-700" },
  failed: { label: "Not delivered", className: "bg-red-100 text-red-800" },
  skipped_no_phone: { label: "No valid phone", className: "bg-amber-100 text-amber-900" },
  "": { label: "Not sent yet", className: "bg-slate-100 text-slate-700" },
};

/** WhatsApp delivery state of a tenant's portal link. */
export function PortalDeliveryBadge({ status, title }: { status: string; title?: string }) {
  const meta = DELIVERY_LABELS[status] ?? DELIVERY_LABELS[""];
  return (
    <span
      title={title || undefined}
      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

interface TenantPortalLinkCardProps {
  tenantId: string;
  tenantName: string;
  tenantPhone: string;
}

/**
 * Compact "Rotate / Revoke Portal Link" panel for the Tenant detail modal.
 */
export function TenantPortalLinkCard({
  tenantId,
  tenantName,
  tenantPhone,
}: TenantPortalLinkCardProps) {
  const [link, setLink] = useState<ScopedLink | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [sendOnIssue, setSendOnIssue] = useState(true);
  const [manualLink, setManualLink] = useState("");
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/admin/portal-links?role=tenant&tenantId=${encodeURIComponent(tenantId)}`,
        { cache: "no-store" }
      );
      if (!res.ok) {
        setLink(null);
        return;
      }
      const json = await res.json();
      const rows = Array.isArray(json.links) ? (json.links as ScopedLink[]) : [];
      setLink(rows.find((row) => row.isActive) ?? rows[0] ?? null);
    } catch {
      setLink(null);
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const applyDelivery = (delivery: DeliveryReply | null | undefined, done: string) => {
    setManualLink(delivery?.manualLink && delivery.status !== "sent" ? delivery.manualLink : "");
    if (!delivery) return setNotice({ type: "ok", text: done });
    setLink((prev) =>
      prev
        ? {
            ...prev,
            deliveryStatus: delivery.status,
            deliveryError: delivery.error,
            deliveryAt: new Date().toISOString(),
          }
        : prev
    );
    setNotice(
      delivery.status === "sent"
        ? { type: "ok", text: `${done} Sent to ${tenantName} on WhatsApp.` }
        : delivery.status === "sending"
          ? { type: "ok", text: "The link is already being sent." }
          : { type: "err", text: `${done} WhatsApp: ${delivery.error}` }
    );
  };

  const resendLink = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/tenants/${encodeURIComponent(tenantId)}/portal-link`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ type: "err", text: json.error || "Could not send the link." });
        return;
      }
      if (!link) await load();
      applyDelivery(json.delivery, "");
    } catch {
      setNotice({ type: "err", text: "Network error sending the link." });
    } finally {
      setBusy(false);
    }
  };

  const generateLink = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/portal-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "tenant",
          tenantId,
          recipientName: tenantName,
          recipientPhone: tenantPhone,
          sendWhatsApp: sendOnIssue,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ type: "err", text: json.error || "Could not create tenant link." });
        return;
      }
      setLink(json.link as ScopedLink);
      setRevealed(true);
      applyDelivery(json.delivery, "New tenant portal link created.");
    } catch {
      setNotice({ type: "err", text: "Network error creating tenant link." });
    } finally {
      setBusy(false);
    }
  };

  const rotateLink = async () => {
    if (!link) {
      await generateLink();
      return;
    }
    if (
      !window.confirm(
        `Rotate the portal link for ${tenantName}? The previous URL will stop working immediately.`
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/admin/portal-links/${encodeURIComponent(link.id)}/rotate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sendWhatsApp: sendOnIssue }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ type: "err", text: json.error || "Could not rotate link." });
        return;
      }
      setLink(json.link as ScopedLink);
      setRevealed(true);
      applyDelivery(json.delivery, "Link re-issued. The old link no longer works.");
    } catch {
      setNotice({ type: "err", text: "Network error rotating link." });
    } finally {
      setBusy(false);
    }
  };

  const revokeLink = async () => {
    if (!link) return;
    if (
      !window.confirm(
        `Revoke the portal link for ${tenantName}? It will stop working immediately.`
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/admin/portal-links/${encodeURIComponent(link.id)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ type: "err", text: json.error || "Could not revoke link." });
        return;
      }
      setLink((prev) => (prev ? { ...prev, isActive: false, url: "" } : null));
      setRevealed(false);
      setNotice({ type: "ok", text: "Tenant portal link revoked." });
    } catch {
      setNotice({ type: "err", text: "Network error revoking link." });
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    if (!link?.url) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setNotice({ type: "ok", text: "Link copied to clipboard." });
    } catch {
      setNotice({ type: "err", text: "Copy failed — reveal and copy manually." });
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-950">
          <Link2 className="h-3.5 w-3.5 text-emerald-700" />
          Tenant Portal Link Security
        </div>
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
        ) : (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              link?.isActive
                ? "bg-emerald-100 text-emerald-800"
                : "bg-slate-200 text-slate-600"
            }`}
          >
            {link ? (link.isActive ? "Active" : "Revoked") : "Not issued"}
          </span>
        )}
      </div>

      {link?.isActive && link.url && (
        <div className="flex items-center gap-1.5">
          <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 text-[10px] text-slate-600 ring-1 ring-slate-200">
            {revealed ? link.url : "••••••••••••••••••••••••••••"}
          </code>
          <button
            type="button"
            onClick={() => setRevealed((v) => !v)}
            className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:text-slate-800"
            aria-label={revealed ? "Hide link" : "Reveal link"}
          >
            {revealed ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={() => void copyLink()}
            className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:text-emerald-800"
            aria-label="Copy link"
          >
            <Copy className="h-3 w-3" />
          </button>
        </div>
      )}

      {link?.isActive && (
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
          <PortalDeliveryBadge status={link.deliveryStatus ?? ""} title={link.deliveryError} />
          {link.deliveryStatus === "sent" && link.deliveryAt && (
            <span>{new Date(link.deliveryAt).toLocaleString("en-KE")}</span>
          )}
          {link.deliveryStatus === "failed" && link.deliveryError && (
            <span className="text-rose-700">{link.deliveryError}</span>
          )}
        </p>
      )}

      <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700">
        <input
          type="checkbox"
          checked={sendOnIssue}
          onChange={(event) => setSendOnIssue(event.target.checked)}
          className="h-4 w-4 accent-[#064E3B]"
        />
        Send new link to tenant via WhatsApp
      </label>

      <div className="flex flex-wrap items-center gap-1.5">
        {link?.isActive && (
          <button
            type="button"
            onClick={() => void resendLink()}
            disabled={busy || loading}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 transition hover:bg-emerald-100 disabled:opacity-50"
          >
            <Send className="h-3 w-3" />
            {link.deliveryStatus === "sent" ? "Resend Link" : "Send Link"}
          </button>
        )}
        <button
          type="button"
          onClick={() => void rotateLink()}
          disabled={busy || loading}
          className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-[#053c2e] disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RotateCw className="h-3 w-3" />
          )}
          {link ? "Rotate / Re-issue Portal Link" : "Generate Portal Link"}
        </button>
        {link?.isActive && (
          <button
            type="button"
            onClick={() => void revokeLink()}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            Revoke Portal Link
          </button>
        )}
      </div>

      {notice && (
        <p
          className={`text-[10px] font-semibold ${
            notice.type === "ok" ? "text-emerald-800" : "text-rose-700"
          }`}
        >
          {notice.text}{" "}
          {manualLink && (
            <a
              href={manualLink}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-800 underline"
            >
              Send it from your own WhatsApp
            </a>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * Landlord portal link security panel shown inside Settings.
 */
export function LandlordPortalLinksSecurityCard() {
  const [links, setLinks] = useState<ScopedLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/portal-links?role=landlord", {
        cache: "no-store",
      });
      if (!res.ok) {
        setLinks([]);
        return;
      }
      const json = await res.json();
      setLinks(Array.isArray(json.links) ? (json.links as ScopedLink[]) : []);
    } catch {
      setLinks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const rotate = async (link: ScopedLink) => {
    if (
      !window.confirm(
        `Rotate landlord portal link for ${link.recipientName}? The old link will stop working immediately.`
      )
    ) {
      return;
    }
    setBusyId(link.id);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/admin/portal-links/${encodeURIComponent(link.id)}/rotate`,
        { method: "POST" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ type: "err", text: json.error || "Could not rotate link." });
        return;
      }
      setLinks((prev) =>
        prev.map((row) => (row.id === link.id ? (json.link as ScopedLink) : row))
      );
      setMessage({
        type: "ok",
        text: `Rotated link for ${link.recipientName}. Previous token is invalid.`,
      });
    } catch {
      setMessage({ type: "err", text: "Network error rotating link." });
    } finally {
      setBusyId("");
    }
  };

  const revoke = async (link: ScopedLink) => {
    if (
      !window.confirm(
        `Revoke landlord portal link for ${link.recipientName}? Access will end immediately.`
      )
    ) {
      return;
    }
    setBusyId(link.id);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/admin/portal-links/${encodeURIComponent(link.id)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ type: "err", text: json.error || "Could not revoke link." });
        return;
      }
      setLinks((prev) =>
        prev.map((row) =>
          row.id === link.id ? { ...row, isActive: false, url: "" } : row
        )
      );
      setMessage({ type: "ok", text: `Revoked link for ${link.recipientName}.` });
    } catch {
      setMessage({ type: "err", text: "Network error revoking link." });
    } finally {
      setBusyId("");
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-[#064E3B]">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Landlord Portal Link Security
          </h3>
          <p className="text-xs text-slate-500">
            Immediately invalidate any leaked landlord portal URL by rotating or
            revoking its token.
          </p>
        </div>
      </div>

      {message && (
        <p
          className={`mt-3 rounded-lg px-3 py-2 text-xs font-semibold ${
            message.type === "ok"
              ? "bg-emerald-50 text-emerald-800"
              : "bg-rose-50 text-rose-700"
          }`}
        >
          {message.text}
        </p>
      )}

      {loading ? (
        <p className="py-4 text-xs text-slate-400">Loading landlord portal links…</p>
      ) : links.length === 0 ? (
        <p className="py-4 text-xs text-slate-400">
          No landlord portal links issued yet. Create one in Portal Links.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
            >
              <div>
                <p className="font-bold text-slate-900">
                  {link.recipientName}{" "}
                  <span
                    className={`ml-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      link.isActive
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {link.isActive ? "Active" : "Revoked"}
                  </span>
                </p>
                <p className="text-[11px] text-slate-500">
                  {link.plotNames.join(", ") || "No plots"} · Opened {link.accessCount}{" "}
                  time{link.accessCount === 1 ? "" : "s"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void rotate(link)}
                  disabled={busyId === link.id}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#064E3B] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#053c2e] disabled:opacity-50"
                >
                  {busyId === link.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCw className="h-3 w-3" />
                  )}
                  Rotate / Re-issue
                </button>
                {link.isActive && (
                  <button
                    type="button"
                    onClick={() => void revoke(link)}
                    disabled={busyId === link.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    Revoke
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
