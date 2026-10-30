/**
 * Feature-scoped page chrome (design section 8.4) in the Gentelella page
 * header vocabulary: `.page-header` > `.page-header-row` with
 * `.page-pretitle`, `h1.page-title`, an optional `.page-subtitle`, and
 * `.page-actions`.
 *
 * Feature pages keep their real screen heading rendered in every async state
 * (loading, error, ready) so the shell, routing, and session tests that rely
 * on the heading keep passing, and so keyboard/screen-reader users always
 * have a stable landmark. Content below the heading swaps with the resource
 * state. Shared presentation components do the heavy lifting; nothing here is
 * a domain-logic layer.
 *
 * Page-load failures render as a polite `role="status"` notice: the assertive
 * `role="alert"` live region is reserved for mutations, whose finished result
 * also moves focus (design section 8.4). Callers that need the assertive
 * semantics on a user-initiated action should use the mutation summaries in
 * `shared-use-resource` instead.
 */

import { useId, type ReactNode } from "react";
import { errorText, HttpRequestError } from "../shared/http-client";
import { Notice } from "../shared/components/notice";

export interface FeaturePageProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly eyebrow?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

export function FeaturePage({ title, subtitle, eyebrow, actions, children }: FeaturePageProps): ReactNode {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId}>
      <div className="page-header">
        <div className="page-header-row">
          <div>
            {eyebrow !== undefined && <div className="page-pretitle">{eyebrow}</div>}
            <h1 id={titleId} className="page-title">
              {title}
            </h1>
            {subtitle !== undefined && <p className="page-subtitle">{subtitle}</p>}
          </div>
          {actions !== undefined && <div className="page-actions">{actions}</div>}
        </div>
      </div>
      {children}
    </section>
  );
}

/** Inline loading message with polite live-region semantics. */
export function LoadingState({ label = "Loading…" }: { readonly label?: string }): ReactNode {
  return (
    <p role="status" className="page-loading">
      {label}
    </p>
  );
}

export interface ResourceErrorProps {
  readonly error: unknown;
  readonly onRetry?: () => void;
}

/**
 * Stable operator-facing page-load error. Uses the polite `status` live
 * region (the page content region changed as a whole); retry is offered only
 * for contract errors the server marked retryable.
 */
export function ResourceError({ error, onRetry }: ResourceErrorProps): ReactNode {
  const retryable = error instanceof HttpRequestError && error.retryable;
  return (
    <section aria-label="Load error">
      <Notice tone="error" role="status">
        <strong>Request failed</strong>
        <p>{errorText(error)}</p>
        {retryable && onRetry !== undefined && (
          <p>
            <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
              Try again
            </button>
          </p>
        )}
      </Notice>
    </section>
  );
}
