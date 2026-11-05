/**
 * CustomerCard — one individual customer widget: the display name links to the
 * customer's individual panel, and the per-customer case intake form rides
 * below. Used by the customer directory (the only place customer widgets live).
 *
 * `.customer-card` is a stable test hook (directory tests scope queries to the
 * nearest card); the interior follows the Gentelella cell vocabulary.
 */

import type { ReactNode } from "react";
import { Link } from "react-router";
import type { CaseSummary, CustomerSummary } from "@dump-ledger/http-contracts";
import { usePermission } from "../../app/SessionProvider";
import { CreateCaseForm } from "./customer-forms";
import { formatCustomerLabel } from "../../shared/format";

export interface CustomerCardProps {
  readonly customer: CustomerSummary;
  readonly onCaseCreated: (created: CaseSummary) => void;
}

export function CustomerCard({ customer, onCaseCreated }: CustomerCardProps): ReactNode {
  const canMutateCases = usePermission("case.mutate");
  return (
    <section className="customer-card">
      <div>
        {/* Each customer widget switches to its individual panel. */}
        <Link className="cell-strong" to={`/customers/${encodeURIComponent(customer.customerId)}`}>
          {formatCustomerLabel(customer)}
        </Link>
        <div className="cell-mono subtle-id">{customer.customerId}</div>
      </div>
      {canMutateCases ? (
        <CreateCaseForm
          customerId={customer.customerId}
          customerName={customer.displayName}
          onCreated={onCaseCreated}
        />
      ) : null}
    </section>
  );
}
