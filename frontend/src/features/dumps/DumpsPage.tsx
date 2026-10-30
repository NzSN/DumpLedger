/**
 * DumpsPage — bounded evidence overview (design sections 6 and 7.3).
 *
 * The backend exposes no global `/api/v1/dumps` list endpoint: dumps are
 * bounded by case (case detail) and by identity (dump detail). This index
 * therefore loads the bounded dashboard summary and presents the evidence
 * counters plus the recent cases to drill into, so an operator always has a
 * working entry point without the browser ever receiving the whole ledger.
 *
 * Layout follows the Gentelella dashboard: a `col-3` row of stat tiles and a
 * `col-8-4` row holding the recent-case table plus lifecycle context.
 */

import { useCallback, type ReactNode } from "react";
import { Link } from "react-router";
import {
  decodeDashboardResponse,
  type CaseSummary,
  type DashboardResponse,
} from "@dump-ledger/http-contracts";
import { useHttpClient } from "../../shared/http-client-context";
import { useResource } from "../shared-use-resource";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { EmptyState } from "../../shared/components/empty-state";
import { StatusPill } from "../../shared/components/status-pill";
import { caseStatusPresentation } from "../../shared/status";
import { formatUtcDate } from "../../shared/format";

interface DumpMetricProps {
  readonly label: string;
  readonly value: number;
  readonly subtext: string;
}

function DumpMetric({ label, value, subtext }: DumpMetricProps): ReactNode {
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

function DumpMetrics({ data }: { readonly data: DashboardResponse }): ReactNode {
  const { counts } = data;
  return (
    <section className="row col-3" aria-label="Evidence overview">
      <DumpMetric label="Available dumps" value={counts.availableDumps} subtext="Validated for analysis" />
      <DumpMetric label="Processing" value={counts.processingDumps} subtext="In durable lifecycle" />
      <DumpMetric label="Active cases" value={counts.activeCases} subtext="Investigations in flight" />
    </section>
  );
}

function RecentCasesPanel({ data }: { readonly data: DashboardResponse }): ReactNode {
  const nameByCustomer = new Map(data.customers.map((customer) => [customer.customerId, customer.displayName]));
  const empty = data.recentCases.length === 0;
  return (
    <Panel
      title="Browse by case"
      subtitle="Dumps are attached to the case that collected them."
      actions={
        <Link className="btn btn-outline btn-sm" to="/cases">
          Search cases
        </Link>
      }
      {...(empty ? {} : { bodyClassName: "p-0" })}
    >
      {empty ? (
        <EmptyState title="No recent cases" icon="◇">
          Open a case to review the dumps attached to it.
        </EmptyState>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead>
              <tr>
                <th>Case</th>
                <th>Customer</th>
                <th>Created</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.recentCases.map((item: CaseSummary) => {
                const presentation = caseStatusPresentation(item.status);
                return (
                  <tr key={item.caseId}>
                    <td>
                      <Link className="cell-strong" to={`/cases/${encodeURIComponent(item.caseId)}`}>
                        {item.title}
                      </Link>
                      <div className="cell-mono subtle-id">{item.caseId}</div>
                    </td>
                    <td>{nameByCustomer.get(item.customerId) ?? "Unknown customer"}</td>
                    <td>
                      <time dateTime={item.createdAt}>{formatUtcDate(item.createdAt)}</time>
                    </td>
                    <td>
                      <StatusPill tone={presentation.tone} label={presentation.label} />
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

export function DumpsPage(): ReactNode {
  const client = useHttpClient();
  const { state, reload } = useResource<DashboardResponse>(
    useCallback(
      (signal) => client.query({ path: "/api/v1/dashboard", decoder: decodeDashboardResponse, signal }),
      [client],
    ),
  );

  return (
    <FeaturePage
      title="Dumps"
      subtitle="Evidence overview — every dump is reached through its case."
      actions={
        <Link className="btn btn-outline" to="/operations">
          Operations
        </Link>
      }
    >
      {state.status === "loading" && <LoadingState label="Loading evidence overview…" />}
      {state.status === "error" && <ResourceError error={state.error} onRetry={reload} />}
      {state.status === "ready" && (
        <>
          <DumpMetrics data={state.data} />
          <div className="row col-8-4">
            <RecentCasesPanel data={state.data} />
            <Panel title="Dump lifecycle" subtitle="How received bytes reach review.">
              <p className="side-copy">
                Uploads seal as <strong>available</strong> or <strong>rejected</strong> after
                validation. Retention is assigned per dump from the server clock, and downloads
                stream the immutable original directly to disk.
              </p>
            </Panel>
          </div>
        </>
      )}
    </FeaturePage>
  );
}
