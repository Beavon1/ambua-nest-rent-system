"use client";

/**
 * Caretaker field screen: meter readings and unit photos. Works without a
 * signal; whatever is saved offline uploads when the phone reconnects.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Camera, CloudOff, Droplets, Trash2, Wifi } from "lucide-react";
import { compressPhotos, type CompressedPhoto } from "@/lib/compress-image";
import { STANDARD_INSPECTION_AREAS } from "@/lib/agreement-template";
import { formatKES, formatPeriodLabel, getCurrentPeriod } from "@/lib/format";
import {
  CONSOLE_SCOPE_KEY,
  enqueue,
  flushQueue,
  linkScope,
  listQueued,
  readCache,
  removeQueued,
  sendNow,
  writeCache,
  type QueueItem,
} from "@/lib/offline-queue";
import { MAX_PHOTOS } from "@/lib/submission-meta";
import type { MeterUnit } from "@/lib/water-readings";
import { Field, Pill, card, errorText, field, primaryButton, quietButton } from "./ui-kit";

interface UnitList {
  billingPeriod: string;
  units: MeterUnit[];
  canCorrectPrevious: boolean;
  scope?: string;
}

const CONDITIONS = [
  { id: "good", label: "Good" },
  { id: "fair", label: "Fair" },
  { id: "wear", label: "Worn" },
  { id: "damage", label: "Damaged" },
  { id: "missing", label: "Missing" },
];

/** `token` is set on a caretaker's secure link; without it the login is used. */
export function FieldWork({ token, onChanged }: { token?: string; onChanged?: () => void }) {
  const base = token ? `/api/portal/${encodeURIComponent(token)}` : "/api";
  const [period, setPeriod] = useState(getCurrentPeriod);
  const [data, setData] = useState<UnitList | null>(null);
  const [scope, setScope] = useState("");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [online, setOnline] = useState(true);
  const [tab, setTab] = useState<"water" | "photos">("water");
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    const known = token
      ? await linkScope(token)
      : (localStorage.getItem(CONSOLE_SCOPE_KEY) ?? "");
    let response: Response;
    try {
      response = await fetch(`${base}/water-readings?period=${period}`, { cache: "no-store" });
    } catch {
      setOnline(false);
      setScope(known);
      const saved = known ? await readCache<UnitList>(`${known}|${period}`) : undefined;
      setData(saved ?? null);
      if (!saved) {
        setMessage({
          tone: "bad",
          text: "No signal, and this month's unit list is not on this phone yet. Open this page once with a connection.",
        });
      }
      if (known) setQueue(await listQueued(known));
      return;
    }
    setOnline(true);
    const json = (await response.json().catch(() => ({}))) as UnitList & { error?: string };
    if (!response.ok) {
      setData(null);
      setMessage({
        tone: "bad",
        text:
          response.status === 401
            ? "Your sign-in has ended. Sign in again to upload your work."
            : json.error || "The unit list did not load. Try again.",
      });
      return;
    }
    const current = token ? known : (json.scope ?? "");
    if (!token) localStorage.setItem(CONSOLE_SCOPE_KEY, current);
    setScope(current);
    setData(json);
    await writeCache(`${current}|${period}`, json);
    // Keeps this screen available when there is no signal.
    void navigator.serviceWorker?.ready.then((registration) =>
      registration.active?.postMessage({ type: "cache-field" })
    );
    setQueue(await listQueued(current));
  }, [base, period, token]);

  const sync = useCallback(async () => {
    if (!scope) return;
    const sent = await flushQueue(base, scope);
    setQueue(await listQueued(scope));
    if (sent > 0) {
      setMessage({ tone: "good", text: `${sent} saved ${sent === 1 ? "entry" : "entries"} uploaded.` });
      await load();
      onChanged?.();
    }
  }, [base, load, onChanged, scope]);

  useEffect(() => {
    queueMicrotask(
      () => void load().catch((error) => setMessage({ tone: "bad", text: errorText(error) }))
    );
  }, [load]);

  const waiting = queue.filter((item) => !item.error).length;
  useEffect(() => {
    if (!scope) return;
    const attempt = () => void sync().catch(() => undefined);
    const back = () => {
      setOnline(true);
      attempt();
    };
    const gone = () => setOnline(false);
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    if (waiting > 0) queueMicrotask(attempt);
    // Some phones never fire "online"; keep trying while work is waiting.
    const timer = waiting > 0 ? window.setInterval(attempt, 30_000) : 0;
    return () => {
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
      window.clearInterval(timer);
    };
  }, [scope, sync, waiting]);

  /** Sends now, or keeps the entry on the phone when there is no signal. */
  const save = useCallback(
    async (entry: Pick<QueueItem, "path" | "body" | "label" | "replaceKey">) => {
      const result = await sendNow(base, entry.path, entry.body);
      if (result.state === "refused") throw new Error(result.error);
      if (result.state === "offline") {
        await enqueue({ ...entry, scope });
        setQueue(await listQueued(scope));
        setOnline(navigator.onLine);
        setMessage({ tone: "good", text: `${entry.label} saved on this phone. It will upload by itself.` });
        return;
      }
      setMessage({ tone: "good", text: `${entry.label} saved.` });
      await load();
      onChanged?.();
    },
    [base, load, onChanged, scope]
  );

  const units = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.units ?? []).filter(
      (unit) => !term || `${unit.unitNumber} ${unit.tenantName} ${unit.plotName}`.toLowerCase().includes(term)
    );
  }, [data, search]);
  const metered = units.filter((unit) => !unit.shared);
  const queuedReading = (unit: MeterUnit) =>
    queue.find((item) => item.replaceKey === `water|${unit.tenantId}|${period}`);
  const done = metered.filter((unit) => unit.currentReading !== null || queuedReading(unit)).length;

  return (
    <section className="space-y-3" aria-label="Field work">
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900">Field work</h2>
          <div className="flex items-center gap-2">
            {waiting > 0 ? <Pill tone="warn">{waiting} waiting to upload</Pill> : null}
            <Pill tone={online ? "good" : "neutral"}>
              {online ? (
                <Wifi className="mr-1 h-3.5 w-3.5" aria-hidden />
              ) : (
                <CloudOff className="mr-1 h-3.5 w-3.5" aria-hidden />
              )}
              {online ? "Online" : "No signal"}
            </Pill>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {(["water", "photos"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={`tap-target inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold ${
                tab === id
                  ? "border-forest bg-forest text-white"
                  : "border-hairline-strong bg-white text-slate-700"
              }`}
            >
              {id === "water" ? (
                <Droplets className="h-4 w-4" aria-hidden />
              ) : (
                <Camera className="h-4 w-4" aria-hidden />
              )}
              {id === "water" ? "Water readings" : "Unit photos"}
            </button>
          ))}
        </div>
      </div>

      {message ? (
        <p
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm ${
            message.tone === "good"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {message.text}
        </p>
      ) : null}

      {queue
        .filter((item) => item.error)
        .map((item) => (
          <div key={item.id} className={`${card} flex items-start justify-between gap-3 border-rose-200`}>
            <p className="text-sm text-slate-700">
              <strong className="text-slate-900">{item.label}</strong> was not accepted. {item.error}
            </p>
            <button
              type="button"
              className={quietButton}
              onClick={async () => {
                await removeQueued(item.id);
                setQueue(await listQueued(scope));
              }}
            >
              Discard
            </button>
          </div>
        ))}

      {data ? (
        tab === "water" ? (
          <>
            <div className={`${card} grid grid-cols-2 gap-3`}>
              <Field label="Billing month">
                <input
                  className={field}
                  type="month"
                  max={getCurrentPeriod()}
                  value={period}
                  onChange={(event) => event.target.value && setPeriod(event.target.value)}
                />
              </Field>
              <Field label="Find a unit">
                <input
                  className={field}
                  type="search"
                  placeholder="Unit or tenant"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </Field>
              <p className="num col-span-2 text-sm text-slate-600">
                {done} of {metered.length} meters read for {formatPeriodLabel(period)}
              </p>
            </div>
            {metered.map((unit) => (
              <ReadingRow
                key={`${unit.tenantId}-${period}-${unit.currentReading}`}
                unit={unit}
                period={period}
                queued={queuedReading(unit)}
                canCorrectPrevious={data.canCorrectPrevious}
                onSave={save}
              />
            ))}
            {metered.length === 0 ? (
              <p className={`${card} py-8 text-center text-sm text-slate-600`}>
                {search
                  ? "No unit matches your search."
                  : units.length
                    ? "These units share one water meter. The office enters that bill."
                    : "There are no occupied units to read."}
              </p>
            ) : null}
          </>
        ) : (
          <PhotoForm units={data.units} onSave={save} />
        )
      ) : null}
    </section>
  );
}

export type Save = (entry: Pick<QueueItem, "path" | "body" | "label" | "replaceKey">) => Promise<void>;

export function ReadingRow({
  unit,
  period,
  queued,
  canCorrectPrevious,
  onSave,
}: {
  unit: MeterUnit;
  period: string;
  queued?: QueueItem;
  canCorrectPrevious: boolean;
  onSave: Save;
}) {
  const [current, setCurrent] = useState(
    String(queued?.body.currentReading ?? unit.currentReading ?? "")
  );
  const [previous, setPrevious] = useState(
    String(queued?.body.previousReading ?? unit.previousReading ?? "")
  );
  const [fee, setFee] = useState(unit.feeCharged);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const from = Number(previous);
  const to = Number(current);
  const ready = previous !== "" && current !== "" && to >= from;
  const used = Math.round((to - from) * 1000) / 1000;
  const total = used * unit.ratePerUnit + (fee ? unit.flatFee : 0);
  const editPrevious = unit.previousReading === null || canCorrectPrevious;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!ready) {
      return setError(
        previous === "" ? "Enter the previous reading first." : "The reading is below the previous one. Check the meter."
      );
    }
    setBusy(true);
    try {
      await onSave({
        path: "/water-readings",
        label: `Unit ${unit.unitNumber} reading`,
        replaceKey: `water|${unit.tenantId}|${period}`,
        body: {
          tenantId: unit.tenantId,
          billingPeriod: period,
          currentReading: to,
          ...(editPrevious ? { previousReading: from } : {}),
          includeFlatFee: fee,
        },
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={card}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-slate-900">Unit {unit.unitNumber}</p>
          <p className="truncate text-xs text-slate-500">
            {unit.tenantName} · {unit.plotName}
          </p>
        </div>
        {queued && !queued.error ? (
          <Pill tone="warn">On this phone</Pill>
        ) : unit.currentReading !== null ? (
          <Pill tone="good">{formatKES(unit.amount)} billed</Pill>
        ) : (
          <Pill tone="neutral">Not read</Pill>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Previous">
          <input
            className={`${field} num`}
            inputMode="decimal"
            type="number"
            step="any"
            min="0"
            value={previous}
            disabled={!editPrevious}
            onChange={(event) => setPrevious(event.target.value)}
          />
        </Field>
        <Field label="Meter now">
          <input
            className={`${field} num`}
            inputMode="decimal"
            type="number"
            step="any"
            min="0"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <button className={`${primaryButton} col-span-2 sm:col-span-1`} disabled={busy || current === ""}>
          {busy ? "Saving…" : "Save reading"}
        </button>
      </div>
      {unit.flatFee > 0 ? (
        <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="h-5 w-5 accent-emerald-800"
            checked={fee}
            onChange={(event) => setFee(event.target.checked)}
          />
          Add {unit.flatFeeLabel || "service fee"}, {formatKES(unit.flatFee)}
        </label>
      ) : null}
      {ready ? (
        <p className="num mt-2 text-sm text-slate-600">
          {used.toLocaleString("en-KE")} units × {formatKES(unit.ratePerUnit)}
          {fee && unit.flatFee > 0 ? ` + ${formatKES(unit.flatFee)}` : ""} ={" "}
          <strong className="text-slate-900">{formatKES(total)}</strong>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm font-medium text-rose-700">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** With `fixedPhase` the unit and the occasion are already decided. */
export function PhotoForm({
  units,
  onSave,
  fixedPhase,
}: {
  units: Array<Pick<MeterUnit, "tenantId" | "unitNumber" | "plotName" | "tenantName">>;
  onSave: Save;
  fixedPhase?: "move_in" | "move_out";
}) {
  const [tenantId, setTenantId] = useState(units.length === 1 ? units[0].tenantId : "");
  const [phase, setPhase] = useState<"move_in" | "move_out">(fixedPhase ?? "move_in");
  const [area, setArea] = useState<string>(STANDARD_INSPECTION_AREAS[0]);
  const [condition, setCondition] = useState("good");
  const [notes, setNotes] = useState("");
  const [photos, setPhotos] = useState<CompressedPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unit = units.find((entry) => entry.tenantId === tenantId);

  const pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    setBusy(true);
    try {
      const added = await compressPhotos(files);
      setPhotos((prev) => [...prev, ...added].slice(0, MAX_PHOTOS));
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!unit) return setError("Choose the unit.");
    if (photos.length === 0) return setError("Take at least one photo.");
    setBusy(true);
    setError("");
    try {
      await onSave({
        path: "/unit-photos",
        label: `Unit ${unit.unitNumber} ${area.toLowerCase()} photos`,
        replaceKey: "",
        body: {
          tenantId,
          phase,
          areaLabel: area,
          conditionStatus: condition,
          notes,
          photos: photos.map(({ id, dataUrl, name }) => ({ id, dataUrl, name })),
          clientRef: crypto.randomUUID(),
        },
      });
      setPhotos([]);
      setNotes("");
      setCondition("good");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${card} space-y-3`}>
      <div className="grid gap-3 sm:grid-cols-2">
        {fixedPhase ? null : (
          <>
        <Field label="Unit">
          <select className={field} value={tenantId} onChange={(event) => setTenantId(event.target.value)}>
            <option value="">Choose unit</option>
            {units.map((entry) => (
              <option key={entry.tenantId} value={entry.tenantId}>
                {entry.plotName} · {entry.unitNumber} · {entry.tenantName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="When">
          <select
            className={field}
            value={phase}
            onChange={(event) => setPhase(event.target.value as typeof phase)}
          >
            <option value="move_in">Moving in</option>
            <option value="move_out">Moving out</option>
          </select>
        </Field>
          </>
        )}
        <Field label="Area">
          <select className={field} value={area} onChange={(event) => setArea(event.target.value)}>
            {STANDARD_INSPECTION_AREAS.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
        </Field>
        <Field label="Condition">
          <select className={field} value={condition} onChange={(event) => setCondition(event.target.value)}>
            {CONDITIONS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Notes (optional)">
        <input
          className={field}
          value={notes}
          maxLength={1000}
          onChange={(event) => setNotes(event.target.value)}
        />
      </Field>
      <div className="grid grid-cols-3 gap-2">
        {photos.map((photo, index) => (
          <div key={photo.id} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.dataUrl} alt={`Photo ${index + 1}`} className="aspect-square w-full rounded-lg object-cover" />
            <button
              type="button"
              aria-label={`Remove photo ${index + 1}`}
              onClick={() => setPhotos((prev) => prev.filter((entry) => entry.id !== photo.id))}
              className="absolute top-1 right-1 rounded-full bg-white p-2.5 text-rose-700 shadow"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
        ))}
        {photos.length < MAX_PHOTOS ? (
          <label className="flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-hairline-strong text-xs font-semibold text-slate-600 focus-within:ring-2 focus-within:ring-accent">
            <Camera className="h-6 w-6" aria-hidden />
            Take photo
            <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={pick} />
          </label>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-rose-700">
          {error}
        </p>
      ) : null}
      <button className={`${primaryButton} w-full sm:w-auto`} disabled={busy}>
        {busy ? "Working…" : "Save photos"}
      </button>
    </form>
  );
}
