/**
 * Route layout shells on the Gentelella v4 admin template.
 *
 * OperatorLayout — authenticated chrome: the Gentelella sidebar
 * (`aside.sidebar`, grouped nav, rail/drawer behaviour), the fixed topbar
 * (sidebar toggle, route-derived breadcrumb, Theme select, Sign out), the
 * `.page-wrapper` content column, and the page footer. The shell interactions
 * are a React reimplementation of Gentelella's `src/v4/shell.js`:
 *
 *   - desktop: the toggle collapses the sidebar to a 64px icon rail via
 *     `body.sidebar-rail`; the choice persists in localStorage;
 *   - mobile: the toggle opens a drawer via `body.sidebar-open` plus
 *     `.sidebar.open` + `.sidebar-backdrop`; Escape, a backdrop click, or
 *     following a link closes it;
 *   - the toggle advertises state with `aria-expanded` (drawer) /
 *     `aria-pressed` (rail) and points at the sidebar with `aria-controls`.
 *
 * PublicLayout — Gentelella auth/public chrome (`auth-page` centering above a
 * compact brand + theme strip) for /login, /upload, and the branded 404. The
 * pages own the `.auth-card` itself.
 *
 * The skip link is always the first focusable element and targets `#content`.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Outlet, useLocation } from "react-router";
import {
  Breadcrumbs,
  Brand,
  PublicTrustChip,
  Sidebar,
  SignOutButton,
  SiteFooter,
} from "../shared/components/navigation";
import { Notice } from "../shared/components/notice";
import { ThemeToggle } from "../shared/components/theme-toggle";
import { errorText, HttpRequestError } from "../shared/http-client";
import { useSession } from "./SessionProvider";

/** Gentelella's desktop breakpoint: rail mode only applies above it. */
const DESKTOP_QUERY = "(min-width: 769px)";
/** Persisted desktop rail preference (DumpLedger-namespaced key). */
const SIDEBAR_RAIL_STORAGE_KEY = "dump-ledger.sidebar-rail";

function SignedInUser(): ReactNode {
  const { session } = useSession();
  if (session.status !== "authenticated") return null;
  return <span className="topbar-user">{session.user.displayName}</span>;
}

function readRailPreference(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_RAIL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function storeRailPreference(rail: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_RAIL_STORAGE_KEY, rail ? "1" : "0");
  } catch {
    // Blocked storage (locked-down private window) keeps the in-memory choice.
  }
}

/** Live media-query hook; environments without matchMedia are treated as desktop. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() =>
    typeof window.matchMedia === "function" ? window.matchMedia(query).matches : true,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return () => undefined;
    const media = window.matchMedia(query);
    const handleChange = (event: MediaQueryListEvent): void => setMatches(event.matches);
    if (typeof media.addEventListener !== "function") return () => undefined;
    media.addEventListener("change", handleChange);
    return () => { media.removeEventListener("change", handleChange); };
  }, [query]);

  return matches;
}

export function OperatorLayout(): ReactNode {
  const { signOut } = useSession();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const location = useLocation();
  const [rail, setRail] = useState<boolean>(readRailPreference);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const railActive = rail && desktop;

  async function handleSignOut(): Promise<void> {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
    } catch (error) {
      // A 401 here means the server already dropped the session; the client's
      // session-expired handling moves the operator to /login, so there is no
      // error to show.
      if (!(error instanceof HttpRequestError && error.code === "unauthenticated")) {
        setSignOutError(errorText(error, "Sign out failed."));
      }
    } finally {
      setSigningOut(false);
    }
  }

  const closeDrawer = useCallback((): void => setDrawerOpen(false), []);

  // Gentelella keys rail mode off body.sidebar-rail (above 768px only).
  useEffect(() => {
    document.body.classList.toggle("sidebar-rail", railActive);
    return () => { document.body.classList.remove("sidebar-rail"); };
  }, [railActive]);

  // Gentelella keys the mobile drawer/scroll lock off body.sidebar-open.
  useEffect(() => {
    document.body.classList.toggle("sidebar-open", drawerOpen);
    return () => { document.body.classList.remove("sidebar-open"); };
  }, [drawerOpen]);

  // Moving to the desktop layout closes any open drawer.
  useEffect(() => {
    if (desktop) setDrawerOpen(false);
  }, [desktop]);

  // A route change (link followed from the drawer) closes it.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  // Escape closes the mobile drawer.
  useEffect(() => {
    if (!drawerOpen) return () => undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => { document.removeEventListener("keydown", handleKeyDown); };
  }, [drawerOpen]);

  const toggleSidebar = useCallback((): void => {
    if (desktop) {
      setRail((current) => {
        const next = !current;
        storeRailPreference(next);
        return next;
      });
    } else {
      setDrawerOpen((open) => !open);
    }
  }, [desktop]);

  const toggleLabel = desktop
    ? railActive ? "Expand sidebar" : "Collapse sidebar"
    : drawerOpen ? "Close menu" : "Open menu";

  return (
    <div className="app-root operator-page">
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <Sidebar open={drawerOpen} onNavigate={closeDrawer} />
      <div className="sidebar-backdrop" hidden={!drawerOpen} onClick={closeDrawer} aria-hidden="true" />
      <main id="content" className="main" tabIndex={-1}>
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="sidebar-toggle"
              aria-controls="sidebar"
              aria-expanded={drawerOpen}
              aria-pressed={railActive}
              aria-label={toggleLabel}
              onClick={toggleSidebar}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <Breadcrumbs pathname={location.pathname} />
          </div>
          <div className="topbar-right">
            <SignedInUser />
            <ThemeToggle />
            <SignOutButton onSignOut={() => void handleSignOut()} pending={signingOut} />
          </div>
        </header>
        {signOutError !== null && (
          <div className="header-error">
            <Notice tone="error" role="alert">
              <p>{signOutError}</p>
            </Notice>
          </div>
        )}
        <div className="page-wrapper">
          <Outlet />
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}

export function PublicLayout({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="app-root public-page">
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <header className="auth-topbar">
        <Brand href="/login" variant="auth" />
        <div className="auth-topbar-actions">
          <PublicTrustChip />
          <ThemeToggle />
        </div>
      </header>
      <main id="content" className="auth-page" tabIndex={-1}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
