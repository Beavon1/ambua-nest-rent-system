"use client";

import React, { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import {
  CheckCircle2,
  Printer,
  FileText,
  AlertCircle,
  Upload,
  Eraser,
  Lock,
} from "lucide-react";
import { formatKES, formatShortDate } from "@/lib/format";
import { BrandLogo } from "@/components/BrandLogo";
import { OfficialStamp } from "@/components/OfficialStamp";
import type { Agency } from "@/lib/types";

interface PublicAgreementPayload {
  agreement: {
    id: string;
    startDate: string;
    endDate: string;
    monthlyRent: number;
    depositAmount: number;
    status: string;
    terms: string;
    workflowStage: string;
    caretakerApprovedAt: string;
    caretakerApprovedBy: string;
    agentStampedAt: string;
    agentStampedBy: string;
    landlordStampedAt: string;
    landlordStampedBy: string;
    landlordStampLabel: string;
    tenantSignedAt: string;
    tenantSignMethod: string;
    tenantSignatureName: string;
    tenantSignatureData: string;
    signedFileName: string;
    signedFileUrl: string;
    agreementDate?: string;
    rentDueDay?: number;
    rentDueTime?: string;
    lockoutPenalty?: number;
    agreementFee?: number;
    noticePeriodDays?: number;
    isLocked?: boolean;
    lockedAt?: string;
    version: number;
  };
  inspectionPhotos?: Array<{
    id: string;
    phase: string;
    areaLabel: string;
    photoUrl: string;
    conditionStatus: string;
    notes: string;
  }>;
  tenant: {
    fullName: string;
    unitNumber: string;
    phone: string;
    idNumber: string;
  } | null;
  plot: {
    name: string;
    landlordName: string;
    location: string;
  } | null;
  agency: Agency | null;
}

export default function SignAgreementPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? "";

  const [data, setData] = useState<PublicAgreementPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<"online" | "offline_upload">("online");
  const [signerName, setSignerName] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileDataUrl, setFileDataUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasDrawn, setHasDrawn] = useState(false);

  const loadAgreement = async () => {
    try {
      const res = await fetch(
        `/api/sign/agreement/${encodeURIComponent(token)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Agreement link not found.");
      setData(json);
      setSignerName(json.tenant?.fullName || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load agreement.");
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
          `/api/sign/agreement/${encodeURIComponent(token)}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(json.error || "Agreement link not found.");
        setData(json);
        setSignerName(json.tenant?.fullName || "");
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Could not load agreement."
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

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => setFileDataUrl(String(reader.result || ""));
    reader.readAsDataURL(file);
  };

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

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!signerName.trim()) {
      setSubmitError("Please enter your full name.");
      return;
    }
    if (mode === "offline_upload" && !fileDataUrl) {
      setSubmitError("Please select your signed agreement PDF or scan.");
      return;
    }

    setSubmitting(true);
    try {
      const signatureData =
        mode === "online" && hasDrawn && canvasRef.current
          ? canvasRef.current.toDataURL("image/png")
          : "";
      const res = await fetch(
        `/api/sign/agreement/${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            signerName: signerName.trim(),
            signatureData,
            signedFileName: fileName,
            signedFileUrl: fileDataUrl,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not submit signature.");
      await loadAgreement();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Submission failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-sm font-semibold text-slate-500">
        Loading Tenancy Agreement…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <h1 className="mt-3 text-lg font-bold text-slate-900">
          Agreement Link Unavailable
        </h1>
        <p className="mt-1 text-sm text-slate-500">{error}</p>
      </div>
    );
  }

  const { agreement, tenant, plot, agency, inspectionPhotos = [] } = data;
  const isExecuted = Boolean(
    agreement.isLocked || agreement.workflowStage === "executed"
  );

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 shadow-xs">
          <div className="flex items-center gap-2.5">
            <FileText className="h-5 w-5 text-emerald-800" />
            <div>
              <h1 className="text-sm font-extrabold text-slate-900">
                Tenancy Agreement Signing Portal (v{agreement.version})
              </h1>
              <p className="text-[11px] text-slate-500">
                Sign online or download, sign offline & upload your signed copy
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2 text-xs font-bold text-white hover:bg-[#047857]"
          >
            <Printer className="h-4 w-4" />
            Download / Print Copy
          </button>
        </div>

        <div className="printable-sheet rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-9">
          <div className="flex flex-col justify-between gap-4 border-b-2 border-[#064E3B] pb-5 sm:flex-row">
            <div className="flex items-center gap-3.5">
              {agency && <BrandLogo agency={agency} baseSizePx={52} />}
              <div>
                <h2 className="text-xl font-extrabold text-[#064E3B]">
                  {agency?.name || "Ambua Nest Realty"}
                </h2>
                <p className="text-xs font-bold text-amber-700">
                  {agency?.displayName}
                </p>
                <p className="text-xs text-slate-500">
                  {agency?.address} · {agency?.phone}
                </p>
              </div>
            </div>
            <div className="text-left sm:text-right">
              <span className="inline-block rounded-full bg-emerald-900 px-3 py-1 text-[11px] font-bold text-white uppercase">
                RESIDENTIAL TENANCY AGREEMENT
              </span>
              <p className="mt-1.5 text-xs font-bold text-slate-700">
                {plot?.name} — Unit {tenant?.unitNumber}
              </p>
              <p className="text-xs text-slate-500">
                Tenant: <strong>{tenant?.fullName}</strong>
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Monthly Rent
              </p>
              <p className="font-numeric mt-0.5 font-extrabold text-slate-900">
                {formatKES(agreement.monthlyRent, agency?.currency)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Deposit
              </p>
              <p className="font-numeric mt-0.5 font-extrabold text-slate-900">
                {formatKES(agreement.depositAmount, agency?.currency)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Start Date
              </p>
              <p className="mt-0.5 font-bold text-slate-900">
                {formatShortDate(agreement.startDate)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Landlord
              </p>
              <p className="mt-0.5 font-bold text-slate-900">
                {plot?.landlordName}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50/70 p-3 text-xs">
              <p className="text-[10px] font-bold text-amber-800 uppercase">
                Rent Due Cutoff
              </p>
              <p className="mt-0.5 font-extrabold text-amber-950">
                {agreement.rentDueDay ?? 10}th @{" "}
                {agreement.rentDueTime || "5:00 PM"}
              </p>
            </div>
            <div className="rounded-xl bg-red-50/70 p-3 text-xs">
              <p className="text-[10px] font-bold text-red-700 uppercase">
                Lockout Penalty
              </p>
              <p className="font-numeric mt-0.5 font-extrabold text-red-800">
                {formatKES(agreement.lockoutPenalty ?? 1000, agency?.currency)}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50/70 p-3 text-xs">
              <p className="text-[10px] font-bold text-emerald-800 uppercase">
                Agreement Fee
              </p>
              <p className="font-numeric mt-0.5 font-extrabold text-emerald-950">
                {formatKES(agreement.agreementFee ?? 1000, agency?.currency)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                Vacate Notice
              </p>
              <p className="mt-0.5 font-bold text-slate-900">
                {agreement.noticePeriodDays ?? 30} Days Written
              </p>
            </div>
          </div>

          <div className="mt-5 rounded-xl border border-slate-200 p-4 text-xs leading-relaxed whitespace-pre-wrap text-slate-700">
            {agreement.terms}
          </div>

          {inspectionPhotos.length > 0 && (
            <div className="mt-5 rounded-xl border border-slate-200 p-4">
              <p className="mb-2.5 text-xs font-extrabold text-slate-800 uppercase">
                Attached Move-In Condition Photos ({inspectionPhotos.length})
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {inspectionPhotos.map((ph) => (
                  <div
                    key={ph.id}
                    className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                  >
                    <img
                      src={ph.photoUrl}
                      alt={ph.areaLabel}
                      className="h-24 w-full object-cover"
                    />
                    <div className="p-2 text-[10px]">
                      <p className="font-bold text-slate-900">{ph.areaLabel}</p>
                      {ph.notes && (
                        <p className="truncate text-slate-500">{ph.notes}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Stamped Approvals Strip */}
          <div className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
              <p className="text-[10px] font-bold text-slate-400 uppercase">
                1. Caretaker Approval
              </p>
              <p className="mt-1 font-bold text-slate-900">
                {agreement.caretakerApprovedAt
                  ? `Approved (${agreement.caretakerApprovedBy})`
                  : "Not required / Pending"}
              </p>
            </div>
            <div className="flex flex-col items-center rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 text-center">
              <p className="mb-2 text-[10px] font-bold text-emerald-800 uppercase">
                2. Agent Official Stamp
              </p>
              {agreement.agentStampedAt && agency ? (
                <OfficialStamp
                  config={agency}
                  overrideFooter="AGENT APPROVED"
                  dateText={formatShortDate(agreement.agentStampedAt)}
                  compact
                />
              ) : (
                <span className="text-xs text-slate-400">Pending stamp</span>
              )}
            </div>
            <div className="flex flex-col items-center rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-center">
              <p className="mb-2 text-[10px] font-bold text-amber-900 uppercase">
                3. Landlord Stamp
              </p>
              {agreement.landlordStampedAt && agency ? (
                <OfficialStamp
                  config={{
                    ...agency,
                    stampTitle: (plot?.landlordName || "LANDLORD").toUpperCase(),
                    stampColor: "#92400E",
                    stampBorderStyle: "rectangle-double",
                  }}
                  overrideFooter={
                    agreement.landlordStampLabel || "LANDLORD APPROVED"
                  }
                  dateText={formatShortDate(agreement.landlordStampedAt)}
                  compact
                />
              ) : (
                <span className="text-xs text-slate-400">Pending stamp</span>
              )}
            </div>
          </div>

          {/* Step 4: Tenant Signing */}
          {isExecuted ? (
            <div className="mt-6 rounded-2xl border border-emerald-300 bg-emerald-50/70 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-extrabold text-emerald-950">
                  <Lock className="h-4 w-4 text-emerald-700" />
                  Signed & Locked (Immutable) · ({agreement.tenantSignMethod || "online"})
                </div>
                {agreement.lockedAt && (
                  <span className="font-numeric text-[10px] font-bold text-emerald-800">
                    Locked {formatShortDate(agreement.lockedAt)}
                  </span>
                )}
              </div>
              <p className="mt-1 text-emerald-900">
                Signed by <strong>{agreement.tenantSignatureName}</strong> on{" "}
                {formatShortDate(agreement.tenantSignedAt)}
              </p>
              {agreement.tenantSignatureData && (
                <img
                  src={agreement.tenantSignatureData}
                  alt="Tenant Signature"
                  className="mt-2 h-14 rounded bg-white p-1"
                />
              )}
              {agreement.signedFileUrl && (
                <a
                  href={agreement.signedFileUrl}
                  download={agreement.signedFileName || "signed-agreement"}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-900 px-3 py-1.5 font-bold text-white"
                >
                  Download Uploaded Signed File ({agreement.signedFileName})
                </a>
              )}
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="no-print mt-6 space-y-4 rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-emerald-950">
                  Step 4: Tenant Signature
                </h3>
                <div className="inline-flex rounded-xl bg-white p-1 text-xs font-bold ring-1 ring-slate-200">
                  <button
                    type="button"
                    onClick={() => setMode("online")}
                    className={`rounded-lg px-3 py-1.5 ${
                      mode === "online"
                        ? "bg-[#064E3B] text-white"
                        : "text-slate-600"
                    }`}
                  >
                    Sign Online
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode("offline_upload")}
                    className={`rounded-lg px-3 py-1.5 ${
                      mode === "offline_upload"
                        ? "bg-[#064E3B] text-white"
                        : "text-slate-600"
                    }`}
                  >
                    Upload Offline Signed Copy
                  </button>
                </div>
              </div>

              {submitError && (
                <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  {submitError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tenant Full Name
                </label>
                <input
                  type="text"
                  value={signerName}
                  onChange={(e) => setSignerName(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold"
                  required
                />
              </div>

              {mode === "online" ? (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700">
                      Draw Signature (Optional)
                    </label>
                    <button
                      type="button"
                      onClick={clearCanvas}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500"
                    >
                      <Eraser className="h-3 w-3" />
                      Clear
                    </button>
                  </div>
                  <canvas
                    ref={canvasRef}
                    width={520}
                    height={120}
                    onMouseDown={startDraw}
                    onMouseMove={moveDraw}
                    onMouseUp={() => setIsDrawing(false)}
                    onMouseLeave={() => setIsDrawing(false)}
                    onTouchStart={startDraw}
                    onTouchMove={moveDraw}
                    onTouchEnd={() => setIsDrawing(false)}
                    className="w-full touch-none rounded-xl border border-slate-300 bg-white"
                  />
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center">
                  <Upload className="mx-auto h-6 w-6 text-emerald-700" />
                  <p className="mt-1 text-xs font-semibold text-slate-700">
                    {fileName || "Attach signed PDF, JPG, or PNG scan"}
                  </p>
                  <input
                    type="file"
                    accept="application/pdf,image/*"
                    onChange={(e) => handleFileChange(e.target.files?.[0])}
                    className="mt-2 text-xs"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#064E3B] px-5 py-3 text-sm font-bold text-white hover:bg-[#047857] disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submitting
                  ? "Saving Executed Agreement…"
                  : mode === "online"
                  ? "Sign Agreement Online"
                  : "Upload & Complete Agreement"}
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
