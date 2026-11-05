export type UserRole = "admin" | "analyst" | "viewer";

/** Snapshot stored in audit detail. Never includes credentials or session tokens. */
export type AuditActor =
  | {
    readonly kind: "user";
    readonly userId: string;
    readonly label: string;
    readonly role: UserRole;
    readonly authenticatedAt: string;
  }
  | { readonly kind: "service"; readonly label: "analyzer" | "symbol-ingest" | "webhook-admin" }
  | { readonly kind: "upload_grant" }
  | { readonly kind: "system" };

export function auditActorRecord(actor: AuditActor): Readonly<Record<string, unknown>> {
  if (actor.kind === "user") {
    return {
      kind: "user",
      userId: actor.userId,
      label: actor.label,
      role: actor.role,
      authenticatedAt: actor.authenticatedAt,
    };
  }
  if (actor.kind === "service") return { kind: "service", label: actor.label };
  return { kind: actor.kind };
}
