"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  Bot,
  Send,
  ShieldCheck,
  Lock,
  AlertTriangle,
  Copy,
  Check,
  Phone,
  Sparkles,
  UserCheck,
  Clock,
  Webhook,
} from "lucide-react";
import type {
  ViewRole,
  WhatsAppAiLogItem,
  WorkspacePayload,
} from "@/lib/types";
import { buildApiHeaders } from "@/lib/role-headers";
import { formatDateTimeKE } from "@/lib/format";

interface WhatsAppAiSectionProps {
  workspace: WorkspacePayload;
  billingPeriod: string;
  activeRole: ViewRole;
  lockedLandlordName?: string;
  lockedCaretakerName?: string;
  lockedTenantId?: string;
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

interface ChatBubble {
  id: string;
  role: "user" | "ai";
  text: string;
  meta?: string;
  privacyBlocked?: boolean;
  handoffRequired?: boolean;
}

export function WhatsAppAiSection({
  workspace,
  billingPeriod,
  activeRole,
  lockedLandlordName,
  lockedCaretakerName,
  lockedTenantId,
  onRefresh,
  onToast,
}: WhatsAppAiSectionProps) {
  const [simRole, setSimRole] = useState<
    "admin" | "landlord" | "caretaker" | "tenant" | "guest"
  >(activeRole);

  const effectiveRole = activeRole === "admin" ? simRole : activeRole;

  const [pickedLandlord, setPickedLandlord] = useState<string>(
    lockedLandlordName ||
      workspace.landlordsSummary[0]?.landlordName ||
      workspace.plots[0]?.landlordName ||
      "Benedict Nyatangi"
  );
  const [pickedCaretaker, setPickedCaretaker] = useState<string>(
    lockedCaretakerName ||
      workspace.caretakersSummary[0]?.caretakerName ||
      ""
  );
  const [pickedTenantId, setPickedTenantId] = useState<string>(
    lockedTenantId || workspace.tenants[0]?.id || ""
  );
  const [customPhone, setCustomPhone] = useState<string>("");

  const [input, setInput] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [copiedWebhook, setCopiedWebhook] = useState<boolean>(false);
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const bubbleSeqRef = useRef(0);

  const selectedTenant = useMemo(
    () =>
      workspace.tenants.find(
        (t) => t.id === (lockedTenantId || pickedTenantId)
      ) ?? workspace.tenants[0],
    [workspace.tenants, lockedTenantId, pickedTenantId]
  );

  const webhookUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/whatsapp/webhook`
      : "/api/whatsapp/webhook";

  const quickPrompts = useMemo(() => {
    if (effectiveRole === "tenant") {
      return [
        "What is my rent balance this month?",
        "Share my latest M-Pesa receipt & Paybill details",
        "What is the 30-day vacate notice policy?",
        "Show me Unit A2's balance (Privacy Test)",
        "I have a leaking tap, talk to human agent",
      ];
    }
    if (effectiveRole === "caretaker") {
      return [
        "Which units on my assigned plots have unpaid rent?",
        "Give me my caretaker operations summary",
        "Show me the 5% commission & landlord payout (Guard Test)",
        "I want to edit plot commission rate (Guard Test)",
      ];
    }
    if (effectiveRole === "landlord") {
      return [
        "Summarize collections & net payout across all my plots",
        "List tenant phone numbers & balances for my plots",
        "Delete BENOM CHINESE plot (Guard Test)",
      ];
    }
    if (effectiveRole === "guest") {
      return [
        "Hello, how do I pay rent?",
        "What is Unit A1's rent balance? (Privacy Test)",
      ];
    }
    return [
      "Give me the executive agency collection summary",
      "Show landlord rollups & pending approvals",
    ];
  }, [effectiveRole]);

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 2000);
      onToast("info", "WhatsApp Cloud API Webhook URL copied!");
    } catch {
      // ignore
    }
  };

  const handleSend = async (overrideMessage?: string) => {
    const text = (overrideMessage ?? input).trim();
    if (!text) return;

    bubbleSeqRef.current += 1;
    const userBubble: ChatBubble = {
      id: `u-${bubbleSeqRef.current}`,
      role: "user",
      text,
    };
    setBubbles((prev) => [...prev, userBubble]);
    if (!overrideMessage) setInput("");

    setSending(true);
    try {
      const landlordScope = lockedLandlordName || pickedLandlord;
      const caretakerScope = lockedCaretakerName || pickedCaretaker;
      const tenantScope = lockedTenantId || selectedTenant?.id || "";

      const senderPhone =
        effectiveRole === "guest"
          ? customPhone.trim() || "+254799000999"
          : effectiveRole === "tenant"
          ? selectedTenant?.phone || ""
          : effectiveRole === "landlord"
          ? workspace.landlordsSummary.find(
              (l) => l.landlordName === landlordScope
            )?.landlordPhone || ""
          : effectiveRole === "caretaker"
          ? workspace.caretakersSummary.find(
              (c) => c.caretakerName === caretakerScope
            )?.caretakerPhone || ""
          : workspace.agency.phone;

      const res = await fetch("/api/whatsapp/ai", {
        method: "POST",
        headers: buildApiHeaders({
          role: activeRole,
          agencyId: workspace.agency.id,
          landlordName: activeRole === "landlord" ? landlordScope : undefined,
          caretakerName: activeRole === "caretaker" ? caretakerScope : undefined,
          tenantId: activeRole === "tenant" ? tenantScope : undefined,
        }),
        body: JSON.stringify({
          message: text,
          senderPhone,
          billingPeriod,
          simulateRole: effectiveRole,
          simulateLandlordName: landlordScope,
          simulateCaretakerName: caretakerScope,
          simulateTenantId: tenantScope,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "WhatsApp AI failed to respond.");
      }

      const r = json.result;
      setBubbles((prev) => [
        ...prev,
        {
          id: r.logId,
          role: "ai",
          text: r.reply,
          meta: `${r.verifiedRole.toUpperCase()}: ${r.verifiedActorName} · ${r.scopeSummary} · ${r.provider}`,
          privacyBlocked: r.privacyBlocked,
          handoffRequired: r.handoffRequired,
        },
      ]);

      if (r.handoffRequired) {
        onToast(
          "info",
          "Human Agent Handoff alert created & logged in Audit Trail!"
        );
      }
      await onRefresh();
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "AI chat error.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#047857] p-5 text-white shadow-sm">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <Bot className="h-3.5 w-3.5 text-amber-300" />
              Role-Scoped & Privacy-Safe WhatsApp AI
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              WhatsApp AI Chatting Agent — {workspace.agency.name}
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Verifies every caller by phone & role within{" "}
              <strong>{workspace.agency.name}</strong> only. Never discloses
              another tenant&rsquo;s, landlord&rsquo;s, or agency&rsquo;s
              private records.
            </p>
          </div>

          {activeRole === "admin" && (
            <div className="rounded-xl bg-black/20 p-3 text-xs backdrop-blur-xs">
              <p className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-emerald-200 uppercase">
                <Webhook className="h-3.5 w-3.5" />
                Meta Cloud API Webhook Endpoint
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="max-w-[230px] truncate rounded bg-white/10 px-2 py-1 font-mono text-[10px] text-white">
                  {webhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyWebhook()}
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-950 hover:bg-emerald-50"
                >
                  {copiedWebhook ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-700" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Interactive Role-Scoped Simulator + Live Chat */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Caller Identity & Privacy Scope Controls */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
            <h3 className="text-sm font-bold text-slate-900">
              {activeRole === "admin"
                ? "Verified Caller Simulator"
                : "Your Verified AI Scope"}
            </h3>
          </div>

          {activeRole === "admin" ? (
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Simulate Caller Role
                </label>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                  {(
                    [
                      { id: "tenant", label: "Tenant" },
                      { id: "caretaker", label: "Caretaker" },
                      { id: "landlord", label: "Landlord" },
                      { id: "admin", label: "Admin" },
                      { id: "guest", label: "Guest" },
                    ] as const
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setSimRole(r.id);
                        setBubbles([]);
                      }}
                      className={`rounded-lg py-1.5 text-[11px] font-bold transition ${
                        simRole === r.id
                          ? "bg-[#064E3B] text-white"
                          : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              {simRole === "tenant" && (
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Select Verified Tenant
                  </label>
                  <select
                    value={selectedTenant?.id || ""}
                    onChange={(e) => setPickedTenantId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {workspace.tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        [{t.plotName}] {t.unitNumber} — {t.fullName} ({t.phone || "No phone"})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {simRole === "landlord" && (
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Select Verified Landlord
                  </label>
                  <select
                    value={pickedLandlord}
                    onChange={(e) => setPickedLandlord(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {workspace.landlordsSummary.map((l) => (
                      <option key={l.landlordName} value={l.landlordName}>
                        {l.landlordName} ({l.plotCount} plots)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {simRole === "caretaker" && (
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Select Assigned Plot Caretaker
                  </label>
                  <select
                    value={pickedCaretaker}
                    onChange={(e) => setPickedCaretaker(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {workspace.caretakersSummary.length === 0 ? (
                      <option value="">No plot caretakers assigned yet</option>
                    ) : (
                      workspace.caretakersSummary.map((c) => (
                        <option key={c.caretakerName} value={c.caretakerName}>
                          {c.caretakerName} ({c.plotCount} plots:{" "}
                          {c.plotNames.join(", ")})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              {simRole === "guest" && (
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Unregistered Phone Number
                  </label>
                  <input
                    type="text"
                    value={customPhone}
                    onChange={(e) => setCustomPhone(e.target.value)}
                    placeholder="+254 799 000 999"
                    className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
              <p className="flex items-center gap-1.5 font-extrabold uppercase">
                <UserCheck className="h-4 w-4 text-emerald-700" />
                Verified Role: {activeRole}
              </p>
              <p className="mt-1 text-emerald-900">
                Responses are strictly scoped to your{" "}
                <strong>{workspace.agency.name}</strong> assigned records.
              </p>
            </div>
          )}

          {/* Privacy Rules Summary */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-[11px] text-slate-600">
            <p className="flex items-center gap-1.5 font-bold text-slate-800">
              <Lock className="h-3.5 w-3.5 text-emerald-700" />
              Active Isolation & Privacy Boundaries
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4">
              <li>
                <strong>Agency Boundary:</strong> Only queries{" "}
                <code className="font-mono">{workspace.agency.id}</code>.
              </li>
              <li>
                <strong>Tenant:</strong> Own unit, balance, receipts & policies
                only.
              </li>
              <li>
                <strong>Caretaker:</strong> Assigned plot(s) ops only — zero
                commission/payout exposure.
              </li>
              <li>
                <strong>Landlord:</strong> Own plot(s) collections, tenant
                phones & net payable — cannot edit plots.
              </li>
            </ul>
          </div>

          {/* One-Click Test Prompts */}
          <div>
            <p className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-slate-500 uppercase">
              <Sparkles className="h-3 w-3 text-amber-600" />
              Quick Prompts
            </p>
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(prompt)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-700 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-950"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: WhatsApp-Style Chat Thread */}
        <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-200 bg-[#075E54] px-5 py-3 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15">
                <Bot className="h-5 w-5 text-emerald-200" />
              </div>
              <div>
                <p className="text-sm font-bold">{workspace.agency.name} AI</p>
                <p className="text-[10px] text-emerald-200">
                  Role-Scoped Assistant · Active Context:{" "}
                  <strong className="uppercase">{effectiveRole}</strong>
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[10px] font-bold">
              <Phone className="h-3 w-3" />
              {workspace.agency.phone}
            </span>
          </div>

          <div className="min-h-[340px] max-h-[430px] flex-1 space-y-3 overflow-y-auto bg-[#ECE5DD]/60 p-4">
            {bubbles.length === 0 ? (
              <div className="mx-auto my-12 max-w-md rounded-2xl bg-white/90 p-5 text-center text-xs text-slate-600 shadow-2xs">
                <Bot className="mx-auto h-7 w-7 text-emerald-700" />
                <p className="mt-2 font-bold text-slate-900">
                  Test the Role-Scoped WhatsApp AI Agent
                </p>
                <p className="mt-1">
                  Pick a quick prompt on the left or type any question below.
                  Try a privacy-guard test prompt to verify unauthorized queries
                  are strictly blocked.
                </p>
              </div>
            ) : (
              bubbles.map((b) => (
                <div
                  key={b.id}
                  className={`flex ${
                    b.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-xs shadow-2xs ${
                      b.role === "user"
                        ? "rounded-tr-sm bg-[#DCF8C6] text-slate-900"
                        : b.privacyBlocked
                        ? "rounded-tl-sm border border-red-200 bg-red-50 text-red-950"
                        : "rounded-tl-sm bg-white text-slate-800"
                    }`}
                  >
                    <pre className="font-sans leading-relaxed whitespace-pre-wrap">
                      {b.text}
                    </pre>
                    {b.meta && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-black/5 pt-1.5 text-[10px] text-slate-500">
                        <span>{b.meta}</span>
                        {b.privacyBlocked && (
                          <span className="rounded bg-red-600 px-1.5 py-0.5 font-bold text-white uppercase">
                            Privacy Blocked
                          </span>
                        )}
                        {b.handoffRequired && (
                          <span className="rounded bg-amber-600 px-1.5 py-0.5 font-bold text-white uppercase">
                            Agent Handoff Logged
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 p-3"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Message ${workspace.agency.name} WhatsApp AI as ${effectiveRole}…`}
              className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#075E54] px-4 py-2.5 text-xs font-bold text-white transition hover:bg-[#064E3B] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? "Replying…" : "Send"}
            </button>
          </form>
        </div>
      </div>

      {/* Persisted AI Interaction & Handoff Audit Log */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Clock className="h-4 w-4 text-slate-400" />
            WhatsApp AI Interaction & Handoff Log (
            {workspace.whatsappAiLogs.length})
          </h3>
        </div>
        {workspace.whatsappAiLogs.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-400">
            No WhatsApp AI interactions recorded yet.
          </p>
        ) : (
          <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
            {workspace.whatsappAiLogs.map((log: WhatsAppAiLogItem) => (
              <div key={log.id} className="space-y-1 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-900 uppercase">
                      {log.verifiedRole}
                    </span>
                    <span className="font-bold text-slate-900">
                      {log.verifiedActorName}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      · {log.scopeSummary}
                    </span>
                    {log.privacyBlocked && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-extrabold text-red-700 uppercase">
                        <Lock className="h-2.5 w-2.5" />
                        Privacy Guard
                      </span>
                    )}
                    {log.handoffRequired && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900 uppercase">
                        <AlertTriangle className="h-2.5 w-2.5" />
                        Handoff
                      </span>
                    )}
                  </div>
                  <span className="font-numeric text-[10px] text-slate-400">
                    {formatDateTimeKE(log.createdAt)} · {log.channel}
                  </span>
                </div>
                <p className="text-slate-700">
                  <strong>Q:</strong> {log.inboundMessage}
                </p>
                <p className="line-clamp-2 text-[11px] text-slate-500">
                  <strong>AI:</strong> {log.aiReply}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
