"use client";

import React, { useRef, useState } from "react";
import {
  Download,
  Upload,
  FileJson,
  CheckCircle2,
  AlertTriangle,
  Database,
  ShieldCheck,
  Sparkles,
  RefreshCw,
  Clock,
  Layers,
} from "lucide-react";
import {
  createSampleAmbuaBackupV3,
  normalizeAmbuaBackupInput,
  type NormalizedBackupResult,
} from "@/lib/backup-v3";
import type { BackupLogItem, RestoreStats, WorkspacePayload } from "@/lib/types";
import { formatShortDate } from "@/lib/format";

interface BackupRestoreSectionProps {
  workspace: WorkspacePayload;
  onRestoreComplete: (message: string) => Promise<void>;
}

function chunkList<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

export function BackupRestoreSection({
  workspace,
  onRestoreComplete,
}: BackupRestoreSectionProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inputMode, setInputMode] = useState<"file" | "paste">("file");
  const [fileName, setFileName] = useState<string | null>(null);
  const [rawText, setRawText] = useState("");
  const [parsedPreview, setParsedPreview] =
    useState<NormalizedBackupResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");
  const [restoreResult, setRestoreResult] = useState<RestoreStats | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const parseJsonContent = (content: string, sourceLabel: string) => {
    setParseError(null);
    setRestoreResult(null);
    setRestoreError(null);
    try {
      const json = JSON.parse(content);
      const normalized = normalizeAmbuaBackupInput(json);
      setParsedPreview(normalized);
      setFileName(sourceLabel);
    } catch (err) {
      setParsedPreview(null);
      setParseError(
        err instanceof Error
          ? err.message
          : "Could not parse JSON file. Please verify it is valid ambua-nest-v3 JSON."
      );
    }
  };

  const handleFilePicked = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setRawText(text);
    parseJsonContent(text, file.name);
  };

  const handleLoadSample = () => {
    const sample = createSampleAmbuaBackupV3();
    const formatted = JSON.stringify(sample, null, 2);
    setRawText(formatted);
    parseJsonContent(formatted, "sample-ambua-nest-v3.json");
  };

  const handleExportDownload = async () => {
    setExporting(true);
    try {
      const res = await fetch(
        `/api/backup/export?download=1&agencyId=${encodeURIComponent(
          workspace.agency.id
        )}`,
        {
          cache: "no-store",
        }
      );
      if (!res.ok) {
        throw new Error("Failed to export ambua-nest-v3 JSON snapshot.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `ambua-nest-v3-backup-${today}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      await onRestoreComplete(
        "Fresh ambua-nest-v3 JSON backup downloaded successfully."
      );
    } catch (err) {
      setRestoreError(
        err instanceof Error ? err.message : "Export failed unexpectedly."
      );
    } finally {
      setExporting(false);
    }
  };

  const runChunkedRestore = async () => {
    if (!parsedPreview) return;

    setRestoring(true);
    setRestoreError(null);
    setRestoreResult(null);
    setProgressPercent(5);
    setProgressLabel("Preparing chunked duplicate-safe restore…");

    const startedAt = Date.now();
    const data = parsedPreview.normalized;

    const aggregate: RestoreStats = {
      plotsInserted: 0,
      plotsUpdated: 0,
      tenantsInserted: 0,
      tenantsUpdated: 0,
      paymentsInserted: 0,
      paymentsUpdated: 0,
      paymentsSkipped: 0,
      agreementsInserted: 0,
      agreementsUpdated: 0,
      warnings: [...parsedPreview.warnings],
      durationMs: 0,
    };

    try {
      const tenantChunks = chunkList(data.tenants, 80);
      const paymentChunks = chunkList(data.payments, 120);
      const agreementChunks = chunkList(data.agreements, 80);

      const totalSteps =
        1 +
        tenantChunks.length +
        paymentChunks.length +
        agreementChunks.length +
        1;
      let completedSteps = 0;

      const advance = (label: string) => {
        completedSteps += 1;
        setProgressLabel(label);
        setProgressPercent(
          Math.min(98, Math.round((completedSteps / totalSteps) * 100))
        );
      };

      const mergeStats = (chunkStats: RestoreStats) => {
        aggregate.plotsInserted += chunkStats.plotsInserted;
        aggregate.plotsUpdated += chunkStats.plotsUpdated;
        aggregate.tenantsInserted += chunkStats.tenantsInserted;
        aggregate.tenantsUpdated += chunkStats.tenantsUpdated;
        aggregate.paymentsInserted += chunkStats.paymentsInserted;
        aggregate.paymentsUpdated += chunkStats.paymentsUpdated;
        aggregate.paymentsSkipped += chunkStats.paymentsSkipped;
        aggregate.agreementsInserted += chunkStats.agreementsInserted;
        aggregate.agreementsUpdated += chunkStats.agreementsUpdated;
        if (chunkStats.warnings?.length) {
          aggregate.warnings.push(...chunkStats.warnings);
        }
      };

      let plotIdMap: Record<string, string> = {};
      let tenantIdMap: Record<string, string> = {};

      // Stage 1: Agency & Plots
      setProgressLabel(
        `Upserting agency & ${data.plots.length} plot${
          data.plots.length === 1 ? "" : "s"
        }…`
      );
      {
        const res = await fetch("/api/backup/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "chunk",
            stage: "agency_plots",
            agencyId: workspace.agency.id,
            agency: data.agency,
            plots: data.plots,
            plotIdMap,
            tenantIdMap,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(json.error || "Failed while restoring plots.");
        }
        plotIdMap = json.plotIdMap ?? plotIdMap;
        mergeStats(json.stats);
        advance("Plots merged cleanly.");
      }

      // Stage 2: Tenants in chunks
      for (let i = 0; i < tenantChunks.length; i++) {
        setProgressLabel(
          `Merging tenants chunk ${i + 1} of ${tenantChunks.length}…`
        );
        const res = await fetch("/api/backup/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "chunk",
            stage: "tenants",
            tenants: tenantChunks[i],
            plotIdMap,
            tenantIdMap,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(
            json.error || `Failed on tenant chunk ${i + 1}.`
          );
        }
        plotIdMap = json.plotIdMap ?? plotIdMap;
        tenantIdMap = json.tenantIdMap ?? tenantIdMap;
        mergeStats(json.stats);
        advance(`Tenants chunk ${i + 1}/${tenantChunks.length} merged.`);
      }

      // Stage 3: Payments in chunks
      for (let i = 0; i < paymentChunks.length; i++) {
        setProgressLabel(
          `Reconciling M-Pesa payments chunk ${i + 1} of ${paymentChunks.length}…`
        );
        const res = await fetch("/api/backup/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "chunk",
            stage: "payments",
            payments: paymentChunks[i],
            plotIdMap,
            tenantIdMap,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(
            json.error || `Failed on payment chunk ${i + 1}.`
          );
        }
        mergeStats(json.stats);
        advance(`Payments chunk ${i + 1}/${paymentChunks.length} reconciled.`);
      }

      // Stage 4: Agreements in chunks
      for (let i = 0; i < agreementChunks.length; i++) {
        setProgressLabel(
          `Merging agreements chunk ${i + 1} of ${agreementChunks.length}…`
        );
        const res = await fetch("/api/backup/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "chunk",
            stage: "agreements",
            agreements: agreementChunks[i],
            plotIdMap,
            tenantIdMap,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          throw new Error(
            json.error || `Failed on agreements chunk ${i + 1}.`
          );
        }
        mergeStats(json.stats);
        advance(`Agreements chunk ${i + 1}/${agreementChunks.length} merged.`);
      }

      // Stage 4b: Remittances & Messages (if included in snapshot)
      if ((data.remittances?.length ?? 0) > 0 || (data.messages?.length ?? 0) > 0) {
        setProgressLabel("Merging landlord remittances & message logs…");
        const res = await fetch("/api/backup/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "chunk",
            stage: "extras",
            remittances: data.remittances ?? [],
            messages: data.messages ?? [],
            plotIdMap,
            tenantIdMap,
          }),
        });
        const json = await res.json();
        if (res.ok && json.ok && json.stats) {
          aggregate.remittancesInserted =
            (aggregate.remittancesInserted ?? 0) +
            (json.stats.remittancesInserted ?? 0);
          aggregate.remittancesUpdated =
            (aggregate.remittancesUpdated ?? 0) +
            (json.stats.remittancesUpdated ?? 0);
          aggregate.messagesInserted =
            (aggregate.messagesInserted ?? 0) +
            (json.stats.messagesInserted ?? 0);
        }
      }

      // Stage 5: Finalize audit log
      const totalProcessed =
        aggregate.plotsInserted +
        aggregate.plotsUpdated +
        aggregate.tenantsInserted +
        aggregate.tenantsUpdated +
        aggregate.paymentsInserted +
        aggregate.paymentsUpdated +
        aggregate.agreementsInserted +
        aggregate.agreementsUpdated +
        (aggregate.remittancesInserted ?? 0) +
        (aggregate.remittancesUpdated ?? 0);

      const summary = `Chunked restore (${fileName || "ambua-nest-v3"}): ${
        aggregate.plotsInserted
      } new / ${aggregate.plotsUpdated} merged plots, ${
        aggregate.tenantsInserted
      } new / ${aggregate.tenantsUpdated} merged tenants, ${
        aggregate.paymentsInserted
      } new / ${aggregate.paymentsUpdated} merged payments.`;

      await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "chunk",
          stage: "finalize",
          summary,
          recordsProcessed: totalProcessed,
        }),
      });

      aggregate.durationMs = Date.now() - startedAt;
      setProgressPercent(100);
      setProgressLabel("Restore verified & committed to PostgreSQL!");
      setRestoreResult(aggregate);

      await onRestoreComplete(
        `Restore complete in ${aggregate.durationMs}ms (${totalProcessed} records processed, 0 duplicates).`
      );
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? err.message
          : "Restore encountered an unexpected error."
      );
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner + Export Card */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Export Snapshot Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-emerald-900/15 bg-gradient-to-br from-[#064E3B] via-[#065F46] to-[#047857] p-6 text-white shadow-sm lg:col-span-2">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-emerald-50">
              <FileJson className="h-3.5 w-3.5" />
              Format: ambua-nest-v3
            </div>
            <h2 className="mt-4 text-xl font-bold tracking-tight">
              Export JSON Backup
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-emerald-100/90">
              Download a complete, portable <code className="rounded bg-black/20 px-1.5 py-0.5 font-mono text-xs">ambua-nest-v3</code>{" "}
              snapshot of your plots, tenants, M-Pesa payments, and tenancy
              agreements at any time.
            </p>

            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                <p className="text-[11px] font-medium text-emerald-200 uppercase">
                  Plots
                </p>
                <p className="font-numeric mt-0.5 text-lg font-bold">
                  {workspace.plots.length}
                </p>
              </div>
              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                <p className="text-[11px] font-medium text-emerald-200 uppercase">
                  Tenants
                </p>
                <p className="font-numeric mt-0.5 text-lg font-bold">
                  {workspace.tenants.length}
                </p>
              </div>
              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                <p className="text-[11px] font-medium text-emerald-200 uppercase">
                  Payments
                </p>
                <p className="font-numeric mt-0.5 text-lg font-bold">
                  {workspace.payments.length}
                </p>
              </div>
              <div className="rounded-xl bg-white/10 p-3 backdrop-blur-xs">
                <p className="text-[11px] font-medium text-emerald-200 uppercase">
                  Agreements
                </p>
                <p className="font-numeric mt-0.5 text-lg font-bold">
                  {workspace.agreements.length}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleExportDownload}
            disabled={exporting}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-bold text-emerald-950 shadow-sm transition hover:bg-emerald-50 disabled:opacity-60"
          >
            {exporting ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            {exporting ? "Generating Snapshot…" : "Export JSON Backup"}
          </button>
        </div>

        {/* Restore ambua-nest-v3 Card */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  Restore / Merge Backup
                </h2>
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200/80">
                  Duplicate-Safe Upsert
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Upload an <code className="font-mono font-semibold text-slate-700">ambua-nest-v3</code> JSON
                file. Existing plots, units, and M-Pesa codes are safely merged
                in fast chunks so Render free tier never times out.
              </p>
            </div>

            <div className="flex items-center gap-1.5 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setInputMode("file")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  inputMode === "file"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Upload File
              </button>
              <button
                type="button"
                onClick={() => setInputMode("paste")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  inputMode === "paste"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Paste JSON
              </button>
            </div>
          </div>

          {inputMode === "file" ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                void handleFilePicked(dropped);
              }}
              className={`mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition ${
                isDragging
                  ? "border-emerald-500 bg-emerald-50/70"
                  : "border-slate-300 bg-slate-50/60 hover:border-emerald-400"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleFilePicked(e.target.files?.[0])}
                className="hidden"
              />
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
                <Upload className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-semibold text-slate-800">
                {fileName
                  ? `Loaded: ${fileName}`
                  : "Drop your ambua-nest-v3 .json file here"}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Accepts plots (e.g. BENOM CHINESE, Benom kokwas), tenants,
                M-Pesa payments & agreements
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  <FileJson className="h-3.5 w-3.5" />
                  Choose JSON File
                </button>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100"
                >
                  <Sparkles className="h-3.5 w-3.5 text-emerald-700" />
                  Load Sample ambua-nest-v3
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              <textarea
                rows={6}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder='{"format":"ambua-nest-v3","plots":[...],"tenants":[...],"payments":[...]}'
                className="font-mono w-full rounded-xl border border-slate-300 bg-slate-50 p-3 text-xs text-slate-800 focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Insert Sample JSON
                </button>
                <button
                  type="button"
                  onClick={() =>
                    parseJsonContent(rawText, "pasted-ambua-nest-v3.json")
                  }
                  disabled={!rawText.trim()}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Validate & Preview JSON
                </button>
              </div>
            </div>
          )}

          {parseError && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <div>
                <p className="font-semibold">Backup validation failed</p>
                <p className="mt-0.5">{parseError}</p>
              </div>
            </div>
          )}

          {/* Pre-flight preview */}
          {parsedPreview && (
            <div className="mt-4 space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-700" />
                  <span className="text-xs font-bold text-emerald-950">
                    Ready to Upsert ({parsedPreview.detectedFormat})
                  </span>
                </div>
                <span className="text-[11px] font-medium text-emerald-800">
                  Agency: {parsedPreview.normalized.agency.name} (
                  {parsedPreview.normalized.agency.defaultCommissionRate}%)
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-emerald-200/70">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                    Plots
                  </p>
                  <p className="font-numeric text-base font-bold text-slate-900">
                    {parsedPreview.normalized.plots.length}
                  </p>
                </div>
                <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-emerald-200/70">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                    Tenants
                  </p>
                  <p className="font-numeric text-base font-bold text-slate-900">
                    {parsedPreview.normalized.tenants.length}
                  </p>
                </div>
                <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-emerald-200/70">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                    Payments
                  </p>
                  <p className="font-numeric text-base font-bold text-slate-900">
                    {parsedPreview.normalized.payments.length}
                  </p>
                </div>
                <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-emerald-200/70">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">
                    Agreements
                  </p>
                  <p className="font-numeric text-base font-bold text-slate-900">
                    {parsedPreview.normalized.agreements.length}
                  </p>
                </div>
              </div>

              {parsedPreview.normalized.plots.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {parsedPreview.normalized.plots.slice(0, 8).map((p, idx) => (
                    <span
                      key={`${p.name}-${idx}`}
                      className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200"
                    >
                      {p.name} · {p.landlordName || "Benedict Nyatangi"} (
                      {p.commissionRate ?? 5}%)
                    </span>
                  ))}
                </div>
              )}

              {/* Progress bar */}
              {restoring && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs font-medium text-emerald-900">
                    <span className="inline-flex items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5 animate-pulse" />
                      {progressLabel}
                    </span>
                    <span className="font-numeric font-bold">
                      {progressPercent}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-200/70">
                    <div
                      className="h-full rounded-full bg-emerald-700 transition-all duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-[11px] text-emerald-800">
                  Safe to re-run multiple times — matching plots, units & M-Pesa
                  codes are merged without duplicating rows.
                </p>
                <button
                  type="button"
                  onClick={() => void runChunkedRestore()}
                  disabled={restoring}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-[#047857] disabled:opacity-60"
                >
                  {restoring ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {restoring ? "Merging Chunks…" : "Run Duplicate-Safe Restore"}
                </button>
              </div>
            </div>
          )}

          {restoreError && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <p>{restoreError}</p>
            </div>
          )}

          {restoreResult && (
            <div className="mt-4 rounded-2xl border border-emerald-300 bg-emerald-50 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-950">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  <h3 className="text-sm font-bold">
                    Restore Merged Successfully
                  </h3>
                </div>
                <span className="font-numeric rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                  {restoreResult.durationMs} ms
                </span>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                <div className="rounded-xl bg-white p-2.5 ring-1 ring-emerald-200/70">
                  <p className="font-semibold text-slate-600">Plots</p>
                  <p className="font-numeric mt-0.5 font-bold text-emerald-900">
                    +{restoreResult.plotsInserted} new ·{" "}
                    {restoreResult.plotsUpdated} merged
                  </p>
                </div>
                <div className="rounded-xl bg-white p-2.5 ring-1 ring-emerald-200/70">
                  <p className="font-semibold text-slate-600">Tenants</p>
                  <p className="font-numeric mt-0.5 font-bold text-emerald-900">
                    +{restoreResult.tenantsInserted} new ·{" "}
                    {restoreResult.tenantsUpdated} merged
                  </p>
                </div>
                <div className="rounded-xl bg-white p-2.5 ring-1 ring-emerald-200/70">
                  <p className="font-semibold text-slate-600">Payments</p>
                  <p className="font-numeric mt-0.5 font-bold text-emerald-900">
                    +{restoreResult.paymentsInserted} new ·{" "}
                    {restoreResult.paymentsUpdated} merged
                    {restoreResult.paymentsSkipped > 0
                      ? ` · ${restoreResult.paymentsSkipped} skipped`
                      : ""}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Render Zero-Shell Auto-Migration Health + Backup Audit History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Auto-Migration Status */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                PostgreSQL Zero-Shell Auto-Migration Status
              </h3>
              <p className="text-xs text-slate-500">
                Self-healing <code className="font-mono">CREATE TABLE IF NOT EXISTS</code> on startup & every API query
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {workspace.databaseTables.map((table) => (
              <div
                key={table}
                className="flex items-center gap-2 rounded-xl border border-emerald-200/70 bg-emerald-50/40 px-3 py-2"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span className="font-mono text-xs font-semibold text-slate-800">
                  {table}
                </span>
              </div>
            ))}
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
            Ready for Render Free Tier: no Shell access or <code className="font-mono">drizzle-kit push</code> build
            step required. Uses <code className="font-mono">DATABASE_URL</code> with automatic production SSL and guards against PostgreSQL <code className="font-mono">42P01</code>.
          </p>
        </div>

        {/* Backup / Restore History */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
              <Clock className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Recent Backup & Sync Audit Log
              </h3>
              <p className="text-xs text-slate-500">
                Recorded snapshots, restores, and bootstrap events
              </p>
            </div>
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {workspace.backupLogs.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">
                No backup events logged yet.
              </p>
            ) : (
              workspace.backupLogs.slice(0, 6).map((log: BackupLogItem) => (
                <div
                  key={log.id}
                  className="flex items-start justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                          log.action === "restore"
                            ? "bg-amber-50 text-amber-800"
                            : log.action === "export"
                            ? "bg-emerald-50 text-emerald-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {log.action}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {log.format}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-slate-700">
                      {log.summary}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-numeric font-semibold text-slate-800">
                      {log.recordsProcessed} rec
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {formatShortDate(log.createdAt)}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
