// CSV export — one correct implementation for every download in the app.
//
// Rules that matter in practice:
//  • A cell is quoted only when it must be (comma, quote, CR/LF, edge spaces),
//    so numbers stay numbers in Excel and can still be summed.
//  • Quotes are escaped by doubling them ("" inside a quoted cell).
//  • Rows are joined with CRLF — the only line ending Excel accepts everywhere.
//  • The file starts with a UTF-8 BOM, without which Excel mis-decodes Arabic
//    and accented product names into mojibake.

export type CsvCell = string | number | null | undefined;

const NEEDS_QUOTING = /[",\r\n]|^\s|\s$/;

function escapeCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (!NEEDS_QUOTING.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Build the CSV text (no BOM, CRLF line endings). */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<CsvCell>>): string {
  return rows.map((row) => row.map(escapeCell).join(",")).join("\r\n");
}

/** Blob ready to download — includes the UTF-8 BOM. */
export function buildCsvBlob(rows: ReadonlyArray<ReadonlyArray<CsvCell>>): Blob {
  return new Blob([`\uFEFF${toCsv(rows)}`], { type: "text/csv;charset=utf-8;" });
}

/**
 * Trigger a browser download of `rows` as `filename`.
 *
 * No-ops where object URLs are unavailable (SSR, some test environments)
 * instead of throwing inside a click handler.
 */
export function downloadCsv(
  filename: string,
  rows: ReadonlyArray<ReadonlyArray<CsvCell>>
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  if (typeof URL.createObjectURL !== "function") return;

  const url = URL.createObjectURL(buildCsvBlob(rows));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke on the next tick: Safari cancels the download if the URL dies first.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
