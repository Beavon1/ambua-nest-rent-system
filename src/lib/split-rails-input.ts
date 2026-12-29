/**
 * Validation for the split rent / penalty payment rails (migration 0033).
 *
 * `''` means "inherit": a property with no rent rail follows the workspace (or
 * its landlord rail), and a property with no penalty rail follows the workspace
 * penalty rail. Values are only printed — no ledger figure, commission, viewing
 * or commitment fee, or receipt is recalculated here.
 */
import { z } from "zod";

/** Per-property overrides. */
export const plotSplitRailsShape = {
  rentPaybill: z.string().trim().max(40).optional(),
  rentTill: z.string().trim().max(40).optional(),
  rentAccountName: z.string().trim().max(60).optional(),
  penaltyTill: z.string().trim().max(40).optional(),
  penaltyPaybill: z.string().trim().max(40).optional(),
  penaltyAccountName: z.string().trim().max(120).optional(),
};

/** Workspace (agency) rails. */
export const workspaceSplitRailsShape = {
  rentPaybill: z.string().trim().max(40).optional(),
  rentTill: z.string().trim().max(40).optional(),
  rentAccountName: z.string().trim().max(60).optional(),
  penaltyTill: z.string().trim().max(40).optional(),
  penaltyPaybill: z.string().trim().max(40).optional(),
  penaltyAccountName: z.string().trim().max(120).optional(),
};

export type SplitRailsInput = {
  rentPaybill?: string;
  rentTill?: string;
  rentAccountName?: string;
  penaltyTill?: string;
  penaltyPaybill?: string;
  penaltyAccountName?: string;
};

const KEYS = [
  "rentPaybill",
  "rentTill",
  "rentAccountName",
  "penaltyTill",
  "penaltyPaybill",
  "penaltyAccountName",
] as const;

/**
 * Only the keys that were actually sent are written, so a partial update can
 * never blank a rail by accident. Digits-only numbers keep the printed line
 * clean; everything else is stored as typed.
 */
export function splitRailsPatch(input: SplitRailsInput): Partial<Record<
  (typeof KEYS)[number],
  string
>> {
  const patch: Partial<Record<(typeof KEYS)[number], string>> = {};
  for (const key of KEYS) {
    const value = input[key];
    if (value === undefined) continue;
    patch[key] =
      key.endsWith("Name")
        ? value.trim()
        : value.replace(/[^\dA-Za-z-]/g, "").slice(0, 40);
  }
  return patch;
}

/** TRUE when at least one split-rail key is present in a request body. */
export function hasSplitRails(input: SplitRailsInput): boolean {
  return KEYS.some((key) => input[key] !== undefined);
}
