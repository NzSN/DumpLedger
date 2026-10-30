/**
 * EmptyState — the Gentelella empty-state presentation
 * (`.empty-state` / `.empty-state-icon` / `.empty-state-title` /
 * `.empty-state-desc`). `title` is the strong lead line; children carry the
 * supporting copy.
 */

import type { ReactNode } from "react";
import { classNames } from "../classnames";

export interface EmptyStateProps {
  readonly title: string;
  readonly children?: ReactNode;
  readonly icon?: string;
  readonly className?: string;
}

export function EmptyState({ title, children, icon, className }: EmptyStateProps): ReactNode {
  return (
    <div className={classNames("empty-state", className)}>
      {icon !== undefined && (
        <span className="empty-state-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <strong className="empty-state-title">{title}</strong>
      {children !== undefined && <p className="empty-state-desc">{children}</p>}
    </div>
  );
}
