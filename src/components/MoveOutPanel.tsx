"use client";

/** Move-out of one tenancy: photos, settlement, signatures, refund, vacant. */
import React, { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Download } from "lucide-react";
import { formatKES, formatShortDate, getTodayISO } from "@/lib/format";
import type { MoveOutPhoto, SettlementRow } from "@/lib/move-out";
import { sendNow } from "@/lib/offline-queue";
import { PhotoForm, type Save } from "./FieldWork";
import { PhotoCompare } from "./PhotoCompare";
import { EMPTY_SIGNATURE_VALUE, SignaturePad, type SignatureValue } from "./SignaturePad";
import { Field, MoneyRow, Pill, api, card, errorText, field, primaryButton, quietButton } from "./ui-kit";

interface MoveOutView {
  settlement: SettlementRow & {
    plotName: string;
    lines: Array<{ label: string; amount: number }>;
  };
  photos: MoveOutPhoto[];
}

interface MoveOutSummary {
  id: string;
  tenantId: string;
  reference: string;
  tenantName: string;
  unitNumber: string;
  plotName: string;
  moveOutDate: string;
  status: string;
  netRefund: number;
}

const signedMoney = (amount: number) =>
  amount < 0 ? `− ${formatKES(-amount)}` : formatKES(amount);

/** List of move-outs; `startTenantId` opens (or starts) that tenant's. */
export function MoveOutPanel({
  startTenantId,
  tenants,
  staffName,
  onChanged,
}: {
  startTenantId?: string;
  tenants: Array<{ id: string; fullName: string; unitNumber: string; plotName: string; status: string }>;
  staffName: string;
  onChanged: () => void;
}) {
  const [list, setList] = useState<MoveOutSummary[] | null>(null);
  const [openId, setOpenId] = useState("");
  const [tenantId, setTenantId] = useState(startTenantId ?? "");
  const [date, setDate] = useState(getTodayISO);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<{ moveOuts: MoveOutSummary[] }>("/api/move-outs");
      setList(data.moveOuts);
      const running = data.moveOuts.find((item) => item.tenantId === startTenantId);
      if (running) setOpenId((current) => current || running.id);
    } catch (err) {
      setError(errorText(err));
      setList([]);
    }
  }, [startTenantId]);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  if (openId) {
    return (
      <MoveOutDetail
        key={openId}
        id={openId}
        staffName={staffName}
        onBack={() => {
          setOpenId("");
          setTenantId("");
          void load();
        }}
        onChanged={onChanged}
      />
    );
  }

  const running = new Set(list?.map((item) => item.tenantId));
  const occupied = tenants.filter(
    (tenant) => (tenant.status === "active" || tenant.status === "notice") && !running.has(tenant.id)
  );
  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { id } = await api<{ id: string }>("/api/move-outs", {
        method: "POST",
        body: JSON.stringify({ tenantId, moveOutDate: date }),
      });
      setOpenId(id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={start} className={card}>
        <h2 className="text-lg font-bold text-slate-900">Move-outs</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
          <Field label="Tenant moving out">
            <select
              required
              className={field}
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
            >
              <option value="">Choose tenant</option>
              {occupied.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.plotName} · {tenant.unitNumber} · {tenant.fullName}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Move-out date">
            <input
              required
              className={field}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
          <button className={primaryButton} disabled={busy || !tenantId}>
            {busy ? "Starting…" : "Start move-out"}
          </button>
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm font-medium text-rose-700">
            {error}
          </p>
        ) : null}
      </form>
      {list === null ? (
        <p className="text-sm text-slate-600">Loading move-outs…</p>
      ) : list.length === 0 ? (
        <p className={`${card} text-sm text-slate-600`}>
          No move-outs yet. Choose a tenant above to start one.
        </p>
      ) : (
        <ul className={`${card} divide-y divide-hairline py-1`}>
          {list.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => setOpenId(item.id)}
                className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left hover:text-forest"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">
                    {item.tenantName}, Unit {item.unitNumber}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {item.plotName} · {formatShortDate(item.moveOutDate)} · {item.reference}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="num text-sm font-semibold">
                    {item.netRefund >= 0 ? "Refund " : "Owes "}
                    {formatKES(Math.abs(item.netRefund))}
                  </span>
                  <Pill tone={item.status === "completed" ? "good" : "warn"}>
                    {item.status === "completed" ? "Completed" : "In progress"}
                  </Pill>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MoveOutDetail({
  id,
  staffName,
  onBack,
  onChanged,
}: {
  id: string;
  staffName: string;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<MoveOutView | null>(null);
  const [draft, setDraft] = useState({ cleaning: "", damage: "", notes: "", date: "" });
  const [refund, setRefund] = useState({ code: "", date: getTodayISO() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const show = useCallback((view: MoveOutView) => {
    setData(view);
    setDraft({
      cleaning: String(view.settlement.cleaningCharge || ""),
      damage: String(view.settlement.damageCharge || ""),
      notes: view.settlement.chargeNotes,
      date: view.settlement.moveOutDate,
    });
  }, []);
  const load = useCallback(async () => show(await api<MoveOutView>(`/api/move-outs/${id}`)), [id, show]);
  useEffect(() => {
    queueMicrotask(() => void load().catch((err) => setError(errorText(err))));
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const result = await api<MoveOutView>(`/api/move-outs/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (body.action === "cancel") return onBack();
      show(result);
      if (body.action === "complete") onChanged();
    } catch (err) {
      setError(errorText(err));
      // The figures may have moved; show what the server has now.
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const savePhotos: Save = async (entry) => {
    const result = await sendNow("/api", entry.path, entry.body);
    if (result.state === "refused") throw new Error(result.error);
    if (result.state === "offline") throw new Error("No connection. Use Field work to save photos offline.");
    setData(await api<MoveOutView>(`/api/move-outs/${id}`));
  };

  const back = (
    <button type="button" className={quietButton} onClick={onBack}>
      <ChevronLeft className="h-4 w-4" aria-hidden /> All move-outs
    </button>
  );
  if (!data) {
    return (
      <div className="space-y-3">
        {back}
        <p role={error ? "alert" : "status"} className="text-sm text-slate-600">
          {error || "Loading move-out…"}
        </p>
      </div>
    );
  }

  const row = data.settlement;
  const open = row.status === "open";
  const dirty =
    Number(draft.cleaning || 0) !== row.cleaningCharge ||
    Number(draft.damage || 0) !== row.damageCharge ||
    draft.notes !== row.chargeNotes ||
    draft.date !== row.moveOutDate;
  const bothSigned = Boolean(row.tenantSignedAt && row.staffSignedAt);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        <a className={quietButton} href={`/api/move-outs/${id}/pdf`} download>
          <Download className="h-4 w-4" aria-hidden /> Settlement PDF
        </a>
      </div>
      <div className={card}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {row.tenantName}, Unit {row.unitNumber}
            </h2>
            <p className="text-sm text-slate-600">
              {row.plotName} · moving out {formatShortDate(row.moveOutDate)} · {row.reference}
            </p>
          </div>
          <Pill tone={open ? "warn" : "good"}>{open ? "In progress" : "Completed, unit vacant"}</Pill>
        </div>
      </div>
      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      ) : null}

      <section className={card} aria-label="Condition photos">
        <h3 className="font-bold text-slate-900">Condition, move-in and move-out</h3>
        <PhotoCompare photos={data.photos} />
        {open ? (
          <details className="mt-4 border-t border-hairline pt-3">
            <summary className="tap-target flex cursor-pointer items-center text-sm font-semibold text-forest">
              Add move-out photos
            </summary>
            <PhotoForm
              fixedPhase="move_out"
              units={[
                {
                  tenantId: row.tenantId,
                  unitNumber: row.unitNumber,
                  plotName: row.plotName,
                  tenantName: row.tenantName,
                },
              ]}
              onSave={savePhotos}
            />
          </details>
        ) : null}
      </section>

      <section className={card} aria-label="Deposit settlement">
        <h3 className="font-bold text-slate-900">Deposit settlement</h3>
        <div className="mt-2 divide-y divide-hairline">
          <MoneyRow strong label="Deposit held" value={formatKES(row.depositHeld)} />
          {row.lines.map((line) => (
            <MoneyRow key={line.label} label={line.label} value={signedMoney(line.amount)} />
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-forest px-4 py-3 text-white">
          <span className="text-sm font-semibold">
            {row.netRefund >= 0 ? "Net refund to tenant" : "Balance owed by tenant"}
          </span>
          <span className="num text-xl font-bold">{formatKES(Math.abs(row.netRefund))}</span>
        </div>
        {open ? (
          <form
            className="mt-4 grid gap-3 border-t border-hairline pt-4 sm:grid-cols-3"
            onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "update",
                cleaningCharge: Number(draft.cleaning || 0),
                damageCharge: Number(draft.damage || 0),
                chargeNotes: draft.notes,
                moveOutDate: draft.date,
              });
            }}
          >
            <Field label="Cleaning and repainting (KES)">
              <input
                className={`${field} num`}
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={draft.cleaning}
                onChange={(event) => setDraft({ ...draft, cleaning: event.target.value })}
              />
            </Field>
            <Field label="Damage repairs (KES)">
              <input
                className={`${field} num`}
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={draft.damage}
                onChange={(event) => setDraft({ ...draft, damage: event.target.value })}
              />
            </Field>
            <Field label="Move-out date">
              <input
                required
                className={field}
                type="date"
                value={draft.date}
                onChange={(event) => setDraft({ ...draft, date: event.target.value })}
              />
            </Field>
            <div className="sm:col-span-3">
              <Field label="What the charges are for">
                <textarea
                  className={field}
                  rows={2}
                  maxLength={2000}
                  value={draft.notes}
                  onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
              <button className={primaryButton} disabled={busy || !dirty}>
                Save charges
              </button>
              {row.tenantSignedAt || row.staffSignedAt ? (
                <p className="text-xs text-slate-600">Changing the figures clears the signatures.</p>
              ) : null}
            </div>
          </form>
        ) : row.chargeNotes ? (
          <p className="mt-3 text-sm text-slate-600">{row.chargeNotes}</p>
        ) : null}
      </section>

      <section className={card} aria-label="Sign-off">
        <h3 className="font-bold text-slate-900">Sign-off</h3>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {(["tenant", "staff"] as const).map((party) => (
            <SignBox
              key={`${party}-${row.netRefund}`}
              party={party}
              defaultName={party === "tenant" ? row.tenantName : staffName}
              signedName={party === "tenant" ? row.tenantSignatureName : row.staffSignatureName}
              signedAt={party === "tenant" ? row.tenantSignedAt : row.staffSignedAt}
              image={party === "tenant" ? row.tenantSignatureData : row.staffSignatureData}
              disabled={!open || busy || dirty}
              onSign={(name, signature) =>
                act({ action: "sign", party, name, signature, expectedNet: row.netRefund })
              }
            />
          ))}
        </div>
        {dirty && open ? (
          <p className="mt-3 text-sm text-amber-800">Save the charges before anyone signs.</p>
        ) : null}
      </section>

      {open ? (
        <form
          className={card}
          onSubmit={(event) => {
            event.preventDefault();
            void act({ action: "complete", refundCode: refund.code, refundDate: refund.date });
          }}
        >
          <h3 className="font-bold text-slate-900">Finish</h3>
          {row.netRefund > 0 ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label={`M-Pesa code of the ${formatKES(row.netRefund)} refund`}>
                <input
                  required
                  className={`${field} num uppercase`}
                  maxLength={10}
                  autoCapitalize="characters"
                  value={refund.code}
                  onChange={(event) => setRefund({ ...refund, code: event.target.value.toUpperCase() })}
                />
              </Field>
              <Field label="Refund date">
                <input
                  required
                  className={field}
                  type="date"
                  value={refund.date}
                  onChange={(event) => setRefund({ ...refund, date: event.target.value })}
                />
              </Field>
            </div>
          ) : null}
          <p className="mt-3 text-sm text-slate-600">
            {bothSigned
              ? "This closes the tenancy, ends the tenant's portal link and marks the unit vacant. It cannot be undone."
              : "Both signatures are needed before the move-out can be completed."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={primaryButton} disabled={busy || !bothSigned || dirty}>
              Complete move-out
            </button>
            <button
              type="button"
              className={quietButton}
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Cancel the move-out of ${row.tenantName}? The tenant stays in the unit.`)) {
                  void act({ action: "cancel" });
                }
              }}
            >
              Cancel move-out
            </button>
          </div>
        </form>
      ) : row.refundMpesaCode ? (
        <p className={`${card} text-sm text-slate-700`}>
          Refund sent {formatShortDate(row.refundDate)}, M-Pesa{" "}
          <strong className="num">{row.refundMpesaCode}</strong>. Completed by {row.completedByName}.
        </p>
      ) : null}
    </div>
  );
}

function SignBox({
  party,
  defaultName,
  signedName,
  signedAt,
  image,
  disabled,
  onSign,
}: {
  party: "tenant" | "staff";
  defaultName: string;
  signedName: string;
  signedAt: string;
  image: string;
  disabled: boolean;
  onSign: (name: string, signature: string) => void;
}) {
  const [name, setName] = useState(defaultName);
  const [value, setValue] = useState<SignatureValue>({
    ...EMPTY_SIGNATURE_VALUE,
    typedSignature: defaultName,
    signatureKind: "typed",
  });
  const title = party === "tenant" ? "Tenant" : "Agency staff";
  if (signedAt) {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
        <p className="text-xs font-semibold text-emerald-900">{title}</p>
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt={`Signature of ${signedName}`} className="my-2 max-h-16 object-contain" />
        ) : null}
        <p className="text-sm font-semibold text-slate-900">{signedName}</p>
        <p className="text-xs text-slate-600">Signed {formatShortDate(signedAt.slice(0, 10))}</p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-hairline p-3">
      <p className="mb-2 text-sm font-semibold text-slate-900">
        {title}
        {party === "staff" ? `: ${defaultName}` : ""}
      </p>
      <SignaturePad
        compact
        value={value}
        onChange={setValue}
        onNameChange={setName}
        defaultName={defaultName}
        disabled={disabled}
      />
      <button
        type="button"
        className={`${primaryButton} mt-3 w-full`}
        disabled={disabled || (!value.signatureUrl && !value.typedSignature.trim())}
        onClick={() => onSign(party === "staff" ? defaultName : name, value.signatureUrl)}
      >
        Sign as {party === "tenant" ? "tenant" : "staff"}
      </button>
    </div>
  );
}
