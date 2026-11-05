/**
 * CaseDetailPage — case status, server-driven transitions, grants, dumps, and
 * activity (design sections 6 and 7.4), migrated from the legacy HTML case
 * oracle and laid out with the Gentelella dashboard vocabulary.
 *
 *   - The screen heading stays "Case detail" with the case identifier always
 *     visible, so deep links, session tests, and loading/error states keep a
 *     stable landmark; the case title renders inside the ready content.
 *   - The five lifecycle transitions are driven by the server-returned
 *     `allowedActions` list: every action is visible, allowed ones are
 *     enabled and the rest disabled. Allowed actions are guidance only — the
 *     engine re-checks each transition and refuses illegal actions with the
 *     stable `invalid_transition` error.
 *   - Destructive transitions (CloseCase atomically revokes issued grants)
 *     ask for confirmation first. No optimistic lifecycle state is rendered:
 *     the only optimistic feedback is disabling the in-flight controls. Every
 *     successful mutation refetches the authoritative case detail.
 *   - The CloseCase result summary reports the number and identifiers of the
 *     grants the server revoked.
 *   - The manifest is an ordinary same-origin navigation/download to the raw
 *     JSON endpoint; bytes are never buffered through the React app.
 *   - Missing symbols aggregate the debug identities referenced by this case's
 *     dumps that the symbol store does not hold, so the operator sees exactly
 *     which builds still need PDB ingestion.
 */

import { useCallback, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  decodeCaseDetailResponse,
  decodeTransitionResponse,
  encodeTransitionRequest,
  type CaseAction,
  type CaseDetailResponse,
  type TransitionResponse,
} from "@dump-ledger/http-contracts";
import { useHttpClient } from "../../shared/http-client-context";
import {
  MutationErrorSummary,
  MutationSuccessSummary,
  useMutationFlow,
  useResource,
} from "../shared-use-resource";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { EmptyState } from "../../shared/components/empty-state";
import { StatusPill } from "../../shared/components/status-pill";
import { ConfirmationDialog } from "../../shared/components/confirmation-dialog";
import { caseActionLabel, caseStatusPresentation, dumpPhasePresentation } from "../../shared/status";
import { formatUtcDate, formatBytes, formatCustomerLabel } from "../../shared/format";
import { ActivityTimeline } from "./activity-timeline";
import { usePermission } from "../../app/SessionProvider";
import { CreateGrantForm, GrantRow } from "../grants/grant-components";
import { MissingSymbolsList } from "../symbols/SymbolLinkageLists";

/** Canonical presentation order for the five lifecycle actions. */
export const TRANSITION_ORDER: readonly CaseAction[] = [
  "StartInvestigation",
  "WaitForCustomer",
  "ResumeInvestigation",
  "ResolveCase",
  "CloseCase",
];

export interface ActionFlowPanelProps {
  readonly caseId: string;
  readonly allowedActions: readonly CaseAction[];
  /** Number of currently issued grants, shown when confirming CloseCase. */
  readonly issuedGrantCount: number;
  /** Parent refetches authoritative detail after a successful transition. */
  readonly onChanged: () => void;
}

/**
 * The five transition controls. Allowed actions are enabled; everything else
 * is disabled. CloseCase (which revokes every issued grant) asks for a
 * confirmation before it runs.
 */
export function ActionFlowPanel({
  caseId,
  allowedActions,
  issuedGrantCount,
  onChanged,
}: ActionFlowPanelProps): ReactNode {
  const client = useHttpClient();
  const flow = useMutationFlow<TransitionResponse>();
  const [confirming, setConfirming] = useState<CaseAction | null>(null);
  const [applying, setApplying] = useState<CaseAction | null>(null);
  const allowedSet = new Set<string>(allowedActions);

  async function apply(action: CaseAction): Promise<void> {
    setApplying(action);
    const result = await flow.run(async (signal) => {
      const response = await client.mutate({
        path: `/api/v1/cases/${encodeURIComponent(caseId)}/transitions`,
        method: "POST",
        body: encodeTransitionRequest({ action }),
        decoder: decodeTransitionResponse,
        signal,
      });
      return response;
    });
    setApplying(null);
    setConfirming(null);
    if (result !== null) {
      onChanged();
    }
  }

  function requestTransition(action: CaseAction): void {
    if (action === "CloseCase") {
      setConfirming(action);
      return;
    }
    void apply(action);
  }

  return (
    <Panel title="Case workflow" subtitle="Allowed actions come from the server; the engine re-checks each one.">
      <div className="table-responsive">
        <table className="table">
          <tbody>
            {TRANSITION_ORDER.map((action) => {
              const allowed = allowedSet.has(action);
              const pending = flow.pending;
              return (
                <tr key={action}>
                  <td>
                    <span className="cell-strong">{caseActionLabel(action)}</span>
                    {!allowed && (
                      <div className="cell-mono subtle-id">Not available in this case state.</div>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!allowed || pending}
                      onClick={() => requestTransition(action)}
                    >
                      {pending && applying === action ? "Applying…" : caseActionLabel(action)}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <MutationErrorSummary error={flow.error} fallback="The transition could not be applied." />
      {flow.result !== null && (
        <MutationSuccessSummary active={true}>
          {flow.result.action === "CloseCase" && flow.result.revokedGrants !== undefined ? (
            <p>
              Closed the case. The server revoked <strong>{flow.result.revokedGrants.count}</strong> upload{" "}
              {flow.result.revokedGrants.count === 1 ? "grant" : "grants"}:
              <span className="mono"> {flow.result.revokedGrants.grantIds.join(", ")}</span>.
            </p>
          ) : (
            <p>
              Applied {caseActionLabel(flow.result.action)} — the case is now{" "}
              <strong>{caseStatusPresentation(flow.result.status).label}</strong>.
            </p>
          )}
        </MutationSuccessSummary>
      )}
      <ConfirmationDialog
        open={confirming === "CloseCase"}
        title="Close case?"
        message={`Closing this case immediately revokes every issued upload grant${
          issuedGrantCount === 0
            ? " (none are currently issued)"
            : ` (${issuedGrantCount} currently issued)`
        }. Existing dumps stay downloadable according to their own state, and the case can be reopened later.`}
        confirmLabel="Close case"
        cancelLabel="Cancel"
        tone="danger"
        pending={flow.pending}
        onConfirm={() => void apply("CloseCase")}
        onCancel={() => setConfirming(null)}
      />
    </Panel>
  );
}

function DumpRows({ dumps }: { readonly dumps: CaseDetailResponse["dumps"] }): ReactNode {
  if (dumps.length === 0) {
    return (
      <EmptyState title="No dumps attached" icon="◇">
        Create a one-time upload link to collect the first minidump.
      </EmptyState>
    );
  }
  return (
    <div className="table-responsive">
      <table className="table">
        <thead>
          <tr>
            <th>Dump</th>
            <th>File</th>
            <th>Size</th>
            <th>Received</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {dumps.map((dump) => {
            const phase = dumpPhasePresentation(dump.phase);
            return (
              <tr key={dump.dumpId}>
                <td>
                  <Link className="cell-mono" to={`/dumps/${encodeURIComponent(dump.dumpId)}`}>
                    {dump.dumpId}
                  </Link>
                </td>
                <td>{dump.originalName}</td>
                <td className="cell-mono">{formatBytes(dump.byteSize)}</td>
                <td>
                  <time dateTime={dump.receivedAt}>{formatUtcDate(dump.receivedAt)}</time>
                </td>
                <td>
                  <StatusPill tone={phase.tone} label={phase.label} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface MetricTileProps {
  readonly label: string;
  readonly value: number;
  readonly subtext: string;
}

function MetricTile({ label, value, subtext }: MetricTileProps): ReactNode {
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

export function CaseDetailPage(): ReactNode {
  const params = useParams<{ caseId: string }>();
  const caseId = params.caseId ?? "(missing)";
  const client = useHttpClient();
  const { state, reload } = useResource<CaseDetailResponse>(
    useCallback(
      (signal) =>
        client.query({
          path: `/api/v1/cases/${encodeURIComponent(caseId)}`,
          decoder: decodeCaseDetailResponse,
          signal,
        }),
      [client, caseId],
    ),
    [caseId],
  );

  const statusLabel =
    state.status === "ready" ? caseStatusPresentation(state.data.status).label : undefined;

  return (
    <FeaturePage
      title="Case detail"
      eyebrow="Investigation"
      subtitle={`Case ${caseId}`}
      actions={
        state.status === "ready" ? (
          <>
            <StatusPill
              tone={caseStatusPresentation(state.data.status).tone}
              label={statusLabel ?? ""}
            />
            <a
              className="btn btn-outline"
              href={`/api/v1/cases/${encodeURIComponent(caseId)}/manifest`}
              download={`${caseId}-manifest.json`}
            >
              Export manifest
            </a>
          </>
        ) : null
      }
    >
      {state.status === "loading" && <LoadingState label="Loading case…" />}
      {state.status === "error" && <ResourceError error={state.error} onRetry={reload} />}
      {state.status === "ready" && <CaseDetailReady detail={state.data} onReload={reload} />}
    </FeaturePage>
  );
}

function CaseDetailReady({
  detail,
  onReload,
}: {
  readonly detail: CaseDetailResponse;
  readonly onReload: () => void;
}): ReactNode {
  const canMutateCases = usePermission("case.mutate");
  const canMutateGrants = usePermission("grant.mutate");
  const issuedGrants = detail.grants.filter((grant) => grant.state === "issued").length;
  const activeDumps = detail.dumps.filter((dump) => dump.phase === "available").length;

  return (
    <>
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to="/">Cases</Link>
        <span>/</span>
        {/* The case's owning customer, linked to its individual panel. */}
        <Link to={`/customers/${encodeURIComponent(detail.customer.customerId)}`}>
          {formatCustomerLabel(detail.customer)}
        </Link>
        <span>/</span>
        <span>{detail.title}</span>
      </nav>
      <section className="row col-3" aria-label="Case summary">
        <MetricTile label="Dumps" value={detail.dumps.length} subtext={`${activeDumps} available`} />
        <MetricTile
          label="Upload grants"
          value={detail.grants.length}
          subtext={`${issuedGrants} active`}
        />
        <MetricTile
          label="Activity"
          value={detail.activity.length}
          subtext="Audited lifecycle events"
        />
      </section>
      <div className="row col-8-4">
        <div className="row col-1">
          <Panel
            title="Crash dumps"
            subtitle="Original bytes are immutable after validation."
            {...(detail.dumps.length === 0 ? {} : { bodyClassName: "p-0" })}
          >
            <DumpRows dumps={detail.dumps} />
          </Panel>
          <Panel
            title="Missing symbols"
            subtitle="Debug identities referenced by this case's dumps but not in the symbol store."
          >
            <MissingSymbolsList entries={detail.missingSymbols} />
          </Panel>
          <Panel title="Activity" subtitle="Most recent case events.">
            <ActivityTimeline items={detail.activity} />
          </Panel>
        </div>
        <div className="row col-1">
          {canMutateCases ? (
            <ActionFlowPanel
              caseId={detail.caseId}
              allowedActions={detail.allowedActions}
              issuedGrantCount={issuedGrants}
              onChanged={onReload}
            />
          ) : null}
          {canMutateGrants ? (
          <Panel title="Create upload link" subtitle="One customer, one case, one upload.">
            <CreateGrantForm caseId={detail.caseId} onCreated={onReload} />
          </Panel>
          ) : null}
          <Panel title="Upload grants" subtitle="Secrets are shown only at creation.">
            {detail.grants.length === 0 ? (
              <EmptyState title="No active links" icon="◇">
                Upload grants are one-time and case-bound.
              </EmptyState>
            ) : (
              <div className="record-list">
                {detail.grants.map((grant) => (
                  <GrantRow key={grant.grantId} grant={grant} onRevoked={onReload} />
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
