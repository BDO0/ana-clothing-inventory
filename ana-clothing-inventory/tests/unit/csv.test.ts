// Unit tests — CSV export formatting (one implementation for every download).
import { describe, it, expect } from "vitest";
import { toCsv, buildCsvBlob } from "../../src/lib/csv";

describe("csv — toCsv", () => {
  it("joins rows with CRLF (the only line ending Excel accepts everywhere)", () => {
    const csv = toCsv([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(csv).toBe("a,b\r\nc,d");
    expect(csv).not.toContain("\n\n");
  });

  it("quotes cells that contain a comma", () => {
    expect(toCsv([["Hoodie, black", "10"]])).toBe('"Hoodie, black",10');
  });

  it("doubles inner quotes", () => {
    expect(toCsv([['6" wide']])).toBe('"6"" wide"');
  });

  it("quotes cells containing line breaks so the row never splits", () => {
    expect(toCsv([["line1\nline2"]])).toBe('"line1\nline2"');
    expect(toCsv([["line1\r\nline2"]])).toBe('"line1\r\nline2"');
  });

  it("keeps numbers unquoted so a spreadsheet can still sum them", () => {
    expect(toCsv([["Total", 42, 0]])).toBe("Total,42,0");
  });

  it("quotes cells with leading or trailing spaces", () => {
    expect(toCsv([[" padded "]])).toBe('" padded "');
  });

  it("renders null and undefined as empty cells", () => {
    expect(toCsv([[null, undefined, "x"]])).toBe(",,x");
  });

  it("keeps a null cell inside a quoted row aligned", () => {
    expect(toCsv([["a,b", null, 3]])).toBe('"a,b",,3');
  });

  it("preserves non-ASCII product names", () => {
    expect(toCsv([["قميص أبيض", "T-shirt é"]])).toBe("قميص أبيض,T-shirt é");
  });
});

describe("csv — buildCsvBlob", () => {
  it("starts with a UTF-8 BOM so Excel does not mangle Arabic names", async () => {
    const blob = buildCsvBlob([["Name"], ["قميص"]]);
    // Blob.text() decodes with BOM removal, so inspect the raw bytes.
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    expect(blob.type).toBe("text/csv;charset=utf-8;");
  });
});
