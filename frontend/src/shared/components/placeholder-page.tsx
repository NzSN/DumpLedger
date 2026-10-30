/**
 * PlaceholderPage — shared shell placeholder for operator screens that land in
 * the next phase (T5/T6). Each placeholder keeps its real route and heading so
 * routing, session protection, and deep links are already exercised.
 */

import { useId, type ReactNode } from "react";
import { Panel } from "./panel";
import { EmptyState } from "./empty-state";

export interface PlaceholderPageProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly message?: string;
}

export function PlaceholderPage({ title, subtitle, message }: PlaceholderPageProps): ReactNode {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId}>
      <div className="page-header">
        <div className="page-header-row">
          <div>
            <div className="page-pretitle">Operator phase</div>
            <h1 id={titleId} className="page-title">
              {title}
            </h1>
            {subtitle !== undefined && <p className="page-subtitle">{subtitle}</p>}
          </div>
        </div>
      </div>
      <Panel>
        <EmptyState title="Coming in the operator phase" icon="◈">
          {message ?? "This screen is routed and session-protected; its data flows arrive with the feature phase."}
        </EmptyState>
      </Panel>
    </section>
  );
}
