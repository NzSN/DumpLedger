/**
 * Panel — Gentelella card surface: `.card` with an optional `.card-header`
 * (`.card-title` heading, `.card-subtitle`, `.card-options` actions) and a
 * `.card-body`. A `bodyClassName` of `p-0` gives the flush body used by
 * table cards (`.card-body.p-0`).
 */

import type { ReactNode } from "react";
import { classNames } from "../classnames";

export interface PanelProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
}

export function Panel({ title, subtitle, actions, children, className, bodyClassName }: PanelProps): ReactNode {
  const hasHeader = title !== undefined || subtitle !== undefined || actions !== undefined;
  return (
    <section className={classNames("card", className)}>
      {hasHeader && (
        <header className="card-header">
          <div>
            {title !== undefined && <h2 className="card-title">{title}</h2>}
            {subtitle !== undefined && <p className="card-subtitle">{subtitle}</p>}
          </div>
          {actions !== undefined && <div className="card-options">{actions}</div>}
        </header>
      )}
      {children !== undefined && <div className={classNames("card-body", bodyClassName)}>{children}</div>}
    </section>
  );
}
