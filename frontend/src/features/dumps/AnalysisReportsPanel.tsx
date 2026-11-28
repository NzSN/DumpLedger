/**
 * Analysis reports on dump detail (first operator slice).
 *
 * After dump detail is ready, and only when the session has `analysis.read`,
 * the page mounts this panel. It loads `GET /api/v1/dumps/:dumpId/analyses`
 * on its own `useResource` so a list failure stays inside the panel.
 *
 * The list is newest-first by reversing the API array, which is ordered by
 * `(createdAt, analysisId)`. A compact row whose facts hint at schema
 * version 2 (`schemaVersion`, `reportId`, and `reportDigest`) can lazy-load
 * `GET /api/v2/dumps/:dumpId/analyses/:analysisId`. The rich body is
 * pretty-printed text. A missing or unreadable rich report leaves the
 * compact row in place.
 *
 * Analyzer content is untrusted. Every string is a React text node.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  MAX_ANALYSES_PER_DUMP,
  decodeAnalysisListResponse,
  decodeRichAnalysisReport,
  type AnalysisListResponse,
  type AnalysisReport,
  type DumpPhase,
} from "@dump-ledger/http-contracts";
import { useHttpClient } from "../../shared/http-client-context";
import { HttpRequestError } from "../../shared/http-client";
import { useResource } from "../shared-use-resource";
import { LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { EmptyState } from "../../shared/components/empty-state";
import { StatusPill } from "../../shared/components/status-pill";
import { analysisOutcomePresentation } from "../../shared/status";
import { formatUtcTimestamp } from "../../shared/format";
import { AnalysisFactsTable } from "./AnalysisFactsTable";

function reportCountSubtitle(count: number): string {
  return count === 1 ? "1 report" : `${count} reports`;
}

function hasRichReportHint(facts: Readonly<Record<string, unknown>> | undefined): boolean {
  if (facts === undefined || facts.schemaVersion !== 2) return false;
  const reportId = facts.reportId;
  const reportDigest = facts.reportDigest;
  return (
    typeof reportId === "string" &&
    reportId.length > 0 &&
    typeof reportDigest === "string" &&
    reportDigest.length > 0
  );
}

function prettyReportJson(reportJson: string): string {
  try {
    return JSON.stringify(JSON.parse(reportJson) as unknown, null, 2);
  } catch {
    return reportJson;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function isMissingRichReport(error: unknown): boolean {
  return error instanceof HttpRequestError && (error.status === 404 || error.code === "not_found");
}

type RichView =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly text: string }
  | { readonly status: "missing" }
  | { readonly status: "unreadable" };

function AnalysisReportCard({
  report,
  dumpId,
}: {
  readonly report: AnalysisReport;
  readonly dumpId: string;
}): ReactNode {
  const client = useHttpClient();
  const outcome = analysisOutcomePresentation(report.outcome);
  const hinted = hasRichReportHint(report.facts);
  const [rich, setRich] = useState<RichView>({ status: "idle" });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  const loadRichReport = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRich({ status: "loading" });
    void client
      .query({
        path: `/api/v2/dumps/${encodeURIComponent(dumpId)}/analyses/${encodeURIComponent(report.analysisId)}`,
        decoder: decodeRichAnalysisReport,
        signal: controller.signal,
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        setRich({ status: "ready", text: prettyReportJson(detail.reportJson) });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        setRich(isMissingRichReport(error) ? { status: "missing" } : { status: "unreadable" });
      });
  }, [client, dumpId, report.analysisId]);

  return (
    <article className="analysis-report">
      <header className="analysis-report-header">
        <StatusPill tone={outcome.tone} label={outcome.label} />
        <time dateTime={report.createdAt}>{formatUtcTimestamp(report.createdAt)}</time>
      </header>
      <p className="analysis-summary">{report.summary}</p>
      <div className="table-responsive">
        <table className="table">
          <tbody>
            <tr>
              <td className="cell-strong">Attribution</td>
              <td className="analysis-text">
                {report.analyzer.name} {report.analyzer.version}
              </td>
            </tr>
            <tr>
              <td className="cell-strong">Kind</td>
              <td className="analysis-text">{report.kind}</td>
            </tr>
            <tr>
              <td className="cell-strong">Analysis ID</td>
              <td>
                <code className="mono">{report.analysisId}</code>
              </td>
            </tr>
            <tr>
              <td className="cell-strong">Input SHA-256</td>
              <td>
                <code className="mono">{report.inputSha256}</code>
              </td>
            </tr>
            {typeof report.duplicateOf === "string" && report.duplicateOf.length > 0 && (
              <tr>
                <td className="cell-strong">Duplicate of</td>
                <td>
                  <Link to={`/dumps/${encodeURIComponent(report.duplicateOf)}`}>
                    <code className="mono">{report.duplicateOf}</code>
                  </Link>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {report.facts !== undefined && <AnalysisFactsTable facts={report.facts} />}
      {hinted && rich.status !== "ready" && (
        <div className="analysis-actions">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={loadRichReport}
            disabled={rich.status === "loading"}
          >
            View rich report
          </button>
          {rich.status === "loading" && <p role="status">Loading rich report…</p>}
        </div>
      )}
      {rich.status === "ready" && <pre className="analysis-pre">{rich.text}</pre>}
      {rich.status === "missing" && (
        <p className="analysis-rich-notice">No rich report is stored for this analysis.</p>
      )}
      {rich.status === "unreadable" && (
        <p className="analysis-rich-notice">The rich report could not be read.</p>
      )}
    </article>
  );
}

function AnalysisReportList({
  analyses,
  dumpId,
  phase,
}: {
  readonly analyses: readonly AnalysisReport[];
  readonly dumpId: string;
  readonly phase: DumpPhase;
}): ReactNode {
  if (analyses.length === 0) {
    if (phase === "deleted") {
      return (
        <EmptyState title="No analysis reports">
          Reports were removed when this dump was purged.
        </EmptyState>
      );
    }
    return (
      <EmptyState title="No analysis reports yet">
        An external analyzer can write them back after the dump is available.
      </EmptyState>
    );
  }

  // API order is (createdAt, analysisId) ascending. Reverse it; do not re-sort.
  const newestFirst = [...analyses].reverse();
  return (
    <>
      {analyses.length === MAX_ANALYSES_PER_DUMP && (
        <p className="side-copy analysis-cap-note">
          Showing the maximum of {MAX_ANALYSES_PER_DUMP} stored reports.
        </p>
      )}
      <ul className="analysis-list">
        {newestFirst.map((report) => (
          <li key={report.analysisId}>
            <AnalysisReportCard report={report} dumpId={dumpId} />
          </li>
        ))}
      </ul>
    </>
  );
}

export function AnalysisReportsPanel({
  dumpId,
  phase,
}: {
  readonly dumpId: string;
  readonly phase: DumpPhase;
}): ReactNode {
  const client = useHttpClient();
  const { state, reload } = useResource<AnalysisListResponse>(
    useCallback(
      (signal) =>
        client.query({
          path: `/api/v1/dumps/${encodeURIComponent(dumpId)}/analyses`,
          decoder: decodeAnalysisListResponse,
          signal,
        }),
      [client, dumpId],
    ),
    [dumpId],
  );

  const subtitle = state.status === "ready" ? reportCountSubtitle(state.data.analyses.length) : "Stored analyzer reports for this dump.";

  return (
    <Panel title="Analysis reports" subtitle={subtitle}>
      {state.status === "loading" && <LoadingState label="Loading analysis reports…" />}
      {state.status === "error" && <ResourceError error={state.error} onRetry={reload} />}
      {state.status === "ready" && (
        <AnalysisReportList analyses={state.data.analyses} dumpId={dumpId} phase={phase} />
      )}
    </Panel>
  );
}
