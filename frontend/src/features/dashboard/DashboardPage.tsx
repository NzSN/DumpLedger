/**
 * DashboardPage — bounded operator summary (design section 7.3) migrated from
 * the legacy "Cases" home oracle and laid out with the Gentelella dashboard
 * vocabulary.
 *
 * `GET /api/v1/dashboard` returns counts plus a bounded customer summary and
 * recent-case list. The page renders only real contract fields: four stat
 * tiles from `counts`, a "Recent cases" table, and one bounded secondary card
 * (the customer roster) from the same payload. Customer and per-customer case
 * creation POST through the shared client, and a successful mutation refetches
 * the authoritative dashboard. No optimistic counts are shown.
 */

import { useCallback, type ReactNode } from "react";
import { Link } from "react-router";
import {
  decodeDashboardResponse,
  type CaseSummary,
  type CustomerSummary,
  type DashboardResponse,
} from "@dump-ledger/http-contracts";
import { useHttpClient } from "../../shared/http-client-context";
import { useResource } from "../shared-use-resource";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { EmptyState } from "../../shared/components/empty-state";
import { StatusPill } from "../../shared/components/status-pill";
import { classNames } from "../../shared/classnames";
import { caseStatusPresentation } from "../../shared/status";
import { formatUtcDate, formatCustomerLabel } from "../../shared/format";

/** Inline stat icons (same-origin SVG only; the CSP forbids external assets). */
function BriefcaseIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M3 12h18" />
    </svg>
  );
}

function DatabaseIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
      <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </svg>
  );
}

function ClockIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function UsersIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

interface StatTileProps {
  readonly label: string;
  readonly value: number;
  readonly subtext: string;
  readonly tone: "teal" | "blue" | "green" | "yellow";
  readonly icon: ReactNode;
}

/** One Gentelella stat tile: `.card` > `.stat` > `.stat-icon` / `.stat-content`. */
function StatTile({ label, value, subtext, tone, icon }: StatTileProps): ReactNode {
  return (
    <div className="card">
      <div className="stat">
        <div className={classNames("stat-icon", tone)} aria-hidden="true">
          {icon}
        </div>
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

function MetricsRow({ data }: { readonly data: DashboardResponse }): ReactNode {
  const counts = data.counts;
  return (
    <section className="row col-4" aria-label="Overview">
      <StatTile
        label="Active cases"
        value={counts.activeCases}
        subtext="Investigations in flight"
        tone="teal"
        icon={<BriefcaseIcon />}
      />
      <StatTile
        label="Available dumps"
        value={counts.availableDumps}
        subtext="Validated for analysis"
        tone="green"
        icon={<DatabaseIcon />}
      />
      <StatTile
        label="Processing"
        value={counts.processingDumps}
        subtext="In durable lifecycle"
        tone="yellow"
        icon={<ClockIcon />}
      />
      <StatTile
        label="Customers"
        value={counts.customers}
        subtext="Tracked identities"
        tone="blue"
        icon={<UsersIcon />}
      />
    </section>
  );
}

function RecentCasesCard({ data }: { readonly data: DashboardResponse }): ReactNode {
  const nameByCustomer = new Map(
    data.customers.map((customer) => [customer.customerId, formatCustomerLabel(customer)]),
  );
  const empty = data.recentCases.length === 0;
  return (
    <Panel
      title="Recent cases"
      subtitle="Open an investigation to issue links and review dumps."
      actions={
        <Link className="btn btn-outline btn-sm" to="/cases">
          Search cases
        </Link>
      }
      {...(empty ? {} : { bodyClassName: "p-0" })}
    >
      {empty ? (
        <EmptyState title="No cases yet" icon="◇">
          Create a customer, then open the first investigation.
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

function CustomerRosterCard({ data }: { readonly data: DashboardResponse }): ReactNode {
  const empty = data.customers.length === 0;
  return (
    <Panel
      title="Customers"
      subtitle="Bounded roster of the identities tracked in this ledger."
      actions={
        <Link className="btn btn-outline btn-sm" to="/customers">
          Directory
        </Link>
      }
      {...(empty ? {} : { bodyClassName: "p-0" })}
    >
      {empty ? (
        <EmptyState title="No customers tracked" icon="◇">
          Add the organization supplying crash evidence from the customer directory.
        </EmptyState>
      ) : (
        <div className="list-group">
          {data.customers.map((customer: CustomerSummary) => (
            <Link
              className="list-group-item"
              key={customer.customerId}
              to={`/customers/${encodeURIComponent(customer.customerId)}`}
            >
              <span className="cell-strong">{formatCustomerLabel(customer)}</span>
              <span className="cell-mono subtle-id">{customer.customerId}</span>
            </Link>
          ))}
        </div>
      )}
    </Panel>
  );
}

export function DashboardPage(): ReactNode {
  const client = useHttpClient();
  const { state, reload } = useResource<DashboardResponse>(
    useCallback(
      (signal) => client.query({ path: "/api/v1/dashboard", decoder: decodeDashboardResponse, signal }),
      [client],
    ),
  );

  return (
    <FeaturePage
      title="Dashboard"
      eyebrow="Evidence intake"
      subtitle="Overview of customers, recent cases, and bounded ledger state."
    >
      {state.status === "loading" && <LoadingState label="Loading overview…" />}
      {state.status === "error" && <ResourceError error={state.error} onRetry={reload} />}
      {state.status === "ready" && (
        <>
          <MetricsRow data={state.data} />
          <div className="row col-8-4">
            <RecentCasesCard data={state.data} />
            <CustomerRosterCard data={state.data} />
          </div>
        </>
      )}
    </FeaturePage>
  );
}
