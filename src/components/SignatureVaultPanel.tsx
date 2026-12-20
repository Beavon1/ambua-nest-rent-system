"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Stamp,
} from "lucide-react";
import { DigitalStamp } from "./DigitalStamp";
import { EMPTY_SIGNATURE_VALUE, SignaturePad, type SignatureValue } from "./SignaturePad";
import {
  EMPTY_STAMP,
  stampSnapshot,
  type SignatureVaultEntry,
  type StampMode,
  type StampSnapshot,
} from "@/lib/signature-types";

/**
 * Signature & stamp vault panel.
 *
 * Rendered twice:
 *   • `mode="agency"`  — the Managing Agent signature + agency stamp (Settings → Signatures)
 *   • `mode="landlord"` — one landlord's signature + their own custom stamp, either
 *     edited by the agency owner (Settings) or self-service in the landlord portal
 *     (`portalToken` set).
 *
 * The stamp is exactly what prints on agreements and Stage-3 receipt sign-offs, so
 * the preview here is the real component that renders on paper.
 */

interface SaveBody {
  signerType: "agency" | "landlord";
  signerKey?: string;
  signerName: string;
  signatureTitle: string;
  signatureUrl: string;
  signatureKind: SignatureValue["signatureKind"];
  typedSignature: string;
  stamp: StampSnapshot;
}

function toSignatureValue(entry: SignatureVaultEntry | null): SignatureValue {
  if (!entry) return EMPTY_SIGNATURE_VALUE;
  const kind: SignatureValue["signatureKind"] =
    entry.signatureKind === "drawn" || entry.signatureKind === "uploaded" || entry.signatureKind === "typed"
      ? entry.signatureKind
      : entry.signatureUrl
        ? "drawn"
        : entry.typedSignature
          ? "typed"
          : "";
  return {
    signatureUrl: entry.signatureUrl,
    typedSignature: entry.typedSignature,
    signatureKind: kind,
  };
}

export function SignatureVaultPanel({
  mode,
  portalToken,
  landlordName = "",
  landlordOptions = [],
  defaultEntityName = "",
  defaultTitle = "",
  canEdit = true,
  onToast,
}: {
  mode: "agency" | "landlord";
  portalToken?: string;
  landlordName?: string;
  landlordOptions?: string[];
  defaultEntityName?: string;
  defaultTitle?: string;
  canEdit?: boolean;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [entry, setEntry] = useState<SignatureVaultEntry | null>(null);
  const [signature, setSignature] = useState<SignatureValue>(EMPTY_SIGNATURE_VALUE);
  const [signerName, setSignerName] = useState("");
  const [signatureTitle, setSignatureTitle] = useState(defaultTitle);
  const [stamp, setStamp] = useState<StampSnapshot>({
    ...EMPTY_STAMP,
    entityName: defaultEntityName,
    mode: "vector",
  });
  const [selectedLandlord, setSelectedLandlord] = useState(landlordName);

  const endpoint =
    mode === "landlord" && portalToken
      ? `/api/portal/${encodeURIComponent(portalToken)}/signature`
      : "/api/signatures";

  const applyEntry = useCallback(
    (next: SignatureVaultEntry | null) => {
      setEntry(next);
      setSignature(toSignatureValue(next));
      setSignerName(next?.signerName ?? (mode === "landlord" ? selectedLandlord : defaultEntityName));
      setSignatureTitle(next?.signatureTitle ?? defaultTitle);
      setStamp(
        next && next.stamp.mode !== "none"
          ? { ...next.stamp }
          : {
              ...EMPTY_STAMP,
              entityName: defaultEntityName,
              mode: "vector",
            }
      );
    },
    [defaultEntityName, defaultTitle, mode, selectedLandlord]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url =
        mode === "landlord" && !portalToken && selectedLandlord
          ? `${endpoint}?signerType=landlord&signerKey=${encodeURIComponent(selectedLandlord)}`
          : endpoint;
      const res = await fetch(url, { cache: "no-store" });
      const data = (await res.json()) as {
        agency?: SignatureVaultEntry | null;
        entry?: SignatureVaultEntry | null;
        landlordName?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to load the signature vault");
      if (mode === "agency") {
        applyEntry(data.agency ?? null);
      } else {
        if (data.landlordName) setSelectedLandlord(data.landlordName);
        applyEntry(data.entry ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load the signature vault");
    } finally {
      setLoading(false);
    }
  }, [applyEntry, endpoint, mode, portalToken, selectedLandlord]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: SaveBody = {
        signerType: mode,
        signerKey: mode === "landlord" ? selectedLandlord : undefined,
        signerName: signerName.trim(),
        signatureTitle: signatureTitle.trim(),
        signatureUrl: signature.signatureUrl,
        signatureKind: signature.signatureKind,
        typedSignature: signature.typedSignature,
        stamp,
      };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { entry?: SignatureVaultEntry; error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to save the signature");
      if (data.entry) applyEntry(data.entry);
      setNotice("Signature and stamp saved.");
      onToast?.("success", "Signature and stamp saved.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to save the signature";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy(false);
    }
  };

  const patchStamp = (patch: Partial<StampSnapshot>) =>
    setStamp((prev) => stampSnapshot({ ...prev, ...patch }));

  const stampPreview = stampSnapshot(stamp);
  const readOnly = !canEdit;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-700" />
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              {mode === "agency" ? "Managing Agent signature & agency stamp" : "Landlord signature & custom stamp"}
            </h2>
            <p className="text-[11px] text-slate-500">
              {mode === "agency"
                ? "Printed automatically on every approved A4 and 80mm receipt."
                : "Used for management agreements and Stage-3 receipt sign-off (e.g. BENOM ENTERPRISES)."}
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

      {mode === "landlord" && !portalToken && (
        <div className="mb-3">
          <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
            Landlord
          </label>
          <select
            value={selectedLandlord}
            onChange={(event) => setSelectedLandlord(event.target.value)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200"
          >
            <option value="">Choose a landlord…</option>
            {landlordOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}

      {loading ? (
        <p className="flex items-center gap-2 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                  Signer full name
                </label>
                <input
                  value={signerName}
                  disabled={readOnly}
                  onChange={(event) => setSignerName(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100"
                  placeholder={mode === "agency" ? "e.g. Benedict Nyatangi" : selectedLandlord || "Landlord name"}
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                  Title on signature
                </label>
                <input
                  value={signatureTitle}
                  disabled={readOnly}
                  onChange={(event) => setSignatureTitle(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100"
                  placeholder="Authorized Managing Agent"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                Signature
              </label>
              <SignaturePad
                value={signature}
                onChange={setSignature}
                defaultName={signerName}
                onNameChange={(name) => {
                  if (!signerName.trim()) setSignerName(name);
                }}
                disabled={readOnly}
                compact
              />
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <div className="mb-2 flex items-center gap-1.5">
                <Stamp className="h-3.5 w-3.5 text-slate-600" />
                <p className="text-[11px] font-extrabold text-slate-700">Digital stamp</p>
              </div>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "none" as StampMode, label: "No stamp" },
                    { id: "vector" as StampMode, label: "Generated seal" },
                    { id: "image" as StampMode, label: "Uploaded PNG" },
                  ]
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    disabled={readOnly}
                    onClick={() => patchStamp({ mode: option.id })}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                      stamp.mode === option.id
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    } disabled:opacity-50`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {stamp.mode === "vector" && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Entity name
                    </label>
                    <input
                      value={stamp.entityName}
                      disabled={readOnly}
                      onChange={(event) => patchStamp({ entityName: event.target.value })}
                      placeholder="BENOM ENTERPRISES"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Tagline
                    </label>
                    <input
                      value={stamp.tagline}
                      disabled={readOnly}
                      onChange={(event) => patchStamp({ tagline: event.target.value })}
                      placeholder="PROPERTY OWNER"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Registration / ID
                    </label>
                    <input
                      value={stamp.registration}
                      disabled={readOnly}
                      onChange={(event) => patchStamp({ registration: event.target.value })}
                      placeholder="REG 12345"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Box text
                    </label>
                    <input
                      value={stamp.boxText}
                      disabled={readOnly}
                      onChange={(event) => patchStamp({ boxText: event.target.value })}
                      placeholder="LANDLORD APPROVED"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500 disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Ink colour
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={/^#[0-9a-fA-F]{6}$/.test(stamp.color) ? stamp.color : "#064E3B"}
                        disabled={readOnly}
                        onChange={(event) => patchStamp({ color: event.target.value.toUpperCase() })}
                        className="h-8 w-12 cursor-pointer rounded border border-slate-300"
                      />
                      <span className="font-mono text-[11px] text-slate-600">{stampPreview.color}</span>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                      Rotation {Math.round(stamp.rotation)}°
                    </label>
                    <input
                      type="range"
                      min={-20}
                      max={20}
                      step={1}
                      value={stamp.rotation}
                      disabled={readOnly}
                      onChange={(event) => patchStamp({ rotation: Number(event.target.value) })}
                      className="w-full"
                    />
                  </div>
                </div>
              )}

              {stamp.mode === "image" && (
                <div className="space-y-1.5">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={readOnly}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      if (file.size > 800_000) {
                        setError("Stamp image is too large — keep it under 800 KB.");
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () =>
                        patchStamp({ mode: "image", imageUrl: String(reader.result || "") });
                      reader.readAsDataURL(file);
                    }}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] file:mr-2 file:rounded-md file:border-0 file:bg-emerald-600 file:px-2 file:py-1 file:text-[11px] file:font-bold file:text-white"
                  />
                  <p className="text-[10px] text-slate-500">Transparent PNG of the company stamp, under 800 KB.</p>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-3">
            <p className="text-[10px] font-bold tracking-wide text-slate-500 uppercase">Live preview</p>
            <div className="flex min-h-[120px] min-w-[200px] items-end justify-center gap-2">
              {signature.signatureUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={signature.signatureUrl}
                  alt="Signature preview"
                  className="max-h-16 max-w-[150px] object-contain mix-blend-multiply"
                />
              ) : signature.typedSignature ? (
                <span
                  className="text-xl italic text-[#064E3B]"
                  style={{
                    fontFamily:
                      '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", Georgia, serif',
                  }}
                >
                  {signature.typedSignature}
                </span>
              ) : (
                <span className="text-[11px] text-slate-400">No signature yet</span>
              )}
            </div>
            <DigitalStamp stamp={stampPreview} size={132} dateText="SIGNED" />
            <p className="max-w-[190px] text-center text-[10px] text-slate-500">
              {signerName.trim() || "Signer"} · {signatureTitle.trim() || "Signatory"}
            </p>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </p>
      )}

      {!readOnly && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || !signerName.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save signature & stamp
          </button>
          {entry?.savedAt && (
            <span className="text-[10px] text-slate-500">
              Last saved {new Date(entry.savedAt).toLocaleString("en-KE")}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
