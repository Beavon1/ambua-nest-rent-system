"use client";

import React, { useRef, useState } from "react";
import {
  Save,
  Upload,
  RotateCcw,
  Stamp,
  Image as ImageIcon,
  Building2,
  CheckCircle2,
  AlertCircle,
  Sparkles,
} from "lucide-react";
import type {
  Agency,
  AgencySummaryItem,
  AuditLogItem,
  StampBorderStyle,
  StampMode,
  StampPosition,
} from "@/lib/types";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { AgentSignature } from "./AgentSignature";
import { LandlordPortalLinksSecurityCard } from "./PortalLinkSecurityControls";
import {
  daysRemainingUntil,
  formatDateTimeKE,
  formatShortDate,
  getTodayISO,
} from "@/lib/format";

interface SettingsSectionProps {
  agency: Agency;
  agenciesList?: AgencySummaryItem[];
  auditLogs?: AuditLogItem[];
  onSwitchAgency?: (agencyId: string) => void;
  onOpenNewAgencyModal?: () => void;
  onSaveAgency: (updates: Partial<Agency>) => Promise<void>;
}

const INK_PRESETS = [
  { label: "Ambua Emerald", hex: "#064E3B" },
  { label: "Official Blue", hex: "#1D4ED8" },
  { label: "Registry Red", hex: "#991B1B" },
  { label: "Heritage Maroon", hex: "#7C2D12" },
  { label: "Charcoal Ink", hex: "#1E293B" },
];

async function readImageFileAsDataUrl(file: File, maxDim = 640): Promise<string> {
  if (file.type === "image/svg+xml") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read SVG file."));
      reader.readAsDataURL(file);
    });
  }

  // Downscale large PNG/JPG cleanly on canvas while preserving transparency
  const rawUrl: string = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      if (scale >= 1 && rawUrl.length < 400_000) {
        resolve(rawUrl);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const outputType = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
      resolve(canvas.toDataURL(outputType, 0.9));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

export function SettingsSection(props: SettingsSectionProps) {
  return (
    <SettingsSectionInner
      key={`${props.agency.id}-${props.agency.name}-${props.agency.planTier}`}
      {...props}
    />
  );
}

function SettingsSectionInner({
  agency,
  agenciesList = [],
  auditLogs = [],
  onSwitchAgency,
  onOpenNewAgencyModal,
  onSaveAgency,
}: SettingsSectionProps) {
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const stampInputRef = useRef<HTMLInputElement | null>(null);
  const signatureInputRef = useRef<HTMLInputElement | null>(null);

  const [form, setForm] = useState<Agency>(agency);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateField = <K extends keyof Agency>(key: K, value: Agency[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSavedNotice(false);
  };

  const handleLogoUpload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!file.type.startsWith("image/")) {
      setError("Please upload a valid PNG, JPG, or SVG image for the logo.");
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file, 480);
      updateField("logoUrl", dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Logo upload failed.");
    }
  };

  const handleStampUpload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!file.type.startsWith("image/")) {
      setError("Please upload a valid PNG, JPG, or SVG image for the stamp.");
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file, 520);
      setForm((prev) => ({
        ...prev,
        stampMode: "image",
        stampImageUrl: dataUrl,
      }));
      setSavedNotice(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stamp upload failed.");
    }
  };

  const handleSignatureUpload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!file.type.startsWith("image/")) {
      setError(
        "Please upload a valid PNG, JPG, or SVG image for the Agent Signature."
      );
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file, 480);
      updateField("agentSignatureUrl", dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signature upload failed.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      await onSaveAgency({
        name: form.name.trim(),
        displayName: form.displayName.trim(),
        defaultCommissionRate: Number(form.defaultCommissionRate) || 5,
        currency: form.currency.trim() || "KES",
        phone: form.phone.trim(),
        secondaryPhone: form.secondaryPhone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        businessRegNo: (form.businessRegNo ?? "").trim(),
        kraPin: (form.kraPin ?? "").trim().toUpperCase(),
        paybillNumber: form.paybillNumber.trim(),
        accountPrefix: form.accountPrefix.trim(),
        paybillNotes: form.paybillNotes.trim(),
        receiptThankYouNote: form.receiptThankYouNote.trim(),
        logoUrl: form.logoUrl,
        logoScale: Number(form.logoScale) || 100,
        stampMode: form.stampMode,
        stampImageUrl: form.stampImageUrl,
        stampTitle: form.stampTitle.trim() || form.name.trim().toUpperCase(),
        stampSubtitle: form.stampSubtitle.trim(),
        stampFooter: form.stampFooter.trim() || "PAID & VERIFIED",
        stampColor: form.stampColor || "#064E3B",
        stampBorderStyle: form.stampBorderStyle,
        stampRotation: Number(form.stampRotation) || 0,
        stampOpacity: Number(form.stampOpacity) || 0.88,
        stampPosition: form.stampPosition,
        stampScale: Number(form.stampScale) || 100,
        agentSignatureName:
          form.agentSignatureName.trim() || "Ambua Nest Managing Agent",
        agentSignatureTitle:
          form.agentSignatureTitle.trim() || "Authorized Managing Agent",
        agentSignatureUrl: form.agentSignatureUrl,
        whatsappAutoSend: form.whatsappAutoSend,
        showApprovalStampOnReceipts: form.showApprovalStampOnReceipts,
      });
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Sticky Header Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
            Brand Identity, Mbwana Stamp & Payout Settings
          </h2>
          <p className="text-xs text-slate-500">
            Changes save directly to PostgreSQL & are automatically included in{" "}
            <code className="font-mono font-semibold">ambua-nest-v3</code> JSON
            backups.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {savedNotice && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Settings Saved
            </span>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857] disabled:opacity-60"
          >
            <Save className="h-4 w-4" />
            {saving ? "Saving…" : "Save All Settings"}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Row 1: Logo + Stamp Designer & Live Preview */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left Column: Logo & Stamp Controls */}
        <div className="space-y-6 xl:col-span-7">
          {/* 1. Agency / Mbwana Logo Editor */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-800">
                <ImageIcon className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Agency / &ldquo;Mbwana&rdquo; Logo
                </h3>
                <p className="text-xs text-slate-500">
                  Upload PNG, JPG, or SVG · Appears in sidebar, receipts,
                  agreements & statements
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-center">
              <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-2">
                <BrandLogo agency={form} baseSizePx={68} />
              </div>

              <div className="flex-1 space-y-3">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={(e) => void handleLogoUpload(e.target.files?.[0])}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload Logo Image
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      updateField("logoUrl", "");
                      updateField("logoScale", 100);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset to Default
                  </button>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <label className="font-semibold text-slate-700">
                      Logo Scale / Size
                    </label>
                    <span className="font-numeric font-bold text-emerald-800">
                      {form.logoScale}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={150}
                    step={5}
                    value={form.logoScale}
                    onChange={(e) =>
                      updateField("logoScale", Number(e.target.value))
                    }
                    className="mt-1 w-full accent-[#064E3B]"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* 2. Official "Mbwana" Stamp Designer / Uploader */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-800">
                  <Stamp className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Official &ldquo;Mbwana&rdquo; Stamp Studio
                  </h3>
                  <p className="text-xs text-slate-500">
                    Design a vector official seal OR upload your custom stamp
                    PNG/SVG
                  </p>
                </div>
              </div>

              <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
                {(
                  [
                    { id: "generated", label: "Stamp Designer" },
                    { id: "image", label: "Custom Image" },
                  ] as { id: StampMode; label: string }[]
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => updateField("stampMode", mode.id)}
                    className={`rounded-lg px-3 py-1.5 transition ${
                      form.stampMode === mode.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 space-y-4">
              {form.stampMode === "image" ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 p-4">
                  <input
                    ref={stampInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={(e) => void handleStampUpload(e.target.files?.[0])}
                    className="hidden"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-slate-800">
                        {form.stampImageUrl
                          ? "Custom stamp image loaded"
                          : "Upload transparent PNG or SVG stamp"}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Tip: PNG with transparent background overlays cleanest on
                        receipts & statements.
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => stampInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Upload Stamp
                      </button>
                      {form.stampImageUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            updateField("stampImageUrl", "");
                            updateField("stampMode", "generated");
                          }}
                          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Main Stamp Text
                    </label>
                    <input
                      type="text"
                      value={form.stampTitle}
                      onChange={(e) =>
                        updateField("stampTitle", e.target.value)
                      }
                      placeholder="AMBUA NEST REALTY / OFFICIAL STAMP"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-bold uppercase focus:border-emerald-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Subtitle / Branch
                    </label>
                    <input
                      type="text"
                      value={form.stampSubtitle}
                      onChange={(e) =>
                        updateField("stampSubtitle", e.target.value)
                      }
                      placeholder="ELDORET • OFFICIAL"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold uppercase focus:border-emerald-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Default Receipt Center Text
                    </label>
                    <input
                      type="text"
                      value={form.stampFooter}
                      onChange={(e) =>
                        updateField("stampFooter", e.target.value)
                      }
                      placeholder="PAID & VERIFIED"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold uppercase focus:border-emerald-600 focus:outline-none"
                    />
                  </div>

                  {/* Ink Color */}
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Stamp Ink Color
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      {INK_PRESETS.map((preset) => (
                        <button
                          key={preset.hex}
                          type="button"
                          title={preset.label}
                          onClick={() => updateField("stampColor", preset.hex)}
                          className={`h-7 w-7 rounded-full border-2 transition ${
                            form.stampColor.toLowerCase() ===
                            preset.hex.toLowerCase()
                              ? "scale-110 border-slate-900 ring-2 ring-slate-300"
                              : "border-white shadow-xs"
                          }`}
                          style={{ backgroundColor: preset.hex }}
                        />
                      ))}
                      <input
                        type="color"
                        value={form.stampColor}
                        onChange={(e) =>
                          updateField("stampColor", e.target.value)
                        }
                        aria-label="Custom ink color"
                        className="h-7 w-9 cursor-pointer rounded border border-slate-200 bg-white p-0.5"
                      />
                    </div>
                  </div>

                  {/* Border Style */}
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                      Border Style
                    </label>
                    <select
                      value={form.stampBorderStyle}
                      onChange={(e) =>
                        updateField(
                          "stampBorderStyle",
                          e.target.value as StampBorderStyle
                        )
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
                    >
                      <option value="double-circle">Double Circle Seal</option>
                      <option value="rectangle-double">
                        Double Rectangle Stamp
                      </option>
                      <option value="badge-oval">Classic Oval Seal</option>
                      <option value="dashed-rect">Dashed Box Stamp</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Shared geometry & placement controls (both generated & custom image) */}
              <div className="grid grid-cols-1 gap-4 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
                <div>
                  <div className="flex justify-between text-xs">
                    <label className="font-semibold text-slate-700">
                      Rotation Angle
                    </label>
                    <span className="font-numeric font-bold text-slate-900">
                      {form.stampRotation}°
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-25}
                    max={25}
                    step={1}
                    value={form.stampRotation}
                    onChange={(e) =>
                      updateField("stampRotation", Number(e.target.value))
                    }
                    className="mt-1 w-full accent-[#064E3B]"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs">
                    <label className="font-semibold text-slate-700">
                      Ink Opacity
                    </label>
                    <span className="font-numeric font-bold text-slate-900">
                      {Math.round(form.stampOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.3}
                    max={1}
                    step={0.02}
                    value={form.stampOpacity}
                    onChange={(e) =>
                      updateField("stampOpacity", Number(e.target.value))
                    }
                    className="mt-1 w-full accent-[#064E3B]"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs">
                    <label className="font-semibold text-slate-700">
                      Stamp Scale
                    </label>
                    <span className="font-numeric font-bold text-slate-900">
                      {form.stampScale}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={70}
                    max={135}
                    step={5}
                    value={form.stampScale}
                    onChange={(e) =>
                      updateField("stampScale", Number(e.target.value))
                    }
                    className="mt-1 w-full accent-[#064E3B]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Receipt Stamp Position
                  </label>
                  <select
                    value={form.stampPosition}
                    onChange={(e) =>
                      updateField(
                        "stampPosition",
                        e.target.value as StampPosition
                      )
                    }
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="bottom-right">Bottom Right</option>
                    <option value="bottom-left">Bottom Left</option>
                    <option value="top-right">Top Right Header</option>
                    <option value="center-watermark">Center Watermark</option>
                  </select>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Live Interactive Preview */}
        <div className="space-y-4 xl:col-span-5">
          <div className="sticky top-20 space-y-4">
            {/* Mini Receipt Preview */}
            <div className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
              <div className="mb-3 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-emerald-900 uppercase">
                  <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                  Live Receipt Preview
                </span>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                  Real-time
                </span>
              </div>

              <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white p-4">
                {/* Centered Background Agency Logo Watermark (8% opacity) */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center select-none"
                >
                  {agencyLogoSrc(form.logoUrl) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={agencyLogoSrc(form.logoUrl)}
                      alt=""
                      className="h-32 w-32 object-contain opacity-[0.08]"
                    />
                  ) : (
                    <span className="font-numeric text-[110px] font-black leading-none text-[#064E3B] opacity-[0.08]">
                      {brandInitials(form.name)}
                    </span>
                  )}
                </div>
                {form.stampPosition === "center-watermark" && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-35">
                    <OfficialStamp
                      config={form}
                      dateText={formatShortDate(getTodayISO())}
                      compact
                    />
                  </div>
                )}

                <div className="relative z-10 flex items-start justify-between gap-2 border-b border-emerald-900/20 pb-3">
                  <div className="flex items-center gap-2.5">
                    <BrandLogo agency={form} baseSizePx={38} />
                    <div>
                      <p className="text-xs font-extrabold text-[#064E3B]">
                        {form.name || "Your agency"}
                      </p>
                      <p className="text-[10px] font-bold text-amber-700">
                        {form.displayName || form.name || "Your agency"}
                      </p>
                      <p className="font-numeric text-[10px] text-slate-500">
                        {form.phone}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="rounded bg-[#064E3B] px-2 py-0.5 text-[9px] font-bold text-white">
                      RECEIPT
                    </span>
                    <p className="font-numeric mt-1 text-[10px] font-bold text-slate-700">
                      KES 8,500
                    </p>
                    {form.stampPosition === "top-right" && (
                      <div className="mt-1 flex justify-end">
                        <OfficialStamp
                          config={form}
                          dateText={formatShortDate(getTodayISO())}
                          compact
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="relative z-10 mt-2.5 grid grid-cols-2 gap-1.5 rounded-lg bg-slate-50/80 p-2 text-[9.5px] text-slate-600">
                  <div>
                    <span className="block font-bold uppercase text-slate-400">
                      Date of Payment
                    </span>
                    <strong className="text-slate-800">
                      {formatShortDate(getTodayISO())}
                    </strong>
                  </div>
                  <div>
                    <span className="block font-bold uppercase text-slate-400">
                      Date Logged
                    </span>
                    <strong className="font-numeric text-slate-800">
                      {formatDateTimeKE(new Date().toISOString())}
                    </strong>
                  </div>
                </div>

                <div className="relative z-10 mt-2.5 rounded-lg bg-amber-50/70 p-2.5 text-[10px] text-amber-950">
                  {form.receiptThankYouNote || "Thank you for your payment!"}
                </div>

                <div
                  className={`relative z-10 mt-3 flex items-end justify-between gap-2 ${
                    form.stampPosition === "bottom-left" ? "flex-row-reverse" : ""
                  }`}
                >
                  <AgentSignature
                    agency={form}
                    dateText={formatShortDate(getTodayISO())}
                    compact
                  />
                  {(form.stampPosition === "bottom-right" ||
                    form.stampPosition === "bottom-left") && (
                    <OfficialStamp
                      config={form}
                      dateText={formatShortDate(getTodayISO())}
                      compact
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Landlord Remittance Stamp Preview */}
            <div className="rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50/50 via-white to-white p-5 shadow-xs">
              <p className="text-xs font-extrabold tracking-wide text-amber-900 uppercase">
                Landlord Remittance Seal Preview
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Automatically stamped on landlord statements & payouts
              </p>
              <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-amber-200/70 bg-white py-5">
                <OfficialStamp
                  config={form}
                  overrideFooter="COLLECTED & REMITTED TO LANDLORD"
                  dateText={formatShortDate(getTodayISO())}
                  compact
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 1b: Automated Agent Signature & WhatsApp Auto-Receipt Settings */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Automated Agent Signature & WhatsApp Receipt Dispatch
            </h3>
            <p className="text-xs text-slate-500">
              Your Agent Signature renders automatically on all Receipts,
              Landlord Statements, and Property Management Request Letters.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-950">
            <input
              type="checkbox"
              checked={form.whatsappAutoSend}
              onChange={(e) =>
                updateField("whatsappAutoSend", e.target.checked)
              }
              className="h-4 w-4 accent-[#064E3B]"
            />
            Auto-Send WhatsApp Receipt After Payment
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
          <div>
            <p className="text-[11.5px] font-bold text-slate-800">
              Print &ldquo;Approved by&rdquo; on receipts
            </p>
            <p className="mt-0.5 max-w-xl text-[10.5px] leading-relaxed text-slate-500">
              When on, every A4 sheet and 80mm thermal slip prints{" "}
              <span className="font-semibold text-slate-700">
                Approved by &lt;reviewer&gt;
              </span>{" "}
              under the approval trail. Off keeps tenant slips clean — the default.
            </p>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-950">
            <input
              type="checkbox"
              checked={Boolean(form.showApprovalStampOnReceipts)}
              onChange={(e) =>
                updateField("showApprovalStampOnReceipts", e.target.checked)
              }
              className="h-3.5 w-3.5 accent-[#064E3B]"
            />
            Approval stamp on receipts
          </label>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Managing Agent Signatory Name
            </label>
            <input
              type="text"
              value={form.agentSignatureName}
              onChange={(e) =>
                updateField("agentSignatureName", e.target.value)
              }
              placeholder="e.g. Ambua Nest Managing Agent"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-900"
            />
            <label className="mt-3 mb-1 block text-xs font-semibold text-slate-700">
              Signatory Title
            </label>
            <input
              type="text"
              value={form.agentSignatureTitle}
              onChange={(e) =>
                updateField("agentSignatureTitle", e.target.value)
              }
              placeholder="Authorized Managing Agent"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900"
            />
          </div>

          <div className="space-y-2.5">
            <label className="block text-xs font-semibold text-slate-700">
              Upload Handwritten Signature Image (Optional PNG/SVG)
            </label>
            <input
              ref={signatureInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              onChange={(e) => void handleSignatureUpload(e.target.files?.[0])}
              className="hidden"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => signatureInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Signature
              </button>
              {form.agentSignatureUrl && (
                <button
                  type="button"
                  onClick={() => updateField("agentSignatureUrl", "")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Use Script Signature
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              If no image is uploaded, an automatic calligraphic script
              signature is applied.
            </p>
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4">
            <p className="mb-2 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
              Live Signature Preview
            </p>
            <AgentSignature
              agency={form}
              dateText={formatShortDate(getTodayISO())}
            />
          </div>
        </div>
      </section>

      {/* Row 2: Agency & Payout Defaults */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Agency Profile, Commission & Payout Defaults
            </h3>
            <p className="text-xs text-slate-500">
              Configure agency details, Display Name (&ldquo;Eldoret House
              Finder&rdquo;), commission rate (5%–6%), paybill notes, and
              Receipt Thank You Note
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Agency Legal / Primary Name
            </label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => updateField("name", e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Trading Name / Brand Alias
            </label>
            <input
              type="text"
              value={form.displayName}
              onChange={(e) => updateField("displayName", e.target.value)}
              placeholder="Trading name shown on receipts & documents"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Default Management Commission (%)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={form.defaultCommissionRate}
                onChange={(e) =>
                  updateField("defaultCommissionRate", Number(e.target.value))
                }
                className="font-numeric w-24 rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              {[5, 5.5, 6].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => updateField("defaultCommissionRate", rate)}
                  className={`font-numeric rounded-lg px-2.5 py-2 text-xs font-bold transition ${
                    Number(form.defaultCommissionRate) === rate
                      ? "bg-[#064E3B] text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {rate}%
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Primary Phone Number
            </label>
            <input
              type="text"
              value={form.phone}
              onChange={(e) => updateField("phone", e.target.value)}
              placeholder="+254 718 442 910"
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Secondary / Office Phone
            </label>
            <input
              type="text"
              value={form.secondaryPhone}
              onChange={(e) => updateField("secondaryPhone", e.target.value)}
              placeholder="+254 7XX XXX XXX"
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Agency Email
            </label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => updateField("email", e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              BRS / Business Registration No.
            </label>
            <input
              type="text"
              value={form.businessRegNo ?? ""}
              onChange={(e) => updateField("businessRegNo", e.target.value.toUpperCase())}
              placeholder="e.g. BN-XXXXXXX"
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold uppercase text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
            <p className="mt-1 text-[10px] text-slate-500">
              Printed on your receipts, statements, notices & agreements.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              KRA PIN
            </label>
            <input
              type="text"
              value={form.kraPin ?? ""}
              onChange={(e) => updateField("kraPin", e.target.value.toUpperCase())}
              placeholder="e.g. A012345678Z"
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold uppercase text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Office Address
            </label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => updateField("address", e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              M-Pesa Paybill / Till Number
            </label>
            <input
              type="text"
              value={form.paybillNumber}
              onChange={(e) => updateField("paybillNumber", e.target.value)}
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Account / Receipt Prefix
            </label>
            <input
              type="text"
              value={form.accountPrefix}
              onChange={(e) =>
                updateField("accountPrefix", e.target.value.toUpperCase())
              }
              className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold uppercase text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Paybill & Payout Account Notes
            </label>
            <input
              type="text"
              value={form.paybillNotes}
              onChange={(e) => updateField("paybillNotes", e.target.value)}
              placeholder="Pay via M-Pesa Paybill <your number> · Account: Unit Number..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Default Receipt Thank You Note
            </label>
            <textarea
              rows={3}
              value={form.receiptThankYouNote}
              onChange={(e) =>
                updateField("receiptThankYouNote", e.target.value)
              }
              placeholder="Thank you for your timely rent payment!..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Automatically appears on every stamped tenant receipt and Thank You
              WhatsApp/SMS message.
            </p>
          </div>
        </div>
      </section>

      {/* Row 3: Multi-Tenant SaaS / White-Label Subscription & Agency Workspaces */}
      <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/60 via-white to-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-emerald-100 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-extrabold text-slate-900">
                Multi-Tenant SaaS & White-Label Workspace Plan
              </h3>
              <span className="rounded-full bg-[#064E3B] px-2.5 py-0.5 text-[10px] font-bold text-white uppercase">
                {form.planTier === "trial"
                  ? "30-Day Free Trial"
                  : form.planTier === "pro"
                  ? "Pro Tier"
                  : "KES 1,000/mo Base Plan"}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Onboard other Kenyan real estate agencies & independent landlords
              with a <strong>30-day free trial</strong> followed by{" "}
              <strong>KES 1,000/month</strong>. Subscribing agencies customize
              their own brand, logo, stamp & plots while carrying the same
              non-removable{" "}
              <strong>&ldquo;Powered by Ambua Nest Realty&rdquo;</strong>{" "}
              attribution on every plan.
            </p>
          </div>

          {onOpenNewAgencyModal && (
            <button
              type="button"
              onClick={onOpenNewAgencyModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#064E3B] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#047857]"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              Sign Up New Agency (30-Day Trial)
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
            <p className="text-[10px] font-bold text-slate-400 uppercase">
              Active Workspace Subscription
            </p>
            <p className="mt-1 text-sm font-extrabold text-slate-900">
              {form.name}
            </p>
            <p className="mt-1 text-slate-600">
              Status:{" "}
              <strong className="text-emerald-700 uppercase">
                {form.subscriptionStatus}
              </strong>
              {form.trialEndsAt && form.subscriptionStatus === "trialing" && (
                <>
                  {" "}
                  ·{" "}
                  <strong className="font-numeric text-amber-800">
                    {daysRemainingUntil(form.trialEndsAt)} days left
                  </strong>
                </>
              )}
            </p>
            <p className="font-numeric mt-1 font-bold text-slate-700">
              Base Rate: KES {form.monthlyPlanPrice || 1000}/month
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
            <p className="text-[10px] font-bold text-slate-400 uppercase">
              Plan Tier & Attribution
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(
                [
                  { id: "trial", label: "30-Day Free Trial" },
                  { id: "starter_1000", label: "KES 1,000/mo Base" },
                ] as const
              ).map((tier) => (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => {
                    updateField("planTier", tier.id);
                    updateField(
                      "subscriptionStatus",
                      tier.id === "trial" ? "trialing" : "active"
                    );
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
                    form.planTier === tier.id
                      ? "bg-[#064E3B] text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {tier.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Platform Signature:{" "}
              <strong className="text-emerald-800">
                Powered by Ambua Nest Realty
              </strong>{" "}
              <span className="text-slate-400">
                (locked on every plan — not editable)
              </span>
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
            <p className="text-[10px] font-bold text-slate-400 uppercase">
              Switch Subscribed Agency ({agenciesList.length})
            </p>
            {agenciesList.length > 0 && onSwitchAgency ? (
              <select
                value={agency.id}
                onChange={(e) => onSwitchAgency(e.target.value)}
                className="mt-2 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-900"
              >
                {agenciesList.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name} ({ag.planTier === "trial" ? "30-Day Trial" : "KES 1,000/mo"})
                  </option>
                ))}
              </select>
            ) : (
              <p className="mt-2 text-slate-500">Primary workspace active.</p>
            )}
            <p className="mt-2 text-[11px] text-slate-500">
              Each workspace isolates its own plots, tenants, M-Pesa ledger,
              logo & official stamp.
            </p>
          </div>
        </div>
      </section>

      {/* Row 3b: Landlord Portal Link Security */}
      <LandlordPortalLinksSecurityCard />

      {/* Row 4: System Audit Trail Log */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="border-b border-slate-100 pb-3">
          <h3 className="text-sm font-bold text-slate-900">
            System Audit Trail ({auditLogs.length})
          </h3>
          <p className="text-xs text-slate-500">
            Tracks automated WhatsApp receipt deliveries, unit lockouts,
            management request letters, and key ledger events.
          </p>
        </div>

        {auditLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">
            Audit events will appear here automatically as payments, WhatsApp
            receipts, lockouts, and letters are recorded.
          </p>
        ) : (
          <div className="mt-3 max-h-72 divide-y divide-slate-100 overflow-y-auto">
            {auditLogs.slice(0, 25).map((log) => (
              <div
                key={log.id}
                className="flex flex-col justify-between gap-1 py-2.5 text-xs sm:flex-row sm:items-center"
              >
                <div>
                  <span className="rounded bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-900 uppercase">
                    {log.action.replace(/_/g, " ")}
                  </span>{" "}
                  <span className="text-slate-700">{log.summary}</span>
                </div>
                <span className="font-numeric shrink-0 text-[10px] text-slate-400">
                  {formatDateTimeKE(log.createdAt)} · {log.actorName}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </form>
  );
}
import { agencyLogoSrc, brandInitials } from "@/lib/brand-mark";
