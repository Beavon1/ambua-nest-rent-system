"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Loader2, Upload } from "lucide-react";
import type { PortalConditionPhoto, PortalConditionUnit } from "@/lib/move-in-photos";
import { compressPhotos } from "@/lib/compress-image";
import { STANDARD_INSPECTION_AREAS } from "@/lib/agreement-template";
import { readJson } from "./LedgerDialog";

/** "Added post-signing by Jane on 22 Dec 2026, 10:15" */
export function PostSigningBadge({ by, at }: { by: string; at: string }) {
  const when = new Date(at);
  return (
    <span className="inline-block rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-tight text-amber-950">
      Added post-signing by {by || "staff"}
      {Number.isNaN(when.getTime())
        ? ""
        : ` on ${when.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}`}
    </span>
  );
}

/**
 * Move-in condition photos on a private portal link. Tenants acknowledge them,
 * landlords read them, caretakers can add more (also after signing).
 */
export function PortalConditionPhotos({
  token,
  role,
  units,
}: {
  token: string;
  role: "tenant" | "landlord" | "caretaker";
  /** Caretaker only: units that can receive photos. */
  units?: Array<{ tenantId: string; label: string }>;
}) {
  const endpoint = `/api/portal/${encodeURIComponent(token)}/condition-photos`;
  const [list, setList] = useState<PortalConditionUnit[] | null>(null);
  const [openId, setOpenId] = useState("");
  const [photos, setPhotos] = useState<Record<string, PortalConditionPhoto[]>>({});
  const [target, setTarget] = useState("");
  const [area, setArea] = useState<string>(STANDARD_INSPECTION_AREAS[0]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const loadPhotos = useCallback(
    async (tenantId: string) => {
      const json = await readJson<{ photos: PortalConditionPhoto[] }>(
        await fetch(`${endpoint}?tenantId=${encodeURIComponent(tenantId)}`, { cache: "no-store" }),
        "Could not load the photos."
      );
      setPhotos((prev) => ({ ...prev, [tenantId]: json.photos }));
    },
    [endpoint]
  );

  const load = useCallback(async () => {
    try {
      const json = await readJson<{ units: PortalConditionUnit[] }>(
        await fetch(endpoint, { cache: "no-store" }),
        "Could not load the photos."
      );
      setList(json.units);
      if (role === "tenant" && json.units[0]) {
        setOpenId(json.units[0].tenantId);
        await loadPhotos(json.units[0].tenantId);
      }
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof Error ? err.message : "Could not load the photos.",
      });
    }
  }, [endpoint, loadPhotos, role]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const toggle = async (tenantId: string) => {
    if (openId === tenantId) return setOpenId("");
    setOpenId(tenantId);
    if (photos[tenantId]) return;
    try {
      await loadPhotos(tenantId);
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof Error ? err.message : "Could not load the photos.",
      });
    }
  };

  const post = async (payload: object, done: string, tenantId: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await readJson(
        await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        "That did not go through. Try again."
      );
      setMessage({ ok: true, text: done });
      if (tenantId) await loadPhotos(tenantId);
      await load();
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof Error ? err.message : "That did not go through. Try again.",
      });
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length || !target) return;
    setBusy(true);
    try {
      const compressed = await compressPhotos(Array.from(files));
      await post(
        {
          action: "append",
          tenantId: target,
          areaLabel: area,
          photos: compressed.map(({ id, dataUrl, name }) => ({ id, dataUrl, name })),
        },
        `${compressed.length} photo${compressed.length === 1 ? "" : "s"} added.`,
        target
      );
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof Error ? err.message : "Could not prepare the photos.",
      });
      setBusy(false);
    }
  };

  // Nothing to show: stay out of the way for tenants and landlords.
  if (role !== "caretaker" && !message && (!list || list.length === 0)) return null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <Camera className="h-4 w-4 text-[#064E3B]" /> Move-in condition photos
      </h2>

      {role === "caretaker" && (
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <select
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            aria-label="Unit"
            className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm"
          >
            <option value="">Choose the unit…</option>
            {units?.map((unit) => (
              <option key={unit.tenantId} value={unit.tenantId}>
                {unit.label}
              </option>
            ))}
          </select>
          <select
            value={area}
            onChange={(event) => setArea(event.target.value)}
            aria-label="Room or item"
            className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm"
          >
            {STANDARD_INSPECTION_AREAS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!target || busy}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Add photos
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => void upload(event.target.files)}
          />
          <p className="text-xs text-slate-500 sm:col-span-3">
            Up to 3 photos at a time. You can add photos after the agreement is signed; the signed
            agreement does not change.
          </p>
        </div>
      )}

      {message && (
        <p
          role="status"
          className={`mt-3 text-xs font-semibold ${message.ok ? "text-emerald-800" : "text-red-700"}`}
        >
          {message.text}
        </p>
      )}

      <ul className="mt-3 divide-y divide-slate-100">
        {list?.map((unit) => (
          <li key={unit.tenantId} className="py-2.5">
            {role !== "tenant" && (
              <button
                type="button"
                onClick={() => void toggle(unit.tenantId)}
                aria-expanded={openId === unit.tenantId}
                className="flex w-full items-center justify-between gap-2 text-left text-xs"
              >
                <span className="font-semibold text-slate-900">
                  Unit {unit.unitNumber} · {unit.tenantName}
                </span>
                <span className="text-slate-500">
                  {unit.photoCount} photo{unit.photoCount === 1 ? "" : "s"}
                  {unit.ackAt && " · acknowledged"}
                </span>
              </button>
            )}
            {openId === unit.tenantId && (
              <div className={role === "tenant" ? "" : "mt-3"}>
                {!photos[unit.tenantId] ? (
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {photos[unit.tenantId].map((photo) => (
                      <figure key={photo.id}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photo.photoUrl}
                          alt={`${photo.areaLabel}, Unit ${unit.unitNumber}`}
                          className="aspect-[4/3] w-full rounded-lg border border-slate-200 object-cover"
                        />
                        <figcaption className="mt-1 space-y-1 text-[11px] text-slate-600">
                          <span className="block font-semibold text-slate-800">
                            {photo.areaLabel}
                          </span>
                          {photo.notes && <span className="block">{photo.notes}</span>}
                          {photo.addedPostSigning && (
                            <PostSigningBadge by={photo.uploadedByName} at={photo.createdAt} />
                          )}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
                {role === "tenant" && unit.ackAt && (
                  <p className="mt-3 flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                    <CheckCircle2 className="h-4 w-4" />
                    You acknowledged these photos on{" "}
                    {new Date(unit.ackAt).toLocaleDateString("en-KE", { dateStyle: "medium" })}
                  </p>
                )}
                {role === "tenant" && !unit.ackAt && unit.ackRequestedAt && (
                  <div className="mt-3 rounded-xl bg-emerald-50 p-3">
                    <p className="text-xs text-emerald-950">
                      Your agency asked you to confirm that you have seen these photos.
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void post({ action: "acknowledge" }, "Thank you. Your confirmation is saved.", "")
                      }
                      className="mt-2 rounded-xl bg-[#064E3B] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      I have seen these photos
                    </button>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
