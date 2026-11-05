/**
 * SetupPage — fresh-install root password choice (design sections 5.3–5.4).
 *
 * Public route: it never loads operator catalog data. GET /api/v1/setup
 * decides whether setup is still required. POST /api/v1/setup creates root
 * and stores the returned session.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Navigate } from "react-router";
import { useSession } from "../../app/SessionProvider";
import { errorText } from "../../shared/http-client";
import { PublicLayout } from "../../app/layouts";
import { FormField } from "../../shared/components/form-field";
import { Notice } from "../../shared/components/notice";
import "./auth.css";

export function SetupPage(): ReactNode {
  const { session, completeSetup, checkSetupRequired } = useSession();
  const [setupRequired, setSetupRequired] = useState<boolean | null>(null);
  const [setupCode, setSetupCode] = useState("");
  const [displayName, setDisplayName] = useState("Root");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (error !== null) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    let cancelled = false;
    checkSetupRequired()
      .then((required) => {
        if (!cancelled) setSetupRequired(required);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause, "Setup status could not be loaded."));
      });
    return () => {
      cancelled = true;
    };
  }, [checkSetupRequired]);

  if (session.status === "authenticated") {
    return <Navigate to="/" replace />;
  }
  if (setupRequired === false) {
    return <Navigate to="/login" replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setError(null);
    if (password !== confirm) {
      setPassword("");
      setConfirm("");
      setError("The password and confirmation do not match.");
      return;
    }
    const name = displayName.trim().length === 0 ? "root" : displayName.trim();
    const chosenPassword = password;
    setPassword("");
    setConfirm("");
    setPending(true);
    try {
      await completeSetup(setupCode, name, chosenPassword);
    } catch (cause) {
      setError(errorText(cause, "Setup failed."));
    } finally {
      setPending(false);
    }
  }

  return (
    <PublicLayout>
      <section className="auth-card" aria-labelledby="setup-title">
        <div className="auth-brand">
          <span className="brand-icon" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">DumpLedger</span>
        </div>
        <h1 id="setup-title" className="auth-title">
          Create the root administrator
        </h1>
        <p className="auth-subtitle">
          Enter the one-time setup code from the host, then choose the root password. The username is fixed to root.
        </p>

        {error !== null && (
          <div ref={errorRef} tabIndex={-1} className="auth-error">
            <Notice tone="error" role="alert">
              <p>{error}</p>
            </Notice>
          </div>
        )}

        <form onSubmit={(event) => void handleSubmit(event)}>
          <FormField id="setup-code" label="Setup code">
            {({ describedBy }) => (
              <input
                id="setup-code"
                name="setupCode"
                type="password"
                className="form-control"
                autoComplete="off"
                value={setupCode}
                onChange={(event) => setSetupCode(event.target.value)}
                aria-describedby={describedBy}
                disabled={pending}
                required
                autoFocus
              />
            )}
          </FormField>
          <FormField id="display-name" label="Display name">
            {({ describedBy }) => (
              <input
                id="display-name"
                name="displayName"
                type="text"
                className="form-control"
                autoComplete="nickname"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                aria-describedby={describedBy}
                disabled={pending}
              />
            )}
          </FormField>
          <FormField id="root-password" label="Password">
            {({ describedBy }) => (
              <input
                id="root-password"
                name="password"
                type="password"
                className="form-control"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-describedby={describedBy}
                disabled={pending}
                required
              />
            )}
          </FormField>
          <FormField id="root-password-confirm" label="Confirm password">
            {({ describedBy }) => (
              <input
                id="root-password-confirm"
                name="confirmPassword"
                type="password"
                className="form-control"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                aria-describedby={describedBy}
                disabled={pending}
                required
              />
            )}
          </FormField>
          <p className="auth-subtitle">Username: root</p>
          <button type="submit" className="btn btn-primary btn-lg auth-submit" disabled={pending || setupRequired !== true}>
            {pending ? "Creating root…" : "Create root"}
          </button>
        </form>
      </section>
    </PublicLayout>
  );
}
