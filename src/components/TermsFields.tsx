"use client";

/**
 * Collection mode, commission, rent due day and settlement window, for the
 * agency defaults and for one plot. A plot may follow the agency on each one.
 */
import React from "react";
import {
  COLLECTION_MODES,
  agencyTerms,
  collectionModeLabel,
  commissionBasis,
  ordinal,
  settlementLabel,
  type AgencyTermsRow,
  type PlotTerms,
  type PlotTermsRow,
} from "@/lib/plot-terms";
import { Field, field } from "./ui-kit";

/** Text state of the inputs; `own` flags say which settings the plot overrides. */
export interface TermsForm {
  collectionMode: string;
  commissionType: string;
  commissionRate: string;
  commissionFlat: string;
  ownDueDay: boolean;
  rentDueDay: string;
  rentGraceDays: string;
  ownWindow: boolean;
  settlementStartDay: string;
  settlementEndDay: string;
  settlementMonthOffset: string;
}

const formOf = (terms: PlotTerms): TermsForm => ({
  collectionMode: terms.collectionMode,
  commissionType: terms.commissionType,
  commissionRate: terms.commissionType === "flat" ? "" : String(terms.commissionRate),
  commissionFlat: terms.commissionType === "flat" ? String(terms.commissionFlat) : "",
  ownDueDay: true,
  rentDueDay: String(terms.rentDueDay),
  rentGraceDays: String(terms.rentGraceDays),
  ownWindow: true,
  settlementStartDay: String(terms.settlementStartDay),
  settlementEndDay: String(terms.settlementEndDay),
  settlementMonthOffset: String(terms.settlementMonthOffset),
});

export const agencyTermsForm = (agency: AgencyTermsRow) => formOf(agencyTerms(agency));

/** `terms` are the plot's effective settings, shown until it gets its own. */
export function plotTermsForm(terms: PlotTerms, overrides?: PlotTermsRow | null): TermsForm {
  return {
    ...formOf(terms),
    collectionMode: overrides?.collectionMode ?? "",
    commissionType: overrides?.commissionType ?? "",
    ownDueDay: Boolean(overrides?.rentDueDay) || (overrides?.rentGraceDays ?? null) !== null,
    ownWindow: Boolean(overrides?.settlementStartDay),
  };
}

const commissionPatch = (form: TermsForm) => ({
  ...(form.commissionType === "percent" ? { commissionRate: Number(form.commissionRate) } : {}),
  ...(form.commissionType === "flat" ? { commissionFlat: Number(form.commissionFlat) } : {}),
});

/** Request body for the plot APIs; `null` and "" follow the agency default. */
export function plotTermsPatch(form: TermsForm) {
  return {
    collectionMode: form.collectionMode,
    commissionType: form.commissionType,
    ...commissionPatch(form),
    rentDueDay: form.ownDueDay ? Number(form.rentDueDay) : null,
    rentGraceDays: form.ownDueDay ? Number(form.rentGraceDays) : null,
    settlementStartDay: form.ownWindow ? Number(form.settlementStartDay) : null,
    settlementEndDay: form.ownWindow ? Number(form.settlementEndDay) : null,
    settlementMonthOffset: form.ownWindow ? Number(form.settlementMonthOffset) : null,
  };
}

/** Request body for the agency API. */
export function agencyTermsPatch(form: TermsForm) {
  const { commissionRate, commissionFlat } = commissionPatch(form);
  return {
    collectionModeDefault: form.collectionMode,
    commissionTypeDefault: form.commissionType,
    ...(commissionRate === undefined ? {} : { defaultCommissionRate: commissionRate }),
    ...(commissionFlat === undefined ? {} : { defaultCommissionFlat: commissionFlat }),
    rentDueDayDefault: Number(form.rentDueDay),
    rentGraceDaysDefault: Number(form.rentGraceDays),
    settlementStartDayDefault: Number(form.settlementStartDay),
    settlementEndDayDefault: Number(form.settlementEndDay),
    settlementMonthOffsetDefault: Number(form.settlementMonthOffset),
  };
}

export function TermsFields({
  form,
  onChange,
  defaults,
  disabled = false,
}: {
  form: TermsForm;
  onChange: (form: TermsForm) => void;
  /** The agency defaults when editing a plot; leave out to edit the defaults. */
  defaults?: PlotTerms;
  disabled?: boolean;
}) {
  const set = (patch: Partial<TermsForm>) => onChange({ ...form, ...patch });
  const mode = form.collectionMode || defaults?.collectionMode;
  const direct = mode === "direct_to_landlord";
  const number = (
    key: "commissionRate" | "commissionFlat" | "rentDueDay" | "rentGraceDays" | "settlementStartDay" | "settlementEndDay",
    label: string,
    min: number,
    max: number,
    step = "1"
  ) => (
    <Field label={label}>
      <input
        type="number"
        inputMode="decimal"
        required
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        className={`${field} num`}
        value={form[key]}
        onChange={(event) => set({ [key]: event.target.value })}
      />
    </Field>
  );
  const follow = (key: "ownDueDay" | "ownWindow", label: string, text: string) =>
    defaults ? (
      <Field label={label}>
        <select
          className={field}
          disabled={disabled}
          value={form[key] ? "own" : ""}
          onChange={(event) => set({ [key]: event.target.value === "own" })}
        >
          <option value="">Agency default ({text})</option>
          <option value="own">Set for this plot</option>
        </select>
      </Field>
    ) : null;
  const grid = "grid gap-3 sm:grid-cols-2";

  return (
    <div className="space-y-4">
      <div>
        <Field label="Rent collection and settlement mode">
          <select
            required
            className={field}
            disabled={disabled}
            value={form.collectionMode}
            onChange={(event) => set({ collectionMode: event.target.value })}
          >
            {defaults ? (
              <option value="">Agency default ({collectionModeLabel(defaults.collectionMode)})</option>
            ) : null}
            {COLLECTION_MODES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
        <p className="mt-1 text-xs text-slate-600">
          {COLLECTION_MODES.find((item) => item.id === mode)?.hint}
        </p>
      </div>

      <div className={grid}>
        <Field label="Management commission">
          <select
            className={field}
            disabled={disabled}
            value={form.commissionType}
            onChange={(event) => set({ commissionType: event.target.value })}
          >
            {defaults ? <option value="">Agency default ({commissionBasis(defaults)})</option> : null}
            <option value="percent">Percentage of rent collected</option>
            <option value="flat">Flat fee each month</option>
          </select>
        </Field>
        {form.commissionType === "percent" ? number("commissionRate", "Commission rate (%)", 0, 100, "0.01") : null}
        {form.commissionType === "flat"
          ? number("commissionFlat", "Flat fee per plot per month (KES)", 0, 10_000_000, "0.01")
          : null}
      </div>
      {form.commissionType === "flat" ? (
        <p className="text-xs text-slate-600">The flat fee is charged in months when some rent has been collected.</p>
      ) : null}

      <div className={grid}>
        {follow(
          "ownDueDay",
          "Tenant rent due day",
          `${ordinal(defaults?.rentDueDay ?? 5)}${defaults?.rentGraceDays ? `, ${defaults.rentGraceDays} grace days` : ""}`
        )}
        {form.ownDueDay ? (
          <div className="grid grid-cols-2 gap-3">
            {number("rentDueDay", "Rent due day", 1, 31)}
            {number("rentGraceDays", "Grace days", 0, 60)}
          </div>
        ) : null}
      </div>

      <div className={grid}>
        {follow(
          "ownWindow",
          direct ? "Landlord pays the commission" : "Agency pays the landlord",
          defaults ? settlementLabel(defaults) : ""
        )}
        {form.ownWindow ? (
          <div className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-3">
            {number("settlementStartDay", "Settlement from day", 1, 31)}
            {number("settlementEndDay", "To day", Number(form.settlementStartDay) || 1, 31)}
            <div className="col-span-2 sm:col-span-1">
              <Field label="In the">
                <select
                  className={field}
                  disabled={disabled}
                  value={form.settlementMonthOffset}
                  onChange={(event) => set({ settlementMonthOffset: event.target.value })}
                >
                  <option value="1">Following month</option>
                  <option value="0">Same month as the rent</option>
                </select>
              </Field>
            </div>
          </div>
        ) : null}
      </div>
      <p className="text-xs text-slate-600">
        Days run from 1 to 31; in a shorter month the 31st means its last day. Use the same day twice for a single
        settlement day.
      </p>
    </div>
  );
}
