"use client";

import React from "react";
import type { Agency } from "@/lib/types";
import { agencyLogoSrc, brandInitials } from "@/lib/brand-mark";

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
  const src = agencyLogoSrc(agency.logoUrl);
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
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={`${agency.name || "Agency"} logo`}
          className="h-full w-full object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className="font-numeric flex h-full w-full items-center justify-center rounded-xl bg-[#064E3B] text-[0.9em] font-black tracking-tight text-white"
        >
          {brandInitials(agency.name)}
        </span>
      )}
    </div>
  );
}
