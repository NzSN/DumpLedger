/**
 * Analysis reports on the dump detail page.
 *
 * The compact v1 list loads only after dump detail is ready, and only for a
 * session that may read analyses. Analyzer strings render as text. A v2 hint
 * lazy-loads the rich report; a missing or unreadable body stays on the row.
 */

import { act } from "react";
import { describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { MAX_ANALYSES_PER_DUMP, type AnalysisListResponse, type DumpDetailResponse, type RichAnalysisReport } from "@dump-ledger/http-contracts";
import { HttpRequestError } from "../shared/http-client";
import { HttpClientProvider } from "../shared/http-client-context";
import { DumpDetailPage } from "../features/dumps/DumpDetailPage";
import { renderWeb } from "./render";
import { OperatorFakeHttpClient, renderFeaturePage, type OperatorResponder } from "./operator-fake-http-client";
import { analysisReportFixture, dumpDetailFixture } from "./operator-fixtures";

const DUMP_ID = "dump-9001";
const DETAIL_PATH = `/api/v1/dumps/${DUMP_ID}`;
const ANALYSES_PATH = `/api/v1/dumps/${DUMP_ID}/analyses`;

function deferredResponder<T>(): {
  responder: OperatorResponder;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { responder: () => promise, resolve };
}

function analysesError(retryable: boolean): HttpRequestError {
  return new HttpRequestError("Analysis reports could not be loaded.", {
    code: retryable ? "storage_unavailable" : "internal_error",
    status: retryable ? 503 : 500,
    retryable,
    path: ANALYSES_PATH,
  });
}

function richPath(analysisId: string): string {
  return `/api/v2/dumps/${DUMP_ID}/analyses/${analysisId}`;
}

function renderDump(fake: OperatorFakeHttpClient): { unmount: () => void } {
  const router = createMemoryRouter([{ path: "/dumps/:dumpId", element: <DumpDetailPage /> }], {
    initialEntries: [`/dumps/${DUMP_ID}`],
  });
  const view = render(
    <HttpClientProvider client={fake}>
      <RouterProvider router={router} />
    </HttpClientProvider>,
  );
  return { unmount: view.unmount };
}

function renderReadyDump(fake: OperatorFakeHttpClient, detail: DumpDetailResponse = dumpDetailFixture()): void {
  fake.setQueryResponder(DETAIL_PATH, () => detail);
  renderFeaturePage(fake, <DumpDetailPage />, { entry: `/dumps/${DUMP_ID}`, path: "/dumps/:dumpId" });
}

const HOSTILE_SUMMARY = "See https://evil.example/x and [click](https://evil.example) <script>alert(1)</script> **bold**";
const HOSTILE_KEY = "<img src=x onerror=alert(1)>";
const HOSTILE_FACT = "<script>alert('facts')</script>";
const HOSTILE_KIND = "triage <b>kind</b>";
const HOSTILE_NAME = "<svg onload=alert(1)>";

describe("Analysis reports panel", () => {
  it("waits for dump detail, then shows an empty list without calling v2", async () => {
    const fake = new OperatorFakeHttpClient();
    const held = deferredResponder<DumpDetailResponse>();
    fake.setQueryResponder(DETAIL_PATH, held.responder);
    fake.setQueryResponder(ANALYSES_PATH, () => ({ analyses: [] }));
    renderDump(fake);

    expect(await screen.findByText("Loading dump…")).toBeTruthy();
    expect(fake.queryCalls.some((call) => call.path === ANALYSES_PATH)).toBe(false);
    expect(screen.queryByRole("heading", { name: "Analysis reports" })).toBeNull();

    await act(async () => {
      held.resolve(dumpDetailFixture());
      await Promise.resolve();
    });

    expect(await screen.findByText("No analysis reports yet")).toBeTruthy();
    expect(screen.getByText(/An external analyzer can write them back after the dump is available/)).toBeTruthy();
    expect(screen.queryByText(/removed when this dump was purged/)).toBeNull();
    expect(screen.getByText("Available")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Lifecycle activity" })).toBeTruthy();
    expect(fake.queryCalls.filter((call) => call.path === ANALYSES_PATH)).toHaveLength(1);
    expect(fake.queryCalls.some((call) => call.path.startsWith("/api/v2/"))).toBe(false);
    expect(fake.mutationCalls).toHaveLength(0);
  });

  it("does not request analyses when the dump itself fails to load", async () => {
    const fake = new OperatorFakeHttpClient();
    fake.setQueryResponder(DETAIL_PATH, () => {
      throw new HttpRequestError("The requested resource was not found.", {
        code: "not_found",
        status: 404,
        retryable: false,
        path: DETAIL_PATH,
      });
    });
    renderDump(fake);

    expect(await screen.findByText("The requested resource was not found.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Analysis reports" })).toBeNull();
    expect(fake.queryCalls.some((call) => call.path === ANALYSES_PATH)).toBe(false);
  });

  it("lists newest reports first and renders analyzer text as text", async () => {
    const fake = new OperatorFakeHttpClient();
    const sha = "cd".repeat(32);
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId: "analysis-older",
          createdAt: "2026-09-02T08:00:00.000Z",
          outcome: "failed",
          summary: "",
          kind: "symbolication",
          name: "older-tool",
          version: "0.1.0",
          inputSha256: sha,
        }),
        analysisReportFixture({
          analysisId: "analysis-newer",
          createdAt: "2026-09-03T09:30:00.000Z",
          outcome: "completed",
          summary: HOSTILE_SUMMARY,
          kind: HOSTILE_KIND,
          name: HOSTILE_NAME,
          version: "2.0 <em>x</em>",
          inputSha256: sha,
          duplicateOf: "dump-4444",
          facts: {
            [HOSTILE_KEY]: HOSTILE_FACT,
            note: "plain note",
            count: 7,
            ok: false,
            missing: null,
            nested: { html: "<b>nope</b>" },
            list: ["<a href='https://evil.example'>click</a>"],
          },
        }),
      ],
    }));
    renderReadyDump(fake);

    expect(await screen.findByText(HOSTILE_SUMMARY)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Analysis reports" })).toBeTruthy();
    expect(screen.getByText("2 reports")).toBeTruthy();
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("2026-09-03 09:30:00 UTC")).toBeTruthy();
    expect(screen.getByText("2026-09-02 08:00:00 UTC")).toBeTruthy();

    const panel = screen.getByRole("heading", { name: "Analysis reports" }).closest("section");
    expect(panel).not.toBeNull();
    const newer = screen.getByText(HOSTILE_SUMMARY);
    const olderId = screen.getByText("analysis-older");
    expect(newer.compareDocumentPosition(olderId) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const summary = newer;
    expect(summary.tagName).toBe("P");
    expect(summary.getAttribute("style")).toBeNull();
    expect(summary.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(summary.innerHTML).not.toContain("<script>");
    expect(panel?.querySelector("script")).toBeNull();
    expect(panel?.querySelector("img")).toBeNull();
    expect(panel?.querySelector("svg")).toBeNull();
    expect(panel?.querySelector("em")).toBeNull();
    expect(panel?.querySelector("b")).toBeNull();
    expect(panel?.querySelector("a[href*='evil.example']")).toBeNull();
    expect(screen.getByText(HOSTILE_KEY).tagName).toBe("TD");
    expect(screen.getByText(HOSTILE_FACT).tagName).toBe("TD");
    expect(screen.getByText(HOSTILE_KIND).tagName).toBe("TD");
    expect(screen.getByText(`${HOSTILE_NAME} 2.0 <em>x</em>`).tagName).toBe("TD");
    expect(screen.getByText("plain note")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("false")).toBeTruthy();
    expect(screen.getByText("null")).toBeTruthy();

    const nested = screen.getByText(/<b>nope<\/b>/);
    expect(nested.tagName).toBe("PRE");
    expect(nested.querySelector("b")).toBeNull();
    const list = screen.getByText(/<a href='https:\/\/evil\.example'>click<\/a>/);
    expect(list.tagName).toBe("PRE");
    expect(list.querySelector("a")).toBeNull();

    const olderCard = olderId.closest("article");
    expect(olderCard?.querySelector(".analysis-summary")?.textContent).toBe("");
    expect(screen.getByText("symbolication")).toBeTruthy();
    expect(screen.getByText("older-tool 0.1.0")).toBeTruthy();
    expect(screen.getAllByText(sha).length).toBeGreaterThan(0);

    const duplicate = screen.getByRole("link", { name: "dump-4444" });
    expect(duplicate.getAttribute("href")).toBe("/dumps/dump-4444");
    expect(screen.queryByRole("button", { name: "View rich report" })).toBeNull();
    expect(screen.getByText("Dump Received")).toBeTruthy();
    expect(fake.mutationCalls).toHaveLength(0);
    expect(fake.queryCalls.some((call) => call.path.startsWith("/api/v2/"))).toBe(false);
  });

  it("notes when the list is at the 64-report maximum", async () => {
    const fake = new OperatorFakeHttpClient();
    const analyses = Array.from({ length: MAX_ANALYSES_PER_DUMP }, (_, index) => {
      const minute = String(index % 60).padStart(2, "0");
      const hour = String(Math.floor(index / 60)).padStart(2, "0");
      return analysisReportFixture({
        analysisId: `analysis-${String(index).padStart(4, "0")}`,
        summary: index === 0 ? "oldest-report" : index === MAX_ANALYSES_PER_DUMP - 1 ? "newest-report" : `report-${index}`,
        createdAt: `2026-09-04T${hour}:${minute}:00.000Z`,
      });
    });
    fake.setQueryResponder(ANALYSES_PATH, () => ({ analyses }));
    renderReadyDump(fake);

    expect(await screen.findByText("Showing the maximum of 64 stored reports.")).toBeTruthy();
    expect(screen.getByText("64 reports")).toBeTruthy();
    const newest = screen.getByText("newest-report");
    const oldest = screen.getByText("oldest-report");
    expect(newest.compareDocumentPosition(oldest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps dump detail visible when the analyses request fails, and retries inside the panel", async () => {
    const fake = new OperatorFakeHttpClient();
    let calls = 0;
    fake.setQueryResponder(ANALYSES_PATH, () => {
      calls += 1;
      if (calls === 1) throw analysesError(true);
      return {
        analyses: [analysisReportFixture({ summary: "Recovered report" })],
      } satisfies AnalysisListResponse;
    });
    const user = userEvent.setup();
    renderReadyDump(fake);

    expect(await screen.findByText("Analysis reports could not be loaded.")).toBeTruthy();
    expect(screen.getByText("Available")).toBeTruthy();
    expect(screen.getByText("minidump.dmp")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Lifecycle activity" })).toBeTruthy();
    expect(screen.getByText("Dump Received")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Recovered report")).toBeTruthy();
    expect(screen.queryByText("Analysis reports could not be loaded.")).toBeNull();
    expect(fake.queryCalls.filter((call) => call.path === ANALYSES_PATH)).toHaveLength(2);
    expect(fake.queryCalls.filter((call) => call.path === DETAIL_PATH)).toHaveLength(1);
  });

  it("explains that reports were removed when a purged dump has an empty list", async () => {
    const fake = new OperatorFakeHttpClient();
    fake.setQueryResponder(ANALYSES_PATH, () => ({ analyses: [] }));
    renderReadyDump(fake, dumpDetailFixture({ phase: "deleted", downloadable: false }));

    expect(await screen.findByText("Reports were removed when this dump was purged.")).toBeTruthy();
    expect(screen.queryByText("No analysis reports yet")).toBeNull();
    expect(screen.getByText("Deleted")).toBeTruthy();
    expect(screen.getByText("Dump Received")).toBeTruthy();
  });

  it("keeps the compact row when the rich report route is missing", async () => {
    const fake = new OperatorFakeHttpClient();
    const analysisId = "analysis-v2-missing";
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId,
          summary: "Compact row stays",
          facts: {
            schemaVersion: 2,
            reportId: `r2_${"ab".repeat(32)}`,
            reportDigest: "ef".repeat(32),
            note: "hint only",
          },
        }),
      ],
    }));
    fake.setQueryResponder(richPath(analysisId), () => {
      throw new HttpRequestError("The requested resource was not found.", {
        code: "not_found",
        status: 404,
        retryable: false,
        path: richPath(analysisId),
      });
    });
    const user = userEvent.setup();
    renderReadyDump(fake);

    expect(await screen.findByText("Compact row stays")).toBeTruthy();
    expect(screen.getByText("hint only")).toBeTruthy();
    expect(fake.queryCalls.some((call) => call.path.startsWith("/api/v2/"))).toBe(false);

    await user.click(screen.getByRole("button", { name: "View rich report" }));
    expect(await screen.findByText("No rich report is stored for this analysis.")).toBeTruthy();
    expect(screen.getByText("Compact row stays")).toBeTruthy();
    expect(screen.getByText(analysisId)).toBeTruthy();
    expect(screen.queryByText("Request failed")).toBeNull();
    expect(document.querySelector("pre.analysis-pre")).toBeNull();
    expect(fake.queryCalls.filter((call) => call.path === richPath(analysisId))).toHaveLength(1);
  });

  it("pretty-prints an unstructured rich body and leaves the compact row in place", async () => {
    const fake = new OperatorFakeHttpClient();
    const analysisId = "analysis-v2-ready";
    const reportJson = JSON.stringify({
      summary: "<script>rich</script>",
      markdown: "**not bold**",
      link: "https://evil.example/rich",
    });
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId,
          summary: "Compact summary stays",
          facts: {
            schemaVersion: 2,
            reportId: `r2_${"cd".repeat(32)}`,
            reportDigest: "11".repeat(32),
          },
        }),
      ],
    }));
    fake.setQueryResponder(richPath(analysisId), () => {
      const rich: RichAnalysisReport = {
        ...analysisReportFixture({
          analysisId,
          summary: "Compact summary stays",
          facts: {
            schemaVersion: 2,
            reportId: `r2_${"cd".repeat(32)}`,
            reportDigest: "11".repeat(32),
          },
        }),
        reportJson,
        reportDigest: "11".repeat(32),
      };
      return rich;
    });
    const user = userEvent.setup();
    renderReadyDump(fake);

    await user.click(await screen.findByRole("button", { name: "View rich report" }));
    const pre = await screen.findByText(/<script>rich<\/script>/);
    expect(pre.tagName).toBe("PRE");
    expect(pre.textContent).toContain('"summary": "<script>rich</script>"');
    expect(pre.textContent).toContain("\n");
    expect(pre.querySelector("script")).toBeNull();
    expect(pre.querySelector("a")).toBeNull();
    expect(pre.querySelector("strong")).toBeNull();
    expect(pre.innerHTML).toContain("&lt;script&gt;rich&lt;/script&gt;");
    expect(screen.getByText("Compact summary stays")).toBeTruthy();
    expect(screen.getByText(analysisId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View rich report" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Rich report" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show raw JSON" })).toBeNull();
    expect(fake.mutationCalls).toHaveLength(0);
  });

  it("lays out the remaining rich-report sections and keeps raw JSON behind a toggle", async () => {
    const fake = new OperatorFakeHttpClient();
    const analysisId = "analysis-v2-structured";
    const reportId = `r2_${"cd".repeat(32)}`;
    const reportDigest = "11".repeat(32);
    const summary = "Compact summary stays on the card";
    const conclusion = "Underlying cause is unknown. <script>alert(1)</script> https://evil.example/cause";
    const mechanism =
      "The saved exception instruction reads through rcx at 0x0000000000000000, matching the access-violation target.";
    const report = {
      schemaVersion: 2,
      reportId,
      identity: {
        dumpId: DUMP_ID,
        inputSha256: "ab".repeat(32),
        kind: "triage",
        analyzerName: "dump-analyzer",
        analyzerVersion: "0.2.0",
      },
      outcome: "completed",
      summary,
      provenance: {
        provider: "cdb-ssh",
        debuggerVersion: "Microsoft (R) Windows Debugger Version 10.0.29617.1000 AMD64",
        architecture: "amd64",
        pointerWidth: 64,
        processId: "0x2bc4",
        model: null,
        analysisRevision: "deterministic-cdb-v2.1",
      },
      exception: {
        status: "present",
        code: "0xc0000005",
        flags: "0x0",
        address: "0x00007ff6e2d02a41",
        recordPointer: "0x0",
        parameterCount: 2,
        parameters: ["0x0", "0x0"],
        access: { operation: "read", address: "0x0000000000000000", underlyingStatus: null },
        evidenceRefs: ["exception"],
      },
      context: {
        source: "exception",
        threadId: "0x5f18",
        registers: {
          rax: "0x0000000000000000",
          rbp: "0x000000d1f27fe730",
          rbx: "0x000000d1f27fe9b0",
          rcx: "0x0000000000000000",
          rip: "0x00007ff6e2d02a41",
          rsp: "0x000000d1f27fe6b8",
        },
        faultInstruction: {
          address: "0x00007ff6e2d02a41",
          bytes: "488b01",
          disassembly: "mov     rax,qword ptr [rcx]",
          effectiveAddress: "0x0000000000000000",
          evidenceRefs: ["instruction"],
        },
        evidenceRefs: ["context"],
      },
      stack: {
        threadId: "0x5f18",
        status: "present",
        limitations: ["Frame 2 was not symbolicated"],
        frames: [
          {
            index: 0,
            instructionPointer: "0x00007ff6e2d02a41",
            stackPointer: "0x000000d1f27fe6b8",
            framePointer: null,
            returnAddress: "0x00007ff6e2d02b99",
            module: "electron",
            moduleRva: null,
            function: "<b>CrashHandler</b>",
            displacement: "0x41",
            sourceFile: "C:\\src\\crash.cc",
            sourceLine: 42,
            resolution: "unverified",
            unwind: "reported",
            evidenceRefs: ["stack"],
          },
          {
            index: 1,
            instructionPointer: null,
            stackPointer: "0x000000d1f27fe730",
            framePointer: null,
            returnAddress: "0x00007ffbc1e12345",
            module: "KERNEL32",
            moduleRva: null,
            function: "BaseThreadInitThunk",
            displacement: "0x17",
            sourceFile: null,
            sourceLine: null,
            resolution: "exportsOnly",
            unwind: "reported",
            evidenceRefs: ["stack"],
          },
        ],
      },
      symbols: {
        limitations: ["Debugger PDB labels alone are unverified"],
        modules: [
          {
            module: "electron",
            imageBase: "0x7ff6e2b10000",
            imageSize: "0x0a0f0000",
            timestamp: "0x68c24ddb",
            expectedPdb: null,
            loadedPdb: null,
            pdbPath: "C:\\symcache\\electron.pdb",
            quality: "unverified",
            evidenceRefs: ["modules"],
          },
          {
            module: "KERNEL32",
            imageBase: "0x7ffbc1e00000",
            imageSize: "0x140000",
            timestamp: null,
            expectedPdb: null,
            loadedPdb: null,
            pdbPath: null,
            quality: "exportsOnly",
            evidenceRefs: ["modules"],
          },
          {
            module: "ntdll",
            imageBase: "0x7ffbc200000",
            imageSize: "0x1f0000",
            timestamp: null,
            expectedPdb: { guid: "01234567-89ab-cdef-0123-456789abcdef", age: 1 },
            loadedPdb: { guid: "01234567-89ab-cdef-0123-456789abcdef", age: 2 },
            pdbPath: "C:\\sym\\ntdll.pdb",
            quality: "mismatched",
            evidenceRefs: ["modules"],
          },
        ],
      },
      rootCause: {
        status: "unknown",
        mechanism: {
          status: "confirmed",
          description: mechanism,
          evidenceRefs: ["context", "exception", "instruction"],
        },
        conclusion,
        evidenceRefs: [],
        hypotheses: [
          {
            explanation: "A caller passed a null object <img src=x onerror=alert(1)>",
            evidenceRefs: ["stack"],
            missingEvidence: ["caller source"],
            nextChecks: ["Reproduce under a debugger"],
          },
        ],
        missingEvidence: ["Source tracing the faulting state back to its origin"],
        nextChecks: ["Validate matching application PDB identities"],
        ruleId: null,
      },
      evidence: [
        {
          id: "exception",
          command: ".exr -1",
          status: "present",
          text: "ExceptionCode: c0000005\n<script>rich</script>",
          truncated: false,
          error: null,
        },
        {
          id: "instruction",
          command: "u @$ip L0n16",
          status: "partial",
          text: "mov rax, qword ptr [rcx]",
          truncated: true,
          error: null,
        },
      ],
      completeness: { omissions: [], truncated: false },
    };
    const reportJson = JSON.stringify(report);
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId,
          summary,
          name: "dump-analyzer",
          version: "0.2.0",
          kind: "triage",
          facts: {
            schemaVersion: 2,
            reportId,
            reportDigest,
            exceptionCode: "0xc0000005",
            frameCount: 2,
            causeStatus: "unknown",
          },
        }),
      ],
    }));
    fake.setQueryResponder(richPath(analysisId), () => {
      const rich: RichAnalysisReport = {
        ...analysisReportFixture({
          analysisId,
          summary,
          name: "dump-analyzer",
          version: "0.2.0",
          kind: "triage",
          facts: {
            schemaVersion: 2,
            reportId,
            reportDigest,
            exceptionCode: "0xc0000005",
            frameCount: 2,
            causeStatus: "unknown",
          },
        }),
        reportJson,
        reportDigest,
      };
      return rich;
    });
    const user = userEvent.setup();
    renderReadyDump(fake);

    await user.click(await screen.findByRole("button", { name: "View rich report" }));
    const richRoot = (await screen.findByRole("heading", { name: "Rich report" })).closest(".analysis-rich");
    expect(richRoot).not.toBeNull();
    const rich = within(richRoot as HTMLElement);

    expect(rich.getByText(/Schema 2/)).toBeTruthy();
    expect(rich.getByText(reportId)).toBeTruthy();
    expect(rich.getByRole("heading", { name: "Root cause" })).toBeTruthy();
    expect(rich.getByText(conclusion)).toBeTruthy();
    expect(rich.getByText("Immediate mechanism")).toBeTruthy();
    expect(rich.getByText("Confirmed")).toBeTruthy();
    expect(rich.getByText(mechanism)).toBeTruthy();
    expect(rich.getByText("Hypothesis 1")).toBeTruthy();
    expect(rich.getByText(/A caller passed a null object/)).toBeTruthy();
    expect(rich.getByText("caller source")).toBeTruthy();
    expect(rich.getByText("Reproduce under a debugger")).toBeTruthy();
    expect(rich.getByText("Source tracing the faulting state back to its origin")).toBeTruthy();
    expect(rich.getByText("Validate matching application PDB identities")).toBeTruthy();

    expect(rich.getByRole("heading", { name: "Exception" })).toBeTruthy();
    expect(rich.getByText(/Read at/)).toBeTruthy();
    expect(rich.getAllByText("0x0").length).toBeGreaterThan(0);
    expect(rich.queryByText("0xc0000005")).toBeNull();

    expect(rich.getByRole("heading", { name: "Fault context" })).toBeTruthy();
    expect(rich.getByText("Exception context")).toBeTruthy();
    const disassembly = rich.getByText("mov     rax,qword ptr [rcx]", { collapseWhitespace: false });
    expect(disassembly.tagName).toBe("PRE");
    expect(rich.getByText("488b01")).toBeTruthy();
    const registerNames = [...richRoot!.querySelectorAll(".analysis-register-name")].map((node) => node.textContent);
    expect(registerNames).toEqual(["rax", "rbx", "rcx", "rbp", "rsp", "rip"]);

    expect(rich.getByRole("heading", { name: "Stack" })).toBeTruthy();
    expect(rich.getByText(/electron!<b>CrashHandler<\/b>\+0x41/)).toBeTruthy();
    expect(rich.getByText("C:\\src\\crash.cc:42")).toBeTruthy();
    expect(rich.getByText(/KERNEL32!BaseThreadInitThunk\+0x17/)).toBeTruthy();
    expect(rich.getAllByText("Exports only").length).toBeGreaterThan(0);
    expect(rich.getByText("Frame 2 was not symbolicated")).toBeTruthy();
    expect(rich.queryByText(/^2 frames/)).toBeNull();

    expect(rich.getByRole("heading", { name: "Modules" })).toBeTruthy();
    expect(rich.getByText("C:\\symcache\\electron.pdb")).toBeTruthy();
    expect(rich.getAllByText(/1\.2 MiB/).length).toBeGreaterThan(0);
    expect(rich.getAllByText(/2025-09-11 04:19:39 UTC/).length).toBeGreaterThan(0);
    expect(rich.getAllByText("01234567-89ab-cdef-0123-456789abcdef")).toHaveLength(2);
    expect(rich.getAllByText(/age 1/).length).toBeGreaterThan(0);
    expect(rich.getAllByText(/age 2/).length).toBeGreaterThan(0);
    expect(rich.getByText("Mismatched")).toBeTruthy();
    expect(rich.getByText("Debugger PDB labels alone are unverified")).toBeTruthy();

    expect(rich.getByRole("heading", { name: "Evidence" })).toBeTruthy();
    expect(rich.getByText(".exr -1")).toBeTruthy();
    expect(rich.getByText("Excerpt truncated")).toBeTruthy();
    const evidencePre = rich.getByText(/<script>rich<\/script>/);
    expect(evidencePre.tagName).toBe("PRE");
    expect(evidencePre.querySelector("script")).toBeNull();

    expect(rich.getByRole("heading", { name: "Provenance" })).toBeTruthy();
    expect(rich.getByText("cdb-ssh")).toBeTruthy();
    expect(rich.getByText("64-bit")).toBeTruthy();
    expect(rich.getByText("deterministic-cdb-v2.1")).toBeTruthy();
    expect(rich.getByText(/Windows Debugger Version 10\.0\.29617\.1000/)).toBeTruthy();

    expect(rich.getByRole("heading", { name: "Completeness" })).toBeTruthy();
    expect(rich.getByText("Not truncated")).toBeTruthy();
    expect(rich.getByText("No omissions recorded.")).toBeTruthy();

    expect(rich.queryByText(summary)).toBeNull();
    expect(rich.queryByText("dump-analyzer 0.2.0")).toBeNull();
    expect(rich.queryByText("triage")).toBeNull();
    expect(rich.queryByText(reportDigest)).toBeNull();
    expect(rich.queryByText("unknown")).toBeNull();
    expect(screen.getAllByText(summary)).toHaveLength(1);
    expect(screen.getAllByText("0xc0000005")).toHaveLength(1);
    expect(screen.getAllByText(reportDigest)).toHaveLength(1);
    expect(screen.getAllByText(reportId)).toHaveLength(2);

    expect(richRoot?.querySelector("script")).toBeNull();
    expect(richRoot?.querySelector("img")).toBeNull();
    expect(richRoot?.querySelector("b")).toBeNull();
    expect(richRoot?.querySelector("a")).toBeNull();
    expect(richRoot?.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(richRoot?.innerHTML).toContain("&lt;b&gt;CrashHandler&lt;/b&gt;");
    expect(richRoot?.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");

    expect(rich.queryByLabelText("Raw report JSON")).toBeNull();
    await user.click(rich.getByRole("button", { name: "Show raw JSON" }));
    const raw = rich.getByLabelText("Raw report JSON");
    expect(raw.tagName).toBe("PRE");
    expect(raw.textContent).toContain('"reportId"');
    expect(raw.textContent).toContain('"summary"');
    expect(raw.textContent).toContain(summary);
    expect(raw.textContent).toContain("0xc0000005");
    expect(raw.textContent).toContain("dump-analyzer");
    expect(raw.textContent).toContain('"schemaVersion": 2');
    expect(screen.getByRole("heading", { name: "Rich report" })).toBeTruthy();
    expect(screen.getByText(summary)).toBeTruthy();

    await user.click(rich.getByRole("button", { name: "Hide raw JSON" }));
    expect(rich.queryByLabelText("Raw report JSON")).toBeNull();
    expect(screen.queryByRole("button", { name: "View rich report" })).toBeNull();
    expect(fake.mutationCalls).toHaveLength(0);
  });

  it("describes empty captures and a truncated report without dropping the raw document", async () => {
    const fake = new OperatorFakeHttpClient();
    const analysisId = "analysis-v2-empty";
    const reportId = `r2_${"ab".repeat(32)}`;
    const reportJson = JSON.stringify({
      schemaVersion: 2,
      reportId,
      stack: { threadId: null, status: "unavailable", frames: [], limitations: ["Synthetic fixture carries no stack"] },
      symbols: { modules: [], limitations: [] },
      evidence: [
        { id: "stack", command: "kn", status: "failed", text: "", truncated: false, error: "timed out <script>" },
      ],
      completeness: { omissions: ["stack excerpt", "<b>omit</b>"], truncated: true },
    });
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId,
          summary: "Empty sections stay structured",
          facts: { schemaVersion: 2, reportId, reportDigest: "33".repeat(32) },
        }),
      ],
    }));
    fake.setQueryResponder(richPath(analysisId), () => ({
      ...analysisReportFixture({
        analysisId,
        summary: "Empty sections stay structured",
        facts: { schemaVersion: 2, reportId, reportDigest: "33".repeat(32) },
      }),
      reportJson,
      reportDigest: "33".repeat(32),
    }));
    const user = userEvent.setup();
    renderReadyDump(fake);

    await user.click(await screen.findByRole("button", { name: "View rich report" }));
    expect(await screen.findByText("No stack frames recorded.")).toBeTruthy();
    expect(screen.getByText("No modules recorded.")).toBeTruthy();
    expect(screen.getByText("Synthetic fixture carries no stack")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("timed out <script>")).toBeTruthy();
    expect(screen.getByText("Truncated")).toBeTruthy();
    expect(screen.getByText("<b>omit</b>").querySelector("b")).toBeNull();
    expect(document.querySelector(".analysis-rich")?.querySelector("script")).toBeNull();
    expect(document.querySelector(".analysis-rich")?.querySelector("b")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show raw JSON" }));
    expect(screen.getByLabelText("Raw report JSON").textContent).toContain('"omissions"');
  });

  it("keeps the compact row when the rich report cannot be read", async () => {
    const fake = new OperatorFakeHttpClient();
    const analysisId = "analysis-v2-bad";
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          analysisId,
          summary: "Still listed",
          facts: {
            schemaVersion: 2,
            reportId: `r2_${"ef".repeat(32)}`,
            reportDigest: "22".repeat(32),
          },
        }),
      ],
    }));
    fake.setQueryResponder(richPath(analysisId), () => {
      throw new HttpRequestError("The server returned an unreadable response.", {
        code: "internal_error",
        status: 200,
        retryable: false,
        path: richPath(analysisId),
      });
    });
    const user = userEvent.setup();
    renderReadyDump(fake);

    await user.click(await screen.findByRole("button", { name: "View rich report" }));
    expect(await screen.findByText("The rich report could not be read.")).toBeTruthy();
    expect(screen.getByText("Still listed")).toBeTruthy();
    expect(screen.getByText(analysisId)).toBeTruthy();
    expect(screen.queryByText("Request failed")).toBeNull();
    expect(screen.getByRole("heading", { name: "Analysis reports" })).toBeTruthy();
    expect(document.querySelector("pre.analysis-pre")).toBeNull();
  });

  it("does not treat a partial schema version 2 object as a rich-report hint", async () => {
    const fake = new OperatorFakeHttpClient();
    fake.setQueryResponder(ANALYSES_PATH, () => ({
      analyses: [
        analysisReportFixture({
          facts: { schemaVersion: 2, reportId: `r2_${"aa".repeat(32)}` },
        }),
      ],
    }));
    renderReadyDump(fake);

    expect(await screen.findByText("Triage finished")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View rich report" })).toBeNull();
    expect(fake.queryCalls.some((call) => call.path.startsWith("/api/v2/"))).toBe(false);
  });

  it("aborts the in-flight analyses load on unmount", async () => {
    const fake = new OperatorFakeHttpClient();
    const held = deferredResponder<AnalysisListResponse>();
    fake.setQueryResponder(DETAIL_PATH, () => dumpDetailFixture());
    fake.setQueryResponder(ANALYSES_PATH, held.responder);
    const { unmount } = renderDump(fake);

    expect(await screen.findByText("Loading analysis reports…")).toBeTruthy();
    const signal = fake.signalFor(ANALYSES_PATH);
    unmount();

    await waitFor(() => {
      expect(signal?.aborted).toBe(true);
    });
    await act(async () => {
      held.resolve({ analyses: [] });
      await Promise.resolve();
    });
  });

  it("shows the panel to viewer, analyst, and admin without posting a report", async () => {
    for (const role of ["viewer", "analyst", "admin"] as const) {
      const fake = new OperatorFakeHttpClient();
      fake.preAuthenticate(role);
      fake.setQueryResponder(DETAIL_PATH, () => dumpDetailFixture({ downloadable: true }));
      fake.setQueryResponder(ANALYSES_PATH, () => ({
        analyses: [analysisReportFixture({ summary: `Visible to ${role}` })],
      }));
      renderWeb(fake, { initialEntries: [`/dumps/${DUMP_ID}`] });

      expect(await screen.findByRole("heading", { name: "Analysis reports" })).toBeTruthy();
      expect(await screen.findByText(`Visible to ${role}`)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /record analysis|submit report|add report/i })).toBeNull();
      expect(fake.mutationCalls.filter((call) => call.path.includes("/analyses"))).toHaveLength(0);
      expect(fake.queryCalls.filter((call) => call.path === ANALYSES_PATH)).toHaveLength(1);
      cleanup();
    }
  });
});
