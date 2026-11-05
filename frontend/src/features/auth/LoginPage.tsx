/**
 * LoginPage — operator authentication (design sections 6 and 7.2).
 *
 * POSTs the password to /api/v1/session through the shared HTTP client
 * (never fetch directly), then lets SessionProvider's authenticated state
 * declaratively redirect to the originally requested operator route. A failed
 * attempt shows a safe server message in an alert region and moves focus to
 * it so keyboard and screen-reader users hear the result.
 *
 * Markup follows the Gentelella auth card (`.auth-card` / `.auth-brand` /
 * `.auth-title` / `.auth-subtitle`); `PublicLayout` owns the centered
 * `.auth-page` chrome around it.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { useSession } from "../../app/SessionProvider";
import { errorText } from "../../shared/http-client";
import { PublicLayout } from "../../app/layouts";
import { FormField } from "../../shared/components/form-field";
import { Notice } from "../../shared/components/notice";
import "./auth.css";

interface LoginLocationState {
  readonly from?: string;
}

export function LoginPage(): ReactNode {
  const { session, signIn, checkSetupRequired } = useSession();
  const location = useLocation();
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  const state = location.state as LoginLocationState | null;
  const from = state?.from !== undefined && state.from !== "/login" ? state.from : "/";

  // Move focus to the error summary after a failed mutation (design 8.4).
  useEffect(() => {
    if (error !== null) {
      errorRef.current?.focus();
    }
  }, [error]);

  useEffect(() => {
    let cancelled = false;
    checkSetupRequired()
      .then((required) => {
        if (!cancelled) setSetupRequired(required);
      })
      .catch(() => {
        if (!cancelled) setSetupRequired(false);
      });
    return () => {
      cancelled = true;
    };
  }, [checkSetupRequired]);

  if (session.status === "authenticated") {
    // SessionProvider now holds the session; the guard/route redirect follows.
    return <Navigate to={from} replace />;
  }

  if (setupRequired) {
    return <Navigate to="/setup" replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setPassword("");
    setPending(true);
    try {
      await signIn(username, password);
      // Success is expressed through session state above.
    } catch (cause) {
      setError(errorText(cause, "Sign in failed."));
    } finally {
      setPending(false);
    }
  }

  return (
    <PublicLayout>
      <section className="auth-card" aria-labelledby="login-title">
        <div className="auth-brand">
          <span className="brand-icon" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">DumpLedger</span>
        </div>

        <h1 id="login-title" className="auth-title">
          Sign in
        </h1>
        <p className="auth-subtitle">Enter your username and password to open the crash evidence vault.</p>

        {error !== null && (
          <div ref={errorRef} tabIndex={-1} className="auth-error">
            <Notice tone="error" role="alert">
              <p>{error}</p>
            </Notice>
          </div>
        )}

        <form onSubmit={(event) => void handleSubmit(event)}>
          <FormField id="username" label="Username">
            {({ describedBy }) => (
              <input
                id="username"
                name="username"
                type="text"
                className="form-control"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                aria-describedby={describedBy}
                disabled={pending}
                required
                autoFocus
              />
            )}
          </FormField>
          <FormField id="operator-password" label="Password">
            {({ describedBy }) => (
              <input
                id="operator-password"
                name="password"
                type="password"
                className="form-control"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-describedby={describedBy}
                aria-invalid={error !== null}
                disabled={pending}
                required
                autoFocus
              />
            )}
          </FormField>
          <button type="submit" className="btn btn-primary btn-lg auth-submit" disabled={pending}>
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <p className="auth-footer">
          {/* Inline SVG icon (the rest of the UI uses SVG; emoji fonts are not
              guaranteed in headless/CI Chromium, where they render as tofu). */}
          <svg
            className="auth-footer-icon"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <rect x="3" y="7" width="10" height="6" rx="1.5" />
            <path d="M5 7V5a3 3 0 0 1 6 0v2" />
          </svg>
          <span>Session cookies are HttpOnly and SameSite=Strict.</span>
        </p>
      </section>
    </PublicLayout>
  );
}
