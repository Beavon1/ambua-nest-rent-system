"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  BadgeCheck,
  Building2,
  KeyRound,
  Loader2,
  Mail,
  Phone,
  Plus,
  ShieldCheck,
  UserMinus,
  UserRound,
  Users,
} from "lucide-react";
import type { AgencyStaffItem, StaffRole } from "@/lib/types";

interface TeamSectionProps {
  onToast?: (type: "success" | "error" | "info", message: string) => void;
  /** Role of the signed-in user, used to hide owner-only controls. */
  actorRole?: StaffRole;
}

const ROLE_OPTIONS: Array<{ id: StaffRole; label: string; hint: string }> = [
  {
    id: "agency_owner",
    label: "Agency Owner / CEO",
    hint: "Approves the queue, manages staff, edits branding, Paybill and commission.",
  },
  {
    id: "office_manager",
    label: "Office Manager",
    hint: "Posts tenants and payments directly. Cannot approve or change branding, Paybill or commission.",
  },
  {
    id: "field_agent",
    label: "Field Agent",
    hint: "Every submission waits for CEO approval. Office-wide plot visibility by default.",
  },
];

const STATUS_BADGE: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  suspended: "bg-rose-100 text-rose-800",
};

export function TeamSection({ onToast, actorRole = "agency_owner" }: TeamSectionProps) {
  const [staff, setStaff] = useState<AgencyStaffItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    fullName: "",
    email: "",
    phone: "",
    role: "field_agent" as StaffRole,
    password: "",
    /** Default on: the staff member sets a private password on first sign-in. */
    mustChangePassword: true,
  });

  const canManage = actorRole === "agency_owner";

  const toast = useCallback(
    (type: "success" | "error" | "info", message: string) => {
      onToast?.(type, message);
    },
    [onToast]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/team", { cache: "no-store" });
      if (!response.ok) throw new Error("failed");
      const data = (await response.json()) as { staff: AgencyStaffItem[] };
      setStaff(data.staff ?? []);
    } catch {
      setError("Could not load the office team.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const createStaff = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = (await response.json().catch(() => ({}))) as {
        staff?: AgencyStaffItem;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error || "Could not create the staff login.");
        return;
      }
      toast("success", `${form.fullName} can now sign in with ${form.email}.`);
      setForm({
        fullName: "",
        email: "",
        phone: "",
        role: "field_agent",
        password: "",
        mustChangePassword: true,
      });
      await load();
    } catch {
      setError("Network error while creating the staff login.");
    } finally {
      setSaving(false);
    }
  };

  const updateStaff = async (
    member: AgencyStaffItem,
    action: "suspend" | "reactivate",
    extra?: Record<string, unknown>
  ) => {
    setBusyId(member.id);
    try {
      const response = await fetch(`/api/team/${member.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(extra ?? {}) }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        toast("error", data.error || "Could not update the staff account.");
        return;
      }
      toast(
        "success",
        action === "suspend"
          ? `${member.fullName}'s login is suspended.`
          : `${member.fullName}'s login is active again.`
      );
      await load();
    } catch {
      toast("error", "Network error while updating the staff account.");
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/70 via-white to-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl bg-[#064E3B] text-white">
              <Users className="h-4.5 w-4.5" />
            </span>
            <div>
              <h1 className="text-base font-extrabold text-slate-900">Office Team</h1>
              <p className="mt-0.5 max-w-2xl text-[11.5px] leading-relaxed text-slate-600">
                Create staff logins inside this agency only. Field agents submit work for CEO
                approval (Maker-Checker); office managers post directly. Every action is stamped
                with the staff member&apos;s name on the audit trail.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200">
            <ShieldCheck className="h-3 w-3" /> Maker-Checker enabled
          </span>
        </div>
      </section>

      {error && (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-700">
          {error}
        </p>
      )}

      {canManage && (
        <form
          onSubmit={createStaff}
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
        >
          <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
            <Plus className="h-4 w-4 text-emerald-700" /> Invite a staff member
          </h2>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-slate-700">Full name</span>
              <input
                value={form.fullName}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, fullName: event.target.value }))
                }
                placeholder="e.g. Brian Kipchumba"
                required
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-slate-700">Work email</span>
              <input
                type="email"
                value={form.email}
                onChange={(event) => setForm((prev) => ({ ...prev, email: event.target.value }))}
                placeholder="agent@youragency.co.ke"
                required
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-slate-700">Phone (optional)</span>
              <input
                value={form.phone}
                onChange={(event) => setForm((prev) => ({ ...prev, phone: event.target.value }))}
                placeholder="+254 7XX XXX XXX"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-slate-700">
                Temporary password
              </span>
              <input
                type="text"
                value={form.password}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, password: event.target.value }))
                }
                placeholder="At least 8 characters, letters + numbers"
                required
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </label>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {ROLE_OPTIONS.map((role) => (
              <button
                key={role.id}
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, role: role.id }))}
                className={`rounded-xl border px-3 py-2 text-left transition ${
                  form.role === role.id
                    ? "border-[#064E3B] bg-emerald-50/70"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <span className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-slate-900">
                  {role.id === "agency_owner" ? (
                    <BadgeCheck className="h-3.5 w-3.5 text-emerald-700" />
                  ) : role.id === "office_manager" ? (
                    <Building2 className="h-3.5 w-3.5 text-sky-700" />
                  ) : (
                    <UserRound className="h-3.5 w-3.5 text-amber-700" />
                  )}
                  {role.label}
                </span>
                <span className="mt-1 block text-[10px] leading-relaxed text-slate-500">
                  {role.hint}
                </span>
              </button>
            ))}
          </div>

          <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <input
              type="checkbox"
              checked={form.mustChangePassword}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, mustChangePassword: event.target.checked }))
              }
              className="mt-0.5 h-3.5 w-3.5 accent-[#064E3B]"
            />
            <span className="text-[10.5px] leading-relaxed text-slate-600">
              <span className="font-bold text-slate-800">
                Require a password change on first sign-in
              </span>
              <br />
              You issue a temporary password; the staff member sets a private one at{" "}
              <span className="font-semibold">/settings/account</span> before using the console.
            </span>
          </label>

          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-[10px] text-slate-500">
              The staff member signs in at <span className="font-semibold">/agency-login</span>{" "}
              with this email and password. Share the temporary password securely.
            </p>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#064E3B] px-3.5 py-2 text-[11.5px] font-bold text-white hover:bg-[#047857] disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              Create login
            </button>
          </div>
        </form>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <h2 className="text-sm font-extrabold text-slate-900">
          Team members{" "}
          <span className="text-[11px] font-semibold text-slate-400">({staff.length})</span>
        </h2>

        {loading && staff.length === 0 ? (
          <p className="mt-3 flex items-center gap-2 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading team…
          </p>
        ) : staff.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-5 text-center text-[11px] text-slate-500">
            No staff logins yet. The agency owner signs in with the agency email.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {staff.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-extrabold text-slate-900">
                    {member.fullName}
                    {member.isSelf && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-500">
                        you
                      </span>
                    )}
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                        STATUS_BADGE[member.status]
                      }`}
                    >
                      {member.status}
                    </span>
                    {member.mustChangePassword && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-800">
                        temp password
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[10.5px] text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Mail className="h-3 w-3" /> {member.email}
                    </span>
                    {member.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="h-3 w-3" /> {member.phone}
                      </span>
                    )}
                    <span className="font-semibold text-emerald-800">{member.roleLabel}</span>
                    {member.lastLoginAt && (
                      <span>
                        last sign-in{" "}
                        {new Date(member.lastLoginAt).toLocaleDateString("en-KE", {
                          dateStyle: "medium",
                        })}
                      </span>
                    )}
                  </p>
                </div>

                {canManage && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {member.status === "active" ? (
                      <button
                        type="button"
                        disabled={busyId === member.id}
                        onClick={() => void updateStaff(member, "suspend")}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1.5 text-[10.5px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                      >
                        <UserMinus className="h-3 w-3" /> Suspend
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === member.id}
                        onClick={() => void updateStaff(member, "reactivate")}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 px-2.5 py-1.5 text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-60"
                      >
                        <BadgeCheck className="h-3 w-3" /> Reactivate
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default TeamSection;
