/**
 * DumpDetailPage — evidence facts, lifecycle, coverage, retention, and
 * activity for one dump (design section 7.7), migrated from the legacy HTML
 * dump oracle and laid out with the Gentelella card/table vocabulary.
 *
 *   - The screen heading stays "Dump detail" with the dump identifier always
 *     visible so deep links and async states keep a stable landmark.
 *   - Retention is a bounded whole-days input (1..MAX_RETENTION_DAYS) shown
 *     only for dumps the backend accepts (`available`/`rejected` phases).
 *     The canonical purge deadline comes from the server's own clock; the
 *     browser clock and timezone are never authoritative.
 *   - Download is an ordinary same-origin navigation to the raw content
 *     endpoint; dump bytes are never buffered through the React app.
 *   - Symbol coverage is report-only: every inspected module shows its debug
 *     identity and whether the symbol store has the artifact. Missing symbols
 *     never gate dump availability.
 *   - Analysis reports are a separate read of the compact v1 list, mounted
 *     only when the session has `analysis.read`. Analyzer text stays text.
 */

import { useCallback, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  decodeDumpDetailResponse,
  decodeRetentionResponse,
  encodeRetentionRequest,
  MAX_RETENTION_DAYS,
  type DumpDetailResponse,
  type RetentionResponse,
} from "@dump-ledger/http-contracts";
import { usePermission } from "../../app/SessionProvider";
import { useHttpClient } from "../../shared/http-client-context";
import {
  MutationErrorSummary,
  MutationSuccessSummary,
  useMutationFlow,
  useResource,
} from "../shared-use-resource";
import { FeaturePage, LoadingState, ResourceError } from "../feature-page";
import { Panel } from "../../shared/components/panel";
import { StatusPill } from "../../shared/components/status-pill";
import { Notice } from "../../shared/components/notice";
import { FormField } from "../../shared/components/form-field";
import {
  coverageKindLabel,
  dumpPhasePresentation,
  validationStatePresentation,
} from "../../shared/status";
import { formatUtcTimestamp, formatBytes } from "../../shared/format";
import { ActivityTimeline } from "../cases/activity-timeline";
import { SymbolCoverageList } from "../symbols/SymbolLinkageLists";
import { AnalysisReportsPanel } from "./AnalysisReportsPanel";

export const DEFAULT_RETENTION_DAYS = 30;

export function RetentionForm({
  dumpId,
  onChanged,
}: {
  readonly dumpId: string;
  /** Parent refetches authoritative detail after a successful update. */
  readonly onChanged: () => void;
}): ReactNode {
  const client = useHttpClient();
  const flow = useMutationFlow<RetentionResponse>();
  const daysId = useId();
  const [daysText, setDaysText] = useState(String(DEFAULT_RETENTION_DAYS));
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!/^[0-9]+$/.test(daysText)) {
      setFieldError(`Enter whole days from 1 to ${MAX_RETENTION_DAYS}.`);
      return;
    }
    const days = Number(daysText);
    if (!Number.isSafeInteger(days) || days < 1 || days > MAX_RETENTION_DAYS) {
      setFieldError(`Enter whole days from 1 to ${MAX_RETENTION_DAYS}.`);
      return;
    }
    setFieldError(undefined);
    const result = await flow.run(async (signal) => {
      const response = await client.mutate({
        path: `/api/v1/dumps/${encodeURIComponent(dumpId)}/retention`,
        method: "PUT",
        body: encodeRetentionRequest({ days }),
        decoder: decodeRetentionResponse,
        signal,
      });
      return response;
    });
    if (result !== null) {
      onChanged();
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} noValidate>
      <MutationErrorSummary error={flow.error} fallback="Retention could not be updated." />
      {flow.result !== null && (
        <MutationSuccessSummary active={true}>
          <p>
            Retention updated — the server-scheduled purge deadline is{" "}
            <strong>{flow.result.dump.purgeAt === null ? "cleared" : formatUtcTimestamp(flow.result.dump.purgeAt)}</strong>.
          </p>
        </MutationSuccessSummary>
      )}
      <FormField
        id={daysId}
        label="Retain for"
        hint={`The purge deadline is calculated from the server clock (1–${MAX_RETENTION_DAYS} days).`}
        {...(fieldError === undefined ? {} : { error: fieldError })}
      >
        {({ describedBy }) => (
          <span className="input-affix">
            <input
              id={daysId}
              name="days"
              type="number"
              inputMode="numeric"
              className="form-control"
              min={1}
              max={MAX_RETENTION_DAYS}
              value={daysText}
              onChange={(event) => setDaysText(event.target.value)}
              disabled={flow.pending}
              aria-invalid={fieldError !== undefined}
              aria-describedby={describedBy}
              required
            />
            <span className="affix">days</span>
          </span>
        )}
      </FormField>
      <button type="submit" className="btn btn-primary" disabled={flow.pending}>
        {flow.pending ? "Updating…" : "Update retention"}
      </button>
    </form>
  );
}

function FactGrid({ detail }: { readonly detail: DumpDetailResponse }): ReactNode {
  const phase = dumpPhasePresentation(detail.phase);
  const validation = validationStatePresentation(detail.validation);
  return (
    <div className="table-responsive">
      <table className="table">
        <tbody>
          <tr>
            <td className="cell-strong">Lifecycle phase</td>
            <td>
              <StatusPill tone={phase.tone} label={phase.label} />
            </td>
          </tr>
          <tr>
            <td className="cell-strong">Validation</td>
            <td>
              <StatusPill tone={validation.tone} label={validation.label} />
            </td>
          </tr>
          <tr>
            <td className="cell-strong">Memory coverage</td>
            <td>{coverageKindLabel(detail.coverage)}</td>
          </tr>
          <tr>
            <td className="cell-strong">Stored size</td>
            <td>{formatBytes(detail.byteSize)}</td>
          </tr>
          <tr>
            <td className="cell-strong">Original name</td>
            <td>{detail.originalName}</td>
          </tr>
          <tr>
            <td className="cell-strong">Received at</td>
            <td>
              <time dateTime={detail.receivedAt}>{formatUtcTimestamp(detail.receivedAt)}</time>
            </td>
          </tr>
          <tr>
            <td className="cell-strong">Purge at</td>
            <td>{detail.purgeAt === null ? "Not scheduled" : formatUtcTimestamp(detail.purgeAt)}</td>
          </tr>
          <tr>
            <td className="cell-strong">SHA-256</td>
            <td>{detail.sha256 === null ? "Not recorded" : <code className="mono">{detail.sha256}</code>}</td>
          </tr>
          {detail.inspectionError !== null && (
            <tr>
              <td className="cell-strong">Inspection error</td>
              <td>{detail.inspectionError}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function DumpDetailPage(): ReactNode {
  const params = useParams<{ dumpId: string }>();
  const dumpId = params.dumpId ?? "(missing)";
  const client = useHttpClient();
  const canDownload = usePermission("dump.download");
  const { state, reload } = useResource<DumpDetailResponse>(
    useCallback(
      (signal) =>
        client.query({
          path: `/api/v1/dumps/${encodeURIComponent(dumpId)}`,
          decoder: decodeDumpDetailResponse,
          signal,
        }),
      [client, dumpId],
    ),
    [dumpId],
  );

  return (
    <FeaturePage
      title="Dump detail"
      eyebrow="Crash evidence"
      subtitle={`Dump ${dumpId}`}
      actions={
        state.status === "ready" && state.data.downloadable && canDownload ? (
          <a
            className="btn btn-primary"
            href={`/api/v1/dumps/${encodeURIComponent(dumpId)}/content`}
            download={`${dumpId}.dmp`}
          >
            Download original dump
          </a>
        ) : null
      }
    >
      {state.status === "loading" && <LoadingState label="Loading dump…" />}
      {state.status === "error" && <ResourceError error={state.error} onRetry={reload} />}
      {state.status === "ready" && <DumpDetailReady detail={state.data} onReload={reload} />}
    </FeaturePage>
  );
}

function DumpDetailReady({
  detail,
  onReload,
}: {
  readonly detail: DumpDetailResponse;
  readonly onReload: () => void;
}): ReactNode {
  const canManageRetention = usePermission("retention.manage");
  const canReadAnalyses = usePermission("analysis.read");
  const retentionAllowed = detail.phase === "available" || detail.phase === "rejected";
  return (
    <>
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to="/">Cases</Link>
        <span>/</span>
        <Link to={`/cases/${encodeURIComponent(detail.case.caseId)}`}>{detail.case.title}</Link>
        <span>/</span>
        <span>Dump</span>
      </nav>
      <div className="row col-8-4">
        <div className="row col-1">
          <Panel title="Artifact details" subtitle="Facts recorded from the immutable original." bodyClassName="p-0">
            <FactGrid detail={detail} />
          </Panel>
          <Panel
            title="Symbol coverage"
            subtitle="Module debug identities recorded at intake, matched against the symbol store."
          >
            <SymbolCoverageList entries={detail.symbolCoverage} />
          </Panel>
          {canReadAnalyses ? <AnalysisReportsPanel dumpId={detail.dumpId} phase={detail.phase} /> : null}
          <Panel title="Lifecycle activity" subtitle="Audited events for this dump.">
            <ActivityTimeline items={detail.activity} />
          </Panel>
        </div>
        <div className="row col-1">
          {canManageRetention ? (
          <Panel title="Retention" subtitle="Explicit deadlines archive in place; LRU only takes released dumps when enforcement is on.">
            <p className="side-copy">
              Last use {detail.lastUsedAt ?? "not recorded"}{detail.lastUsedReason ? ` (${detail.lastUsedReason})` : ""}.
              {detail.lruEligibleAt ? ` Earliest LRU eligibility ${detail.lruEligibleAt}.` : ""}
              {detail.disposition ? ` Disposition: ${detail.disposition === "released" ? "released for automatic archive" : "work needed"}.` : ""}
              {detail.purgeAt ? ` Deadline ${detail.purgeAt} owns this dump's schedule.` : ""}
            </p>
            {detail.phase === "archived" ? <RestoreDumpButton dumpId={detail.dumpId} onChanged={onReload} /> : null}
            {retentionAllowed ? (
              <RetentionForm dumpId={detail.dumpId} onChanged={onReload} />
            ) : detail.phase === "archived" ? (
              <Notice tone="info">
                Archived dumps keep their vault bytes and analysis reports. A still-due deadline will fire again after restore unless it is cleared.
              </Notice>
            ) : (
              <Notice tone="info">
                Retention can be assigned after validation reaches available or rejected.
              </Notice>
            )}
          </Panel>
          ) : null}
          <Panel title="Integrity note" subtitle="What a recorded hash does and does not prove.">
            <p className="side-copy">
              A displayed hash identifies the received original; it does not authenticate who created the
              process memory.
            </p>
          </Panel>
        </div>
      </div>
    </>
  );
}


function RestoreDumpButton({ dumpId, onChanged }: { readonly dumpId: string; readonly onChanged: () => void }): ReactNode {
  const client = useHttpClient();
  const flow = useMutationFlow<unknown>();
  return (
    <div>
      <MutationErrorSummary error={flow.error} fallback="The dump could not be restored." />
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={flow.pending}
        onClick={() => {
          void flow.run(async (signal) => {
            await client.mutate({ path: `/api/v1/dumps/${encodeURIComponent(dumpId)}/restore`, method: "POST", signal });
            return {};
          }).then((result) => { if (result !== null) onChanged(); });
        }}
      >
        Restore to live catalog
      </button>
    </div>
  );
}
