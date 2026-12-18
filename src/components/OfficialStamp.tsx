"use client";

import React from "react";
import type { Agency } from "@/lib/types";

export type StampConfig = Pick<
  Agency,
  | "stampMode"
  | "stampImageUrl"
  | "stampTitle"
  | "stampSubtitle"
  | "stampFooter"
  | "stampColor"
  | "stampBorderStyle"
  | "stampRotation"
  | "stampOpacity"
  | "stampPosition"
  | "stampScale"
>;

interface OfficialStampProps {
  config: StampConfig;
  dateText?: string;
  overrideFooter?: string;
  overrideSubtitle?: string;
  compact?: boolean;
  className?: string;
}

export function OfficialStamp({
  config,
  dateText,
  overrideFooter,
  overrideSubtitle,
  compact = false,
  className = "",
}: OfficialStampProps) {
  const ink = config.stampColor || "#064E3B";
  const title = (config.stampTitle || "AMBUA NEST REALTY").toUpperCase();
  const subtitle = (
    overrideSubtitle ||
    config.stampSubtitle ||
    "ELDORET • OFFICIAL"
  ).toUpperCase();
  const footer = (
    overrideFooter ||
    config.stampFooter ||
    "PAID & VERIFIED"
  ).toUpperCase();
  const rotation = Number.isFinite(config.stampRotation)
    ? config.stampRotation
    : -8;
  const opacity = Number.isFinite(config.stampOpacity)
    ? Math.min(1, Math.max(0.2, config.stampOpacity))
    : 0.88;
  const scaleFactor =
    (Math.min(160, Math.max(60, Number(config.stampScale) || 100)) / 100) *
    (compact ? 0.8 : 1);

  const transformStyle: React.CSSProperties = {
    transform: `rotate(${rotation}deg) scale(${scaleFactor})`,
    opacity,
    transformOrigin: "center center",
  };

  // Custom uploaded stamp image mode
  if (config.stampMode === "image" && config.stampImageUrl?.trim()) {
    return (
      <div
        className={`pointer-events-none inline-flex flex-col items-center select-none ${className}`}
        style={transformStyle}
      >
        <img
          src={config.stampImageUrl}
          alt="Official Agency Stamp"
          className="max-h-32 max-w-44 object-contain mix-blend-multiply"
        />
        {(overrideFooter || dateText) && (
          <div
            className="mt-1 rounded border px-2 py-0.5 text-center font-mono text-[9px] font-extrabold tracking-widest uppercase"
            style={{
              borderColor: ink,
              color: ink,
              backgroundColor: "rgba(255,255,255,0.85)",
            }}
          >
            {overrideFooter ? `${overrideFooter}` : ""}
            {overrideFooter && dateText ? " · " : ""}
            {dateText || ""}
          </div>
        )}
      </div>
    );
  }

  const borderStyle = config.stampBorderStyle || "double-circle";

  // 1. Double-Circle Official Rubber Seal (SVG)
  if (borderStyle === "double-circle") {
    return (
      <div
        className={`pointer-events-none inline-flex items-center justify-center select-none ${className}`}
        style={transformStyle}
      >
        <svg
          width="156"
          height="156"
          viewBox="0 0 180 180"
          role="img"
          aria-label={`${title} ${footer} official stamp`}
          className="overflow-visible"
        >
          <defs>
            <path
              id="stampTopArc"
              d="M 28,90 A 62,62 0 1,1 152,90"
            />
            <path
              id="stampBottomArc"
              d="M 152,92 A 62,62 0 1,1 28,92"
            />
          </defs>
          {/* Outer double border */}
          <circle
            cx="90"
            cy="90"
            r="84"
            fill="rgba(255,255,255,0.82)"
            stroke={ink}
            strokeWidth="3.5"
          />
          <circle
            cx="90"
            cy="90"
            r="77"
            fill="none"
            stroke={ink}
            strokeWidth="1.4"
            strokeDasharray="3 2"
          />
          <circle
            cx="90"
            cy="90"
            r="52"
            fill="none"
            stroke={ink}
            strokeWidth="1.5"
          />
          {/* Top curved agency text */}
          <text
            fill={ink}
            fontSize="10.5"
            fontWeight="800"
            letterSpacing="1.8"
          >
            <textPath
              href="#stampTopArc"
              startOffset="50%"
              textAnchor="middle"
            >
              {title.slice(0, 26)}
            </textPath>
          </text>
          {/* Bottom curved subtitle */}
          <text
            fill={ink}
            fontSize="9"
            fontWeight="700"
            letterSpacing="1.4"
          >
            <textPath
              href="#stampBottomArc"
              startOffset="50%"
              textAnchor="middle"
            >
              {subtitle.slice(0, 26)}
            </textPath>
          </text>
          {/* Stars */}
          <text x="20" y="94" fill={ink} fontSize="11" fontWeight="900">
            ★
          </text>
          <text x="150" y="94" fill={ink} fontSize="11" fontWeight="900">
            ★
          </text>
          {/* Center ribbon / status */}
          <line x1="42" y1="74" x2="138" y2="74" stroke={ink} strokeWidth="1.2" />
          <line x1="42" y1="108" x2="138" y2="108" stroke={ink} strokeWidth="1.2" />
          <text
            x="90"
            y="89"
            fill={ink}
            fontSize={footer.length > 18 ? "7.5" : "9.5"}
            fontWeight="900"
            textAnchor="middle"
            letterSpacing="0.8"
          >
            {footer.length > 22 ? footer.slice(0, 22) : footer}
          </text>
          {footer.length > 22 && (
            <text
              x="90"
              y="99"
              fill={ink}
              fontSize="7.2"
              fontWeight="900"
              textAnchor="middle"
              letterSpacing="0.7"
            >
              {footer.slice(22, 44)}
            </text>
          )}
          <text
            x="90"
            y={footer.length > 22 ? "122" : "103"}
            fill={ink}
            fontSize="8.5"
            fontWeight="700"
            fontFamily="monospace"
            textAnchor="middle"
          >
            {dateText || "OFFICIAL SEAL"}
          </text>
        </svg>
      </div>
    );
  }

  // 2. Oval Badge Seal
  if (borderStyle === "badge-oval") {
    return (
      <div
        className={`pointer-events-none inline-flex items-center justify-center select-none ${className}`}
        style={transformStyle}
      >
        <div
          className="flex min-w-[185px] flex-col items-center justify-center rounded-full border-[3px] px-6 py-3 text-center"
          style={{
            borderColor: ink,
            color: ink,
            backgroundColor: "rgba(255,255,255,0.86)",
            boxShadow: `inset 0 0 0 2px #ffffff, inset 0 0 0 3.5px ${ink}`,
          }}
        >
          <span className="text-[10px] font-black tracking-[0.16em] uppercase">
            {title}
          </span>
          <span
            className="my-1 block h-px w-full opacity-60"
            style={{ backgroundColor: ink }}
          />
          <span className="text-[11px] leading-tight font-extrabold tracking-wider uppercase">
            {footer}
          </span>
          <span className="mt-1 font-mono text-[9px] font-bold tracking-widest opacity-90">
            {dateText || subtitle}
          </span>
        </div>
      </div>
    );
  }

  // 3. Rectangle Double / Dashed Rectangular Rubber Stamp
  const isDashed = borderStyle === "dashed-rect";
  return (
    <div
      className={`pointer-events-none inline-flex items-center justify-center select-none ${className}`}
      style={transformStyle}
    >
      <div
        className="min-w-[180px] rounded-lg px-4 py-2.5 text-center"
        style={{
          color: ink,
          border: isDashed ? `2.5px dashed ${ink}` : `3px double ${ink}`,
          backgroundColor: "rgba(255,255,255,0.86)",
          outline: isDashed ? `1px solid ${ink}` : undefined,
          outlineOffset: isDashed ? "3px" : undefined,
        }}
      >
        <p className="text-[10px] font-black tracking-[0.15em] uppercase">
          {title}
        </p>
        <p className="mt-0.5 text-[8.5px] font-bold tracking-[0.12em] uppercase opacity-85">
          {subtitle}
        </p>
        <div
          className="my-1.5 border-y py-1 text-[11px] leading-tight font-black tracking-wider uppercase"
          style={{ borderColor: ink }}
        >
          {footer}
        </div>
        {dateText && (
          <p className="font-mono text-[9.5px] font-bold tracking-widest">
            {dateText}
          </p>
        )}
      </div>
    </div>
  );
}
