/**
 * Shared navigation and chrome primitives (design section 8.4).
 *
 * These render the Gentelella v4 shell vocabulary verbatim — `aside.sidebar`
 * with `.sidebar-brand`, grouped `.nav-group`/`.nav-label`/`a.nav-link`, the
 * topbar `.breadcrumb`, and the page `.footer` — so the layout only wires
 * behaviour (rail, drawer, session) around them. All geometry comes from the
 * vendored Gentelella stylesheet; app-specific additions live in app.css.
 *
 * The brand mark keeps the legacy evidence-vault shield SVG so the product
 * identity survives the template adoption.
 */

import { Fragment, type ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { usePermission, useSession } from "../../app/SessionProvider";
import { classNames } from "../classnames";
import type { SessionPermission } from "../permissions";

/* ------------------------------------------------------------------------- */
/* Brand                                                                     */
/* ------------------------------------------------------------------------- */

export interface BrandProps {
  /** Where the brand link points (operator shell: dashboard). */
  readonly href?: string;
  readonly label?: string;
  /** Gentelella chrome variant: the admin sidebar or a public auth header. */
  readonly variant?: "sidebar" | "auth";
}

function BrandShield(): ReactNode {
  return (
    <svg viewBox="0 0 36 36" aria-hidden="true" focusable="false">
      <path d="M18 3 31 8v9c0 8.4-5.2 13.4-13 16C10.2 30.4 5 25.4 5 17V8l13-5Z" fill="currentColor" opacity=".18" />
      <path
        d="M18 6.6 27.6 10v7c0 6.2-3.6 10.1-9.6 12.6C12 27.1 8.4 23.2 8.4 17v-7L18 6.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M13 15.2h10M13 19h10M13 22.8h6.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Brand({ href = "/", label = "DumpLedger home", variant = "sidebar" }: BrandProps): ReactNode {
  return (
    <Link className={variant === "auth" ? "auth-brand" : "sidebar-brand"} to={href} aria-label={label}>
      <span className="brand-icon" aria-hidden="true">
        <BrandShield />
      </span>
      <span className="brand-name">
        DumpLedger <small>Crash evidence vault</small>
      </span>
    </Link>
  );
}

/* ------------------------------------------------------------------------- */
/* Primary navigation (Gentelella sidebar groups)                            */
/* ------------------------------------------------------------------------- */

type NavIconName = "dashboard" | "customers" | "cases" | "dumps" | "operations" | "symbols" | "users";

const NAV_ICONS: Record<NavIconName, ReactNode> = {
  dashboard: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="4" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="10" width="7" height="11" rx="1.5" />
    </svg>
  ),
  customers: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7" />
    </svg>
  ),
  cases: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      <path d="M3 11h18" />
    </svg>
  ),
  dumps: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <ellipse cx="12" cy="5.5" rx="8" ry="3" />
      <path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13" />
      <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </svg>
  ),
  operations: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 19V5M8 19v-8M12 19V9M16 19v-5M20 19v-9" />
    </svg>
  ),
  users: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="9" r="3" />
      <circle cx="16" cy="9" r="3" />
      <path d="M3 19c0-2.8 2.2-5 5-5s5 2.2 5 5M11 19c0-2.8 2.2-5 5-5s5 2.2 5 5" />
    </svg>
  ),
  symbols: (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M16 18l6-6-6-6M8 6l-6 6 6 6" />
    </svg>
  ),
};

export interface OperatorNavItem {
  readonly to: string;
  readonly label: string;
  readonly icon: NavIconName;
  /** Exact-match the route (`/` must not stay active on every page). */
  readonly end?: boolean;
  readonly permission?: SessionPermission;
}

export interface OperatorNavGroup {
  readonly label: string;
  readonly items: readonly OperatorNavItem[];
}

/** Sidebar information architecture: General, Evidence, Operations. */
export const OPERATOR_NAV_GROUPS: readonly OperatorNavGroup[] = [
  {
    label: "General",
    items: [
      { to: "/", label: "Overview", icon: "dashboard", end: true },
      { to: "/customers", label: "Customers", icon: "customers" },
    ],
  },
  {
    label: "Evidence",
    items: [
      { to: "/cases", label: "Cases", icon: "cases" },
      { to: "/dumps", label: "Dumps", icon: "dumps" },
    ],
  },
  {
    label: "Operations",
    items: [
      { to: "/operations", label: "Operations", icon: "operations", permission: "operations.read" },
      { to: "/symbols", label: "Symbols", icon: "symbols" },
      { to: "/users", label: "Users", icon: "users", permission: "users.manage" },
    ],
  },
];

export interface SidebarNavProps {
  /** Called after a nav link is followed (closes the mobile drawer). */
  readonly onNavigate?: (() => void) | undefined;
}

export function SidebarNav({ onNavigate }: SidebarNavProps): ReactNode {
  const { session } = useSession();
  const canManageUsers = usePermission("users.manage");
  const canReadOperations = usePermission("operations.read");
  const allowed = (item: OperatorNavItem): boolean => {
    if (item.permission === "users.manage") return canManageUsers;
    if (item.permission === "operations.read") return canReadOperations;
    return true;
  };
  if (session.status !== "authenticated") return null;
  return (
    <nav className="sidebar-nav" aria-label="Primary navigation">
      {OPERATOR_NAV_GROUPS.map((group) => (
        <div className="nav-group" key={group.label}>
          <div className="nav-label">{group.label}</div>
          {group.items.filter(allowed).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end ?? false}
              className={({ isActive }) => classNames("nav-link", isActive ? "active" : undefined)}
              // Gentelella's rail mode turns this attribute into a hover tooltip.
              data-rail-label={item.label}
              onClick={onNavigate}
            >
              {NAV_ICONS[item.icon]}
              <span className="nav-text">{item.label}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

export interface SidebarProps {
  /** Mobile drawer state; Gentelella keys the slide-in off `.sidebar.open`. */
  readonly open?: boolean;
  readonly onNavigate?: (() => void) | undefined;
  /** Stable id so the topbar toggle can reference it with aria-controls. */
  readonly id?: string;
}

export function Sidebar({ open = false, onNavigate, id = "sidebar" }: SidebarProps): ReactNode {
  return (
    <aside id={id} className={classNames("sidebar", open ? "open" : undefined)} aria-label="Primary navigation">
      <Brand />
      <SidebarNav onNavigate={onNavigate} />
      <div className="sidebar-footer">
        <div className="sidebar-user">
          <span className="avatar" aria-hidden="true">
            DL
          </span>
          <div className="sidebar-user-info">
            <div className="name">Operator</div>
            <div className="role">Evidence vault</div>
          </div>
        </div>
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------------- */
/* Topbar breadcrumb                                                         */
/* ------------------------------------------------------------------------- */

const SEGMENT_LABELS: Readonly<Record<string, string>> = {
  customers: "Customers",
  cases: "Cases",
  dumps: "Dumps",
  operations: "Operations",
  symbols: "Symbols",
};

interface Crumb {
  readonly label: string;
  readonly to: string;
}

/** Route-derived breadcrumb: section crumb is a link, detail id is the leaf. */
export function breadcrumbsForPath(pathname: string): readonly Crumb[] {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  const crumbs: Crumb[] = [{ label: "Overview", to: "/" }];
  let path = "";
  for (const segment of segments) {
    path += `/${segment}`;
    const label = SEGMENT_LABELS[segment] ?? "Details";
    crumbs.push({ label, to: path });
  }
  return crumbs;
}

export function Breadcrumbs({ pathname }: { readonly pathname: string }): ReactNode {
  const crumbs = breadcrumbsForPath(pathname);
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      {crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <Fragment key={crumb.to}>
            {index > 0 && (
              <span className="sep" aria-hidden="true">
                ›
              </span>
            )}
            {isLast ? (
              <span className="current" aria-current="page">
                {crumb.label}
              </span>
            ) : (
              <Link to={crumb.to}>{crumb.label}</Link>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

/* ------------------------------------------------------------------------- */
/* Topbar actions and footer                                                 */
/* ------------------------------------------------------------------------- */

export interface SignOutButtonProps {
  readonly onSignOut: () => void;
  readonly pending?: boolean;
  readonly className?: string;
}

export function SignOutButton({ onSignOut, pending, className }: SignOutButtonProps): ReactNode {
  return (
    <button
      type="button"
      className={classNames("btn btn-outline btn-sm nav-signout", className)}
      onClick={onSignOut}
      disabled={pending}
    >
      {pending ? "Signing out…" : "Sign out"}
    </button>
  );
}

export function PublicTrustChip(): ReactNode {
  return (
    <span className="trust-chip">
      <span className="trust-dot" aria-hidden="true" />
      Private intake
    </span>
  );
}

export function SiteFooter(): ReactNode {
  return (
    <footer className="footer">
      <span>DumpLedger</span>
      <span>Private by design · original bytes stay immutable</span>
    </footer>
  );
}
