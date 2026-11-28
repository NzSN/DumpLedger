/**
 * Analysis facts as a text table (analyzer-integration design: facts are
 * untrusted JSON, rendered as text, never markup).
 *
 * Keys are untrusted too. Strings, numbers, booleans, and null are text
 * nodes. Nested objects and arrays are pretty-printed JSON in a `<pre>`,
 * still as a text node — no HTML, Markdown, or URL linking.
 */

import type { ReactNode } from "react";

function nestedFactText(value: unknown): string {
  try {
    const text = JSON.stringify(value, null, 2);
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

function FactValue({ value }: { readonly value: unknown }): ReactNode {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return <pre className="analysis-pre">{nestedFactText(value)}</pre>;
}

export function AnalysisFactsTable({
  facts,
}: {
  readonly facts: Readonly<Record<string, unknown>>;
}): ReactNode {
  const entries = Object.entries(facts);
  if (entries.length === 0) {
    return <p className="analysis-rich-notice">No facts</p>;
  }
  return (
    <div className="table-responsive analysis-facts">
      <table className="table">
        <tbody>
          {entries.map(([key, value]) => (
            <tr key={key}>
              <td className="cell-strong analysis-fact-key">{key}</td>
              <td className="analysis-text">
                <FactValue value={value} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
