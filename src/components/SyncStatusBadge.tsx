"use client";

import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  CloudOff,
  RefreshCw,
  AlertTriangle,
  UploadCloud,
} from "lucide-react";
import { formatRelativeSync } from "@/lib/format";

export type SyncState = "synced" | "syncing" | "offline" | "error";

interface SyncStatusBadgeProps {
  syncState: SyncState;
  isOnline: boolean;
  lastSyncedAt: string | null;
  pendingOfflineCount: number;
  onSyncNow: () => void;
}

export function SyncStatusBadge({
  syncState,
  isOnline,
  lastSyncedAt,
  pendingOfflineCount,
  onSyncNow,
}: SyncStatusBadgeProps) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 15000);
    return () => clearInterval(id);
  }, []);

  if (!isOnline || syncState === "offline") {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        title="Working from cached snapshot. Click to retry connection."
        className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
      >
        <CloudOff className="h-3.5 w-3.5 text-amber-600" />
        <span className="hidden sm:inline">Offline Mode</span>
        <span className="sm:hidden">Offline</span>
        {pendingOfflineCount > 0 && (
          <span className="rounded-full bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            {pendingOfflineCount} queued
          </span>
        )}
      </button>
    );
  }

  if (syncState === "syncing") {
    return (
      <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
        <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-600" />
        <span>
          {pendingOfflineCount > 0
            ? `Syncing ${pendingOfflineCount} queued…`
            : "Syncing…"}
        </span>
      </div>
    );
  }

  if (syncState === "error") {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        className="inline-flex items-center gap-2 rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-100"
      >
        <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
        <span>Sync Retry</span>
      </button>
    );
  }

  if (pendingOfflineCount > 0) {
    return (
      <button
        type="button"
        onClick={onSyncNow}
        className="inline-flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100"
      >
        <UploadCloud className="h-3.5 w-3.5 text-amber-600" />
        <span>Push {pendingOfflineCount} queued</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onSyncNow}
      title={`PostgreSQL synced ${formatRelativeSync(lastSyncedAt)}. Click to refresh.`}
      className="group inline-flex items-center gap-2 rounded-full border border-emerald-200/80 bg-emerald-50/80 px-3 py-1.5 text-xs font-medium text-emerald-900 transition hover:border-emerald-300 hover:bg-emerald-100/70"
    >
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
      </span>
      <CheckCircle2 className="hidden h-3.5 w-3.5 text-emerald-600 sm:block" />
      <span className="font-semibold">Synced</span>
      <span className="hidden text-emerald-700/80 md:inline">
        · {formatRelativeSync(lastSyncedAt)}
      </span>
    </button>
  );
}
