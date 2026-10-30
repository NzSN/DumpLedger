/**
 * StatusPill — renders a contract status as readable text inside the
 * Gentelella inline status badge. The label is ordinary text content (never
 * decorative), so the badge reads correctly without the tone dot.
 *
 * `span.status` is the stable e2e hook; the tone class follows Gentelella's
 * `status-green` / `status-blue` / `status-yellow` / `status-red` vocabulary.
 * The muted tone is an app extension (`.status-muted`) because Gentelella has
 * no neutral status variant.
 */

import type { ReactNode } from "react";
import type { StatusTone } from "../status";
import { classNames } from "../classnames";

export interface StatusPillProps {
  readonly tone: StatusTone;
  readonly label: string;
  readonly className?: string;
}

const TONE_CLASS: Record<StatusTone, string> = {
  good: "status-green",
  info: "status-blue",
  warn: "status-yellow",
  bad: "status-red",
  muted: "status-muted",
};

export function StatusPill({ tone, label, className }: StatusPillProps): ReactNode {
  return <span className={classNames("status", TONE_CLASS[tone], className)}>{label}</span>;
}
