/**
 * CustomerDetailPage — the individual customer panel: the customer record,
 * their bounded case list, and case intake for this customer.
 * `GET /api/v1/customers/:customerId` (session, bounded; 404 -> not-found panel).
 */

import { useCallback, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  decodeCustomerDetailResponse,
  type CaseSummary,
  type CustomerDetailResponse,
} from "@dump-ledger/http-contracts";
import { useHttpClient } from "../../shared/http-client-context";
import { useResource } from "../shared-use-resource";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { EmptyState } from "../../shared/components/empty-state";
import { StatusPill } from "../../shared/components/status-pill";
import { caseStatusPresentation } from "../../shared/status";
import { formatUtcDate, formatUtcTimestamp, formatCustomerLabel } from "../../shared/format";
import { HttpRequestError } from "../../shared/http-client";
import { usePermission } from "../../app/SessionProvider";
import { CreateCaseForm } from "./customer-forms";

function detailPath(customerId: string): string {
  return `/api/v1/customers/${encodeURIComponent(customerId)}`;
}

export function CustomerDetailPage(): ReactNode {
  const client = useHttpClient();
  const params = useParams();
  const customerId = params.customerId ?? "";
  const canMutateCases = usePermission("case.mutate");

  const { state, reload } = useResource<CustomerDetailResponse>(
    useCallback(
      (signal) => client.query({ path: detailPath(customerId), decoder: decodeCustomerDetailResponse, signal }),
      [client, customerId],
    ),
  );

  const handleCaseCreated = useCallback((_created: CaseSummary) => reload(), [reload]);

  if (customerId === "") {
    return (
      <FeaturePage title="Customer" subtitle="Individual customer panel">
        <EmptyState title="No customer selected" icon="◇">
          Open a customer from the directory to see their cases.
        </EmptyState>
      </FeaturePage>
    );
  }

  const cases = state.status === "ready" ? state.data.cases : null;

  return (
    <FeaturePage
      title={state.status === "ready" ? formatCustomerLabel(state.data.customer) : "Customer"}
      subtitle={
        state.status === "ready"
          ? `Created ${formatUtcTimestamp(state.data.customer.createdAt)}`
          : "Individual customer panel"
      }
    >
      {state.status === "loading" && <LoadingState label="Loading customer…" />}
      {state.status === "error" && state.error instanceof HttpRequestError && state.error.status === 404 ? (
        <EmptyState title="Customer not found" icon="◇">
          This customer does not exist. <Link to="/customers">Back to the customer directory</Link>.
        </EmptyState>
      ) : state.status === "error" ? (
        <ResourceError error={state.error} onRetry={reload} />
      ) : null}
      {state.status === "ready" && cases !== null && (
        <div className="row col-8-4">
          <Panel
            title={`Cases (${cases.length})`}
            subtitle="Every intake case owned by this customer; open one for detail."
            {...(cases.length === 0 ? {} : { bodyClassName: "p-0" })}
          >
            {cases.length === 0 ? (
              <EmptyState title="No cases yet" icon="◇">
                Create the first case for this customer.
              </EmptyState>
            ) : (
              <div className="table-responsive">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Case</th>
                      <th>Status</th>
                      <th>Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cases.map((item) => {
                      const presentation = caseStatusPresentation(item.status);
                      return (
                        <tr key={item.caseId}>
                          <td>
                            <Link className="cell-strong" to={`/cases/${encodeURIComponent(item.caseId)}`}>
                              {item.title}
                            </Link>
                            <div className="cell-mono subtle-id">{item.caseId}</div>
                          </td>
                          <td>
                            <StatusPill tone={presentation.tone} label={presentation.label} />
                          </td>
                          <td>
                            <time dateTime={item.createdAt}>{formatUtcDate(item.createdAt)}</time>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <div className="row col-1">
            <Panel title="Customer" subtitle="Identity and creation metadata">
              <div className="cell-strong">{formatCustomerLabel(state.data.customer)}</div>
              <div className="cell-mono subtle-id">{state.data.customer.customerId}</div>
              <div className="cell-mono">
                Created{" "}
                <time dateTime={state.data.customer.createdAt}>
                  {formatUtcDate(state.data.customer.createdAt)}
                </time>
              </div>
            </Panel>

            {canMutateCases ? (
            <Panel title="New case" subtitle="Create a case directly under this customer.">
              <CreateCaseForm
                customerId={state.data.customer.customerId}
                customerName={formatCustomerLabel(state.data.customer)}
                onCreated={handleCaseCreated}
              />
            </Panel>
            ) : null}
          </div>
        </div>
      )}
    </FeaturePage>
  );
}
