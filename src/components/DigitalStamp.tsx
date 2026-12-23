"use client";

import React from "react";
import type { StampSnapshot } from "@/lib/signature-types";

/**
 * Digital stamp renderer.
 *
 * Two modes, both driven by the snapshot saved in the signature vault:
 *   • `vector` — a generated seal: entity name (e.g. `BENOM ENTERPRISES`) around
 *     the ring, tagline, registration number and a centre box text, all in the
 *     stamp's own colour. No image asset needed.
 *   • `image`  — an uploaded PNG (a scanned company stamp).
 *
 * Rendering is pure and snapshot-driven: a document or receipt prints exactly
 * the stamp that was saved when it was signed, even if the vault changed later.
 */
export function DigitalStamp({
  stamp,
  dateText,
  size = 148,
  rotationOverride,
  className = "",
}: {
  stamp: Partial<StampSnapshot> | null | undefined;
  dateText?: string;
  size?: number;
  rotationOverride?: number;
  className?: string;
}) {
  if (!stamp) return null;

  const ink = /^#[0-9a-fA-F]{6}$/.test(stamp.color ?? "") ? stamp.color! : "#0F3D2E";
  const rotation = Number.isFinite(rotationOverride) ? Number(rotationOverride) : Number(stamp.rotation ?? -6);
  const opacity = Math.min(1, Math.max(0.3, Number(stamp.opacity ?? 0.9)));
  const entity = (stamp.entityName ?? "").toUpperCase();
  const tagline = (stamp.tagline ?? "").toUpperCase();
  const registration = (stamp.registration ?? "").toUpperCase();
  const boxText = (stamp.boxText ?? "").toUpperCase();

  if (stamp.mode === "image" && (stamp.imageUrl ?? "").trim()) {
    return (
      <div
        className={`pointer-events-none inline-flex select-none flex-col items-center ${className}`}
        style={{ transform: `rotate(${rotation}deg)`, opacity }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={stamp.imageUrl}
          alt={`${entity || "Official"} stamp`}
          className="object-contain mix-blend-multiply"
          style={{ maxHeight: size, maxWidth: size * 1.15 }}
        />
        {dateText && (
          <span className="mt-0.5 font-mono text-[8px] font-bold tracking-widest" style={{ color: ink }}>
            {dateText}
          </span>
        )}
      </div>
    );
  }

  if (stamp.mode !== "vector") return null;

  const view = 200;
  const center = view / 2;
  const radius = center - 8;
  // Curve the entity name around the top of the seal and the box text below it.
  const arc = (text: string, r: number, fontSize: number, sweep = 210) => {
    if (!text) return null;
    const chars = text.slice(0, 34).split("");
    const step = sweep / Math.max(chars.length, 1);
    return chars.map((char, index) => {
      const angle = -sweep / 2 + step * index + step / 2 - 90;
      const rad = (angle * Math.PI) / 180;
      return (
        <text
          key={`${char}-${index}`}
          x={center + r * Math.cos(rad)}
          y={center + r * Math.sin(rad)}
          fill={ink}
          fontSize={fontSize}
          fontWeight={800}
          textAnchor="middle"
          dominantBaseline="middle"
          transform={`rotate(${angle + 90} ${center + r * Math.cos(rad)} ${center + r * Math.sin(rad)})`}
          style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif", letterSpacing: "0.06em" }}
        >
          {char}
        </text>
      );
    });
  };

  return (
    <div
      className={`pointer-events-none inline-flex select-none items-center justify-center ${className}`}
      style={{ transform: `rotate(${rotation}deg)`, opacity }}
      role="img"
      aria-label={`${entity || "Official"} digital stamp`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${view} ${view}`}>
        <circle cx={center} cy={center} r={radius} fill="none" stroke={ink} strokeWidth={4} />
        <circle cx={center} cy={center} r={radius - 9} fill="none" stroke={ink} strokeWidth={1.6} />
        <circle cx={center} cy={center} r={radius - 34} fill="none" stroke={ink} strokeWidth={1.2} />

        {/* Entity name */}
        {entity ? (
          entity.length > 18 ? (
            arc(entity, radius - 20, 13)
          ) : (
            <text
              x={center}
              y={center - 44}
              fill={ink}
              fontSize={15}
              fontWeight={800}
              textAnchor="middle"
              style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif", letterSpacing: "0.08em" }}
            >
              {entity}
            </text>
          )
        ) : null}

        {/* Tagline */}
        {tagline && (
          <text
            x={center}
            y={center - 27}
            fill={ink}
            fontSize={8}
            fontWeight={700}
            textAnchor="middle"
            opacity={0.9}
            style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif", letterSpacing: "0.12em" }}
          >
            {tagline}
          </text>
        )}

        {/* Centre box: registration / box text */}
        <rect
          x={center - 52}
          y={center - 8}
          width={104}
          height={34}
          rx={4}
          fill="none"
          stroke={ink}
          strokeWidth={1.4}
        />
        {registration && (
          <text
            x={center}
            y={center + 5}
            fill={ink}
            fontSize={8.5}
            fontWeight={800}
            textAnchor="middle"
            style={{ fontFamily: "ui-monospace, monospace", letterSpacing: "0.1em" }}
          >
            {registration}
          </text>
        )}
        {boxText && (
          <text
            x={center}
            y={center + 18}
            fill={ink}
            fontSize={8}
            fontWeight={700}
            textAnchor="middle"
            style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif", letterSpacing: "0.14em" }}
          >
            {boxText}
          </text>
        )}

        {/* Bottom ornaments + date */}
        <text
          x={center}
          y={center + 55}
          fill={ink}
          fontSize={9}
          fontWeight={800}
          textAnchor="middle"
          style={{ fontFamily: "ui-monospace, monospace", letterSpacing: "0.16em" }}
        >
          {dateText || "SIGNED"}
        </text>
        <line
          x1={center - 30}
          y1={center + 63}
          x2={center + 30}
          y2={center + 63}
          stroke={ink}
          strokeWidth={1}
          opacity={0.7}
        />
      </svg>
    </div>
  );
}
