/**
 * Parser for the operator rich-report view. Invalid or non-v2 bodies stay
 * unstructured so the UI can fall back to the stored JSON text.
 */

import { describe, expect, it } from "vitest";
import { parseRichReport, prettyReportJson } from "../features/dumps/rich-report-document";

describe("parseRichReport", () => {
  it("returns null for text that is not a schema version 2 document", () => {
    expect(parseRichReport("")).toBeNull();
    expect(parseRichReport("{")).toBeNull();
    expect(parseRichReport("[]")).toBeNull();
    expect(parseRichReport("\"just a string\"")).toBeNull();
    expect(parseRichReport(JSON.stringify({ schemaVersion: 1, evidence: [] }))).toBeNull();
    expect(parseRichReport(JSON.stringify({ schemaVersion: "2", evidence: [] }))).toBeNull();
    expect(parseRichReport(JSON.stringify({ schemaVersion: 2, summary: "compact only" }))).toBeNull();
  });

  it("reads the remaining sections and leaves compact fields out of the view model", () => {
    const parsed = parseRichReport(
      JSON.stringify({
        schemaVersion: 2,
        reportId: `r2_${"ab".repeat(32)}`,
        summary: "kept only in the raw document",
        exception: {
          status: "present",
          code: "0xc0000005",
          address: "0x1000",
          parameters: ["0x0", 12, "0x1"],
          access: { operation: "read", address: "0x0", underlyingStatus: null },
          evidenceRefs: ["exception"],
        },
        stack: {
          status: "unavailable",
          frames: [{ index: 2, function: "Later" }, "skip", { index: 0, module: "electron", function: "Crash" }],
          limitations: ["no symbols", 4],
        },
        evidence: [{ id: "exception", command: ".exr -1", status: "failed", text: "<script>", truncated: false, error: "nope" }, null],
        completeness: { omissions: ["stack"], truncated: true },
      }),
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.schemaVersion).toBe(2);
    expect(parsed?.reportId).toBe(`r2_${"ab".repeat(32)}`);
    expect(parsed?.exception?.address).toBe("0x1000");
    expect(parsed?.exception?.parameters).toEqual(["0x0", "0x1"]);
    expect(parsed?.exception?.access?.operation).toBe("read");
    expect(parsed?.stack?.frames.map((frame) => frame.index)).toEqual([2, 0]);
    expect(parsed?.stack?.frames[1]?.functionName).toBe("Crash");
    expect(parsed?.stack?.limitations).toEqual(["no symbols"]);
    expect(parsed?.evidence).toHaveLength(1);
    expect(parsed?.evidence?.[0]?.text).toBe("<script>");
    expect(parsed?.evidence?.[0]?.error).toBe("nope");
    expect(parsed?.completeness).toEqual({ omissions: ["stack"], truncated: true });
    expect(parsed && "summary" in parsed).toBe(false);
  });

  it("pretty-prints stored JSON and echoes text that is not JSON", () => {
    expect(prettyReportJson("{\"b\":1,\"a\":2}")).toBe('{\n  "b": 1,\n  "a": 2\n}');
    expect(prettyReportJson("{not json")).toBe("{not json");
  });
});
