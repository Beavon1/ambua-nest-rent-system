"use client";

import React from "react";
import type { Agency } from "@/lib/types";

type SignatureConfig = Pick<
  Agency,
  "agentSignatureName" | "agentSignatureTitle" | "agentSignatureUrl" | "name"
>;

interface AgentSignatureProps {
  agency: SignatureConfig;
  dateText?: string;
  compact?: boolean;
  className?: string;
}

export function AgentSignature({
  agency,
  dateText,
  compact = false,
  className = "",
}: AgentSignatureProps) {
  const signerName =
    agency.agentSignatureName?.trim() || `${agency.name} Agent`;
  const signerTitle =
    agency.agentSignatureTitle?.trim() || "Authorized Managing Agent";

  return (
    <div className={`inline-flex flex-col items-start ${className}`}>
      <div
        className={`flex items-end ${
          compact ? "min-h-[34px]" : "min-h-[46px]"
        }`}
      >
        {agency.agentSignatureUrl?.trim() ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={agency.agentSignatureUrl}
            alt={`${signerName} signature`}
            className={`${
              compact ? "max-h-9 max-w-[140px]" : "max-h-12 max-w-[190px]"
            } object-contain mix-blend-multiply`}
          />
        ) : (
          <div className="select-none">
            <span
              className={`${
                compact ? "text-lg" : "text-2xl"
              } leading-none font-semibold tracking-wide text-[#064E3B] italic`}
              style={{
                fontFamily:
                  '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", Georgia, serif',
              }}
            >
              {signerName}
            </span>
          </div>
        )}
      </div>

      <div
        className={`mt-1 border-t border-slate-400 pt-1 ${
          compact ? "min-w-[140px]" : "min-w-[185px]"
        }`}
      >
        <p className="text-[10px] font-extrabold tracking-wide text-slate-800 uppercase">
          {signerName}
        </p>
        <p className="text-[9.5px] font-medium text-slate-500">
          {signerTitle}
          {dateText ? ` · ${dateText}` : ""}
        </p>
      </div>
    </div>
  );
}
