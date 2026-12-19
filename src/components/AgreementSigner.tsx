"use client";

import React from "react";
import { CheckCircle2, Loader2, PenLine } from "lucide-react";

/**
 * Landlord e-signature pad.
 *
 * Supports a drawn signature (canvas → PNG data URL) and a typed one. On submit
 * the token is burned server-side and the immutable document hash is returned
 * so the signer can quote it later.
 */
export function AgreementSigner({
  agreementId,
  token,
  defaultName,
  defaultPhone,
}: {
  agreementId: string;
  token: string;
  defaultName: string;
  defaultPhone: string;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const drawing = React.useRef(false);
  const [method, setMethod] = React.useState<"typed" | "drawn">("typed");
  const [typedName, setTypedName] = React.useState(defaultName);
  const [phone, setPhone] = React.useState(defaultPhone);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<{ hash: string; signedAt: string } | null>(null);

  const begin = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawing.current = true;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#064E3B";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(event.clientX - rect.left, event.clientY - rect.top);
  };

  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    ctx.lineTo(event.clientX - rect.left, event.clientY - rect.top);
    ctx.stroke();
  };

  const end = () => {
    drawing.current = false;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const signatureData =
        method === "drawn"
          ? canvasRef.current?.toDataURL("image/png") ?? ""
          : typedName.trim();
      const response = await fetch(`/api/landlord-agreements/${encodeURIComponent(agreementId)}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          signerName: typedName,
          signerPhone: phone,
          signatureData,
          signatureMethod: method,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { documentHash?: string; signedAt?: string; error?: string }
        | null;
      if (!response.ok) {
        setError(data?.error || "The signature did not go through.");
        return;
      }
      setDone({ hash: data?.documentHash ?? "", signedAt: data?.signedAt ?? "" });
    } catch {
      setError("Network problem — try again.");
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4">
        <p className="flex items-center gap-1.5 text-sm font-extrabold text-emerald-900">
          <CheckCircle2 className="h-4 w-4" /> Agreement signed
        </p>
        <p className="mt-1 text-[11px] text-emerald-900/80">
          Both copies now carry this immutable hash. Quote it if you ever need to prove the
          signed document.
        </p>
        <p className="mt-2 break-all rounded-lg bg-white px-2 py-1.5 font-mono text-[10px] text-slate-700">
          {done.hash || "hash unavailable"}
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          className="mt-3 rounded-xl bg-[#064E3B] px-3 py-2 text-[12px] font-bold text-white"
        >
          Print / Save stamped A4 copy
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <p className="text-sm font-extrabold text-slate-900">Sign this agreement</p>
      <div className="mt-2 flex gap-1.5">
        {(["typed", "drawn"] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setMethod(option)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold ring-1 ${
              method === option
                ? "bg-[#064E3B] text-white ring-[#064E3B]"
                : "bg-white text-slate-600 ring-slate-200"
            }`}
          >
            <PenLine className="h-3 w-3" /> {option === "typed" ? "Type name" : "Draw signature"}
          </button>
        ))}
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Full name</span>
          <input
            className="mt-1 w-full rounded-xl border border-slate-300 px-2.5 py-2 text-[12px]"
            value={typedName}
            onChange={(event) => setTypedName(event.target.value)}
            maxLength={120}
          />
        </label>
        <label className="block">
          <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Phone / ID ref</span>
          <input
            className="mt-1 w-full rounded-xl border border-slate-300 px-2.5 py-2 text-[12px]"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={30}
          />
        </label>
      </div>

      {method === "drawn" && (
        <div className="mt-2">
          <canvas
            ref={canvasRef}
            width={520}
            height={140}
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={end}
            onPointerLeave={end}
            className="w-full touch-none rounded-xl border border-dashed border-slate-300 bg-slate-50"
          />
          <button type="button" onClick={clear} className="mt-1 text-[10px] font-bold text-slate-500 underline">
            Clear
          </button>
        </div>
      )}

      {error && <p className="mt-2 text-[11px] font-semibold text-rose-700">{error}</p>}

      <button
        type="button"
        disabled={busy || typedName.trim().length < 3}
        onClick={() => void submit()}
        className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-3 py-2 text-[12px] font-bold text-white disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
        Sign &amp; lock the agreement
      </button>
      <p className="mt-1 text-[10px] text-slate-400">
        Signing records your name, phone, time (EAT) and a SHA-256 hash of the agreement body.
      </p>
    </div>
  );
}
