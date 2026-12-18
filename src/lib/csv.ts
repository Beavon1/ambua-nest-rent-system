/**
 * CSV export helpers (RFC 4180 quoting, UTF-8 BOM so Excel opens KES amounts
 * and long phone numbers correctly).
 */

export interface CsvColumn<T> {
  /** Property name on the source row. */
  key: keyof T | string;
  /** Column header shown in the spreadsheet. */
  label: string;
  /** Optional value formatter. */
  value?: (row: T) => string | number | boolean | null | undefined;
}

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw =
    typeof value === "boolean"
      ? value
        ? "YES"
        : "NO"
      : typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : ""
      : String(value);

  // Neutralise spreadsheet formula injection (=, +, -, @, tab, CR at cell start)
  // before quoting. Tenant names are user input.
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;

  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function buildCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const header = columns.map((col) => escapeCell(col.label)).join(",");
  const body = rows.map((row) =>
    columns
      .map((col) => {
        const value = col.value
          ? col.value(row)
          : (row as Record<string, unknown>)[String(col.key)];
        return escapeCell(value);
      })
      .join(",")
  );
  return [header, ...body].join("\r\n");
}

function filenameStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Builds a download response with a dated filename. */
export function csvResponse(baseName: string, csv: string): Response {
  const filename = `${baseName}-${filenameStamp()}.csv`;
  // \uFEFF = UTF-8 BOM, so Excel does not mangle the columns.
  return new Response(`\uFEFF${csv}`, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
