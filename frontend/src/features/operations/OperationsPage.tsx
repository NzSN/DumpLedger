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
import { useHttpClient } from "../../shared/http-client-context";
import { usePermission } from "../../app/SessionProvider";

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
      <RetentionPanel retention={data.retention} />
      <TransferSection />
    </>
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function RetentionPanel({ retention }: { readonly retention: unknown }): ReactNode {
  const client = useHttpClient();
  const canRestoreDump = usePermission("retention.manage");
  const canRestoreSymbol = usePermission("symbols.restore");
  if (retention === undefined) return null;
  const data = asRecord(retention);
  const settings = asRecord(data?.settings);
  const archivedDumps = Array.isArray(data?.archivedDumps) ? data.archivedDumps as Array<Record<string, unknown>> : [];
  const archivedSymbols = Array.isArray(data?.archivedSymbols) ? data.archivedSymbols as Array<Record<string, unknown>> : [];
  return (
    <Panel title="LRU retention" subtitle="Automatic archive is off until a mode is set to preview or enforce. Archived objects keep vault bytes and can be restored in place.">
      <div className="row col-4">
        <RuntimeMetric label="Dump mode" value={String(settings?.dumpMode ?? "off")} subtext={`${String(settings?.dumpWindowDays ?? 30)} day window`} />
        <RuntimeMetric label="PDB mode" value={String(settings?.pdbMode ?? "off")} subtext={`${String(settings?.pdbWindowDays ?? 90)} day window`} />
        <RuntimeMetric label="Dump candidates" value={String(data?.dumpCandidates ?? 0)} subtext="Cold released dumps" />
        <RuntimeMetric label="PDB candidates" value={String(data?.pdbCandidates ?? 0)} subtext="Cold unpinned PDBs" />
      </div>
      <p className="side-copy">
        Last pass {data?.lastPassAt === null || data?.lastPassAt === undefined ? "has not run yet" : String(data.lastPassAt)}.
        Blocked: {String(data?.blockedWorkNeeded ?? 0)} work needed, {String(data?.blockedWarmRefs ?? 0)} pinned by warm references,
        {data?.incompleteLinkage === true ? " linkage is incomplete." : " linkage is ready."}
      </p>
      {archivedDumps.length === 0 && archivedSymbols.length === 0 ? (
        <EmptyState title="No archived objects" icon="◇">Nothing has left live serving through archive yet.</EmptyState>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead>
              <tr>
                <th>Object</th>
                <th>State</th>
                <th>Notes</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {archivedDumps.map((dump) => {
                const dumpId = String(dump.dumpId);
                const due = dump.purgeAt !== null && dump.purgeAt !== undefined;
                return (
                  <tr key={dumpId}>
                    <td className="cell-strong">{dumpId}</td>
                    <td>{String(dump.phase)}</td>
                    <td>{due ? `deadline ${String(dump.purgeAt)} will still apply after restore` : "no explicit deadline"}</td>
                    <td>
                      {canRestoreDump && dump.phase === "archived" ? (
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => void client.mutate({ path: `/api/v1/dumps/${encodeURIComponent(dumpId)}/restore`, method: "POST" })}>Restore</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {archivedSymbols.map((symbol) => {
                const artifactId = String(symbol.artifactId);
                const occupant = symbol.identityOccupant;
                return (
                  <tr key={artifactId}>
                    <td className="cell-strong">{artifactId}</td>
                    <td>{String(symbol.servingState)}</td>
                    <td>{occupant === null || occupant === undefined ? "identity is free" : `blocked by live identity occupant ${String(occupant)}`}</td>
                    <td>
                      {canRestoreSymbol && symbol.servingState === "archived" && (occupant === null || occupant === undefined) ? (
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => void client.mutate({ path: `/api/v1/symbols/${encodeURIComponent(artifactId)}/restore`, method: "POST" })}>Restore</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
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
