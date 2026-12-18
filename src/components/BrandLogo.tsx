"use client";

import React from "react";
import type { Agency } from "@/lib/types";

interface BrandLogoProps {
  agency: Pick<Agency, "name" | "logoUrl" | "logoScale">;
  baseSizePx?: number;
  className?: string;
}

export function BrandLogo({
  agency,
  baseSizePx = 44,
  className = "",
}: BrandLogoProps) {
  const src = agency.logoUrl?.trim() ? agency.logoUrl : "/images/ambua-logo.png";
  const scale = Math.min(180, Math.max(50, Number(agency.logoScale) || 100));
  const computedPx = Math.round((baseSizePx * scale) / 100);

  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-emerald-950/5 ring-1 ring-slate-200/80 ${className}`}
      style={{
        width: `${computedPx}px`,
        height: `${computedPx}px`,
      }}
    >
      <img
        src={src}
        alt={`${agency.name || "Ambua Nest Realty"} Logo`}
        className="h-full w-full object-contain"
      />
    </div>
  );
}
