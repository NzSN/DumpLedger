/**
 * OperationsPage — runtime health and bounded job state (design section 7.7),
 * migrated from the legacy HTML operations oracle and laid out with the
 * Gentelella dashboard vocabulary.
 *
 * The page polls the authenticated `GET /api/v1/operations` summary through
 * the shared HTTP client. Polling pauses while the document is hidden, never
 * overlaps an outstanding request, and a manual Refresh is always available.
 * Integrity warnings from the server are surfaced verbatim (they are
 * operator-safe, bounded text). The response never exposes customer, grant,
 * or dump contents.
 */

import type { ReactNode } from "react";
import { type OperationsResponse, type RuntimeJobSummary } from "@dump-ledger/http-contracts";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { StatusPill } from "../../shared/components/status-pill";
import { Notice } from "../../shared/components/notice";
import { EmptyState } from "../../shared/components/empty-state";
import { integrityStatusPresentation } from "../../shared/status";
import { useOperationsPolling } from "./use-operations-polling";
import { TransferSection } from "../transfer/TransferSection";

export const DEFAULT_POLL_INTERVAL_MS = 30_000;

export interface OperationsPageProps {
  /**
   * Poll cadence. Bounded to sane values; pass 0 to disable polling (manual
   * refresh only). Tests inject a short interval.
   */
  readonly pollIntervalMs?: number;
}

interface RuntimeMetricProps {
  readonly label: string;
  readonly value: ReactNode;
  readonly subtext: ReactNode;
}

function RuntimeMetric({ label, value, subtext }: RuntimeMetricProps): ReactNode {
  return (
    <div className="card">
      <div className="stat">
        <div className="stat-content">
          <div className="stat-label">{label}</div>
          <div className="stat-value-row">
            <span className="stat-value">{value}</span>
          </div>
          <div className="stat-subtext">{subtext}</div>
        </div>
      </div>
    </div>
  );
}

function JobRows({ jobs }: { readonly jobs: readonly RuntimeJobSummary[] }): ReactNode {
  if (jobs.length === 0) {
    return (
      <EmptyState title="No periodic jobs" icon="◇">
        Runtime jobs are optional in this deployment.
      </EmptyState>
    );
  }
  return (
    <div className="table-responsive">
      <table className="table">
        <thead>
          <tr>
            <th>Job</th>
            <th>Runs</th>
            <th>Failures</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.name}>
              <td className="cell-strong">{job.name}</td>
              <td>{job.runs}</td>
              <td>{job.failures}</td>
              <td>
                <StatusPill tone={job.running ? "good" : "muted"} label={job.running ? "Running" : "Stopped"} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IntegrityPanel({ data }: { readonly data: OperationsResponse }): ReactNode {
  const presentation = integrityStatusPresentation(data.integrity.status);
  if (data.integrity.status === "ok") {
    return (
      <div className="health-ok">
        <span aria-hidden="true">✓</span>
        <div>
          <strong>All checks passed</strong>
          <p>No SQLite integrity errors are currently reported.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="integrity-degraded">
      <Notice tone="warn" role="alert">
        <strong>
          {data.integrity.errorCount} integrity {data.integrity.errorCount === 1 ? "error" : "errors"} require
          operator review.
        </strong>
      </Notice>
      <ul className="integrity-errors">
        {data.integrity.errors.map((message, index) => (
          <li key={`${index}-${message}`} className="integrity-error">
            {message}
          </li>
        ))}
      </ul>
      <StatusPill tone={presentation.tone} label={presentation.label} />
    </div>
  );
}

function ReadyView({ data }: { readonly data: OperationsResponse }): ReactNode {
  const integrity = integrityStatusPresentation(data.integrity.status);
  return (
    <>
      <section className="row col-4" aria-label="Runtime health">
        <RuntimeMetric
          label="Integrity"
          value={integrity.label}
          subtext={`${data.integrity.errorCount} reported errors`}
        />
        <RuntimeMetric
          label="Uploads"
          value={`${data.uploads.active}/${data.uploads.capacity}`}
          subtext="Active / admitted"
        />
        <RuntimeMetric
          label="Processing queue"
          value={data.postProcessing.pending}
          subtext={`${data.postProcessing.exhausted} exhausted`}
        />
        <RuntimeMetric
          label="Retries"
          value={data.postProcessing.totalRetries}
          subtext="Post-upload attempts"
        />
      </section>
      <div className="row col-8-4">
        <Panel title="Runtime jobs" subtitle="Bounded tasks never overlap themselves." bodyClassName="p-0">
          <JobRows jobs={data.runtimeJobs} />
        </Panel>
        <Panel title="Integrity" subtitle="SQLite consistency status.">
          <IntegrityPanel data={data} />
        </Panel>
      </div>
      <TransferSection />
    </>
  );
}

export function OperationsPage({ pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }: OperationsPageProps): ReactNode {
  const { phase, busy, refresh } = useOperationsPolling(pollIntervalMs);
  return (
    <FeaturePage
      title="Operations"
      subtitle="Runtime health and bounded job state."
      actions={
        <button type="button" className="btn btn-outline btn-sm" onClick={refresh} disabled={busy}>
          {busy ? "Refreshing…" : "Refresh"}
        </button>
      }
    >
      {phase.status === "loading" && <LoadingState label="Loading operations…" />}
      {phase.status === "error" && <ResourceError error={phase.error} onRetry={refresh} />}
      {phase.status === "ready" && <ReadyView data={phase.data} />}
    </FeaturePage>
  );
}
