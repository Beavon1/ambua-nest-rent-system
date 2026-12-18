"use client";

import React, { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import {
  CheckCircle2,
  Printer,
  FileSignature,
  AlertCircle,
  Eraser,
  Calendar,
  Building2,
} from "lucide-react";
import { formatKES, formatShortDate } from "@/lib/format";
import { BrandLogo } from "@/components/BrandLogo";
import { OfficialStamp } from "@/components/OfficialStamp";
import type { Agency } from "@/lib/types";

interface PublicNoticePayload {
  notice: {
    id: string;
    signToken: string;
    noticeDate: string;
    vacateDate: string;
    reason: string;
    depositNotes: string;
    arrearsSnapshot: number;
    noticeBody: string;
    status: string;
    caretakerName: string;
    tenantSignedAt: string;
    tenantSignatureName: string;
    tenantSignatureData: string;
  };
  tenant: {
    fullName: string;
    unitNumber: string;
    phone: string;
  } | null;
  plot: {
    name: string;
    landlordName: string;
    location: string;
  } | null;
  agency: Agency | null;
}

export default function SignVacateNoticePage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? "";

  const [data, setData] = useState<PublicNoticePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [signerName, setSignerName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasDrawn, setHasDrawn] = useState(false);

  const loadNotice = async () => {
    try {
      const res = await fetch(
        `/api/sign/notice/${encodeURIComponent(token)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Signing link not found.");
      setData(json);
      setSignerName(json.tenant?.fullName || "");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load signing link."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/sign/notice/${encodeURIComponent(token)}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(json.error || "Signing link not found.");
        setData(json);
        setSignerName(json.tenant?.fullName || "");
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Could not load signing link."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const getPos = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
    const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startDraw = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { x, y } = getPos(e);
    ctx.strokeStyle = "#064E3B";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
  };

  const moveDraw = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ) => {
    if (!isDrawing) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { x, y } = getPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasDrawn(true);
  };

  const endDraw = () => setIsDrawing(false);

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const handleSignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!signerName.trim()) {
      setSubmitError("Please type your full name to sign.");
      return;
    }
    if (!agreed) {
      setSubmitError("Please tick the confirmation checkbox.");
      return;
    }
    setSubmitting(true);
    try {
      const signatureData =
        hasDrawn && canvasRef.current
          ? canvasRef.current.toDataURL("image/png")
          : "";
      const res = await fetch(
        `/api/sign/notice/${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            signerName: signerName.trim(),
            signatureData,
            agreed,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to sign notice.");
      await loadNotice();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to submit signature."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-sm font-semibold text-slate-500">
        Loading 30-Day Vacate Notice…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <h1 className="mt-3 text-lg font-bold text-slate-900">
          Notice Signing Link Unavailable
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {error || "This link could not be found."}
        </p>
      </div>
    );
  }

  const { notice, tenant, plot, agency } = data;
  const isSigned = notice.status === "signed" || notice.status === "completed";

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* Top Action Strip */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 shadow-xs">
          <div className="flex items-center gap-2.5">
            <FileSignature className="h-5 w-5 text-emerald-800" />
            <div>
              <h1 className="text-sm font-extrabold text-slate-900">
                Online 30-Day Vacate Notice Portal
              </h1>
              <p className="text-[11px] text-slate-500">
                {agency?.name || "Ambua Nest Realty"} · Secure Online Signing
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white hover:bg-[#047857]"
          >
            <Printer className="h-4 w-4" />
            Print / Save PDF
          </button>
        </div>

        {/* Printable Document Card */}
        <div className="printable-sheet rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-9">
          {/* Header */}
          <div className="flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-5 sm:flex-row sm:items-start">
            <div className="flex items-center gap-3.5">
              {agency && <BrandLogo agency={agency} baseSizePx={52} />}
              <div>
                <h2 className="text-xl font-extrabold text-[#064E3B]">
                  {agency?.name || "Ambua Nest Realty"}
                </h2>
                {agency?.displayName && (
                  <p className="text-xs font-bold text-amber-700">
                    {agency.displayName}
                  </p>
                )}
                <p className="text-xs text-slate-500">
                  {agency?.address} · {agency?.phone}
                </p>
              </div>
            </div>
            <div className="text-left sm:text-right">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-bold uppercase ${
                  isSigned
                    ? "bg-emerald-100 text-emerald-900"
                    : "bg-amber-100 text-amber-900"
                }`}
              >
                {isSigned ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Signed & Recorded
                  </>
                ) : (
                  "Awaiting Tenant Signature"
                )}
              </span>
              <p className="mt-1.5 text-xs font-bold text-slate-700">
                30-DAY NOTICE TO VACATE
              </p>
            </div>
          </div>

          {/* Key Dates & Unit Grid */}
          <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-xs sm:grid-cols-4">
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Tenant
              </p>
              <p className="mt-0.5 font-bold text-slate-900">
                {tenant?.fullName || "Tenant"}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Property & Unit
              </p>
              <p className="mt-0.5 flex items-center gap-1 font-bold text-emerald-900">
                <Building2 className="h-3 w-3" />
                {plot?.name} · {tenant?.unitNumber}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Notice Date
              </p>
              <p className="mt-0.5 flex items-center gap-1 font-bold text-slate-900">
                <Calendar className="h-3 w-3 text-slate-400" />
                {formatShortDate(notice.noticeDate)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-red-500 uppercase">
                Effective Vacate Date
              </p>
              <p className="mt-0.5 font-extrabold text-red-700">
                {formatShortDate(notice.vacateDate)}
              </p>
            </div>
          </div>

          {/* Full Notice Text */}
          <div className="mt-5 rounded-2xl border border-slate-200 bg-white p-5">
            <pre className="font-sans text-xs leading-relaxed whitespace-pre-wrap text-slate-800">
              {notice.noticeBody}
            </pre>
          </div>

          {/* Arrears & Deposit Note */}
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950">
            <p className="font-bold">
              Deposit & Arrears Snapshot (Arrears at Notice:{" "}
              <span className="font-numeric">
                {formatKES(notice.arrearsSnapshot, agency?.currency || "KES")}
              </span>
              )
            </p>
            <p className="mt-1">{notice.depositNotes}</p>
          </div>

          {/* Signed Block OR Signing Form */}
          {isSigned ? (
            <div className="mt-6 flex flex-col justify-between gap-6 border-t border-slate-200 pt-6 sm:flex-row sm:items-end">
              <div className="space-y-2">
                <p className="text-[11px] font-bold tracking-wider text-emerald-800 uppercase">
                  Digitally Executed by Tenant
                </p>
                {notice.tenantSignatureData && (
                  <img
                    src={notice.tenantSignatureData}
                    alt="Tenant Signature"
                    className="h-16 max-w-[220px] rounded border border-slate-200 bg-slate-50 object-contain p-1"
                  />
                )}
                <p className="text-sm font-extrabold text-slate-900">
                  {notice.tenantSignatureName}
                </p>
                <p className="text-xs text-slate-500">
                  Signed on {formatShortDate(notice.tenantSignedAt)} ·
                  Dispatched by {notice.caretakerName || "Caretaker"}
                </p>
              </div>
              {agency && (
                <OfficialStamp
                  config={agency}
                  overrideFooter="30-DAY NOTICE RECEIVED"
                  dateText={formatShortDate(notice.tenantSignedAt)}
                  compact
                />
              )}
            </div>
          ) : (
            <form
              onSubmit={handleSignSubmit}
              className="no-print mt-6 space-y-4 rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-5"
            >
              <h3 className="text-sm font-extrabold text-emerald-950">
                Sign Your 30-Day Vacate Notice Online
              </h3>

              {submitError && (
                <div className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                  {submitError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Full Legal Name (Digital Signature)
                </label>
                <input
                  type="text"
                  value={signerName}
                  onChange={(e) => setSignerName(e.target.value)}
                  placeholder="Type your full name"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  required
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700">
                    Draw Signature (Optional — mouse or touch)
                  </label>
                  <button
                    type="button"
                    onClick={clearCanvas}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-900"
                  >
                    <Eraser className="h-3 w-3" />
                    Clear
                  </button>
                </div>
                <canvas
                  ref={canvasRef}
                  width={520}
                  height={130}
                  onMouseDown={startDraw}
                  onMouseMove={moveDraw}
                  onMouseUp={endDraw}
                  onMouseLeave={endDraw}
                  onTouchStart={startDraw}
                  onTouchMove={moveDraw}
                  onTouchEnd={endDraw}
                  className="w-full touch-none rounded-xl border border-slate-300 bg-white"
                />
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[#064E3B]"
                />
                <span>
                  I confirm that I am <strong>{tenant?.fullName}</strong>{" "}
                  occupying Unit <strong>{tenant?.unitNumber}</strong> at{" "}
                  <strong>{plot?.name}</strong> and hereby submit my signed
                  30-Day Notice to Vacate effective{" "}
                  <strong>{formatShortDate(notice.vacateDate)}</strong>.
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-5 py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#047857] disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submitting
                  ? "Submitting Signed Notice…"
                  : "Sign & Submit 30-Day Notice"}
              </button>
            </form>
          )}

          <p className="mt-6 border-t border-slate-100 pt-3 text-center text-[11px] font-medium text-slate-400">
            Powered by Ambua Nest Realty
          </p>
        </div>
      </div>
    </div>
  );
}
