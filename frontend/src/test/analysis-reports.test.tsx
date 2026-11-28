/**
 * Analysis reports on the dump detail page.
 *
 * The compact v1 list loads only after dump detail is ready, and only for a
 * session that may read analyses. Analyzer strings render as text. A v2 hint
 * lazy-loads the rich report; a missing or unreadable body stays on the row.
 */

import { act } from "react";
import { describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

  it("pretty-prints a rich report as text and leaves the compact row in place", async () => {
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
    expect(fake.mutationCalls).toHaveLength(0);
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
