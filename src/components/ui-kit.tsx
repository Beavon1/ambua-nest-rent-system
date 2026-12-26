"use client";

/** Shared building blocks: one look for cards, buttons, fields and pills. */
import React from "react";

export const card = "rounded-2xl border border-hairline bg-card p-4 shadow-card";
export const field =
  "w-full rounded-lg border border-hairline-strong bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-accent focus:ring-2 focus:ring-accent/15 disabled:bg-group";
export const primaryButton =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg bg-forest px-4 py-2 text-sm font-semibold text-white hover:bg-accent disabled:opacity-50";
export const quietButton =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg border border-hairline-strong bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-group disabled:opacity-50";

const PILL = {
  good: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  warn: "bg-amber-50 text-amber-900 ring-amber-200",
  bad: "bg-rose-50 text-rose-800 ring-rose-200",
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
} as const;
export type PillTone = keyof typeof PILL;

export function Pill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset ${PILL[tone]}`}
    >
      {children}
    </span>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      {children}
    </label>
  );
}

export function MoneyRow({
  label,
  value,
  note,
  strong,
}: {
  label: React.ReactNode;
  value: string;
  note?: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <div className={strong ? "font-semibold text-slate-900" : "text-slate-700"}>
        {label}
        {note ? <p className="text-xs font-normal text-slate-500">{note}</p> : null}
      </div>
      <span className={`num shrink-0 text-right ${strong ? "font-bold text-slate-900" : "font-medium text-slate-800"}`}>
        {value}
      </span>
    </div>
  );
}

/** An API failure that keeps the HTTP status and structured code for the UI. */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** Reads a JSON API and turns any failure into a message worth showing. */
export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
    });
  } catch {
    throw new Error("No connection. Check the network and try again.");
  }
  const data = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!response.ok) {
    throw new ApiError(data.error || "The request failed. Try again.", response.status, data.code);
  }
  return data;
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong. Try again.";

/** Normalised failure detail for retry states: HTTP status + message + code. */
export interface ApiErrorDetail {
  status: number;
  message: string;
  code?: string;
}

export function apiErrorDetail(error: unknown): ApiErrorDetail {
  if (error instanceof ApiError) return { status: error.status, message: error.message, code: error.code };
  return { status: 0, message: errorText(error) };
}
