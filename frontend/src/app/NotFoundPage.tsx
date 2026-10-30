/**
 * NotFoundPage — branded view for unknown browser routes (design section 6).
 * It is a public route and never triggers the authenticated session
 * bootstrap.
 *
 * Rendered inside PublicLayout's centered `.auth-page`; the body uses the
 * Gentelella page-not-found vocabulary (`error-content` / `error-code` /
 * `error-title` / `error-message` / `error-actions`).
 */

import type { ReactNode } from "react";
import { Link } from "react-router";
import { PublicLayout } from "./layouts";

export function NotFoundPage(): ReactNode {
  return (
    <PublicLayout>
      <div className="error-content" aria-labelledby="not-found-title">
        <div className="error-code" aria-hidden="true">
          404
        </div>
        <h1 id="not-found-title" className="error-title page-title">
          Page not found
        </h1>
        <p className="error-message">The address you opened does not match a DumpLedger page.</p>
        <div className="error-actions">
          <Link className="btn btn-primary" to="/">
            Go to the operator sign in
          </Link>
        </div>
      </div>
    </PublicLayout>
  );
}
