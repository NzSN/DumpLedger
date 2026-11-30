/**
 * Structured view of a schema-version-2 rich report.
 *
 * The compact analysis card already shows analyzer, kind, outcome, summary,
 * and the v2 fact keys (schemaVersion, reportId, reportDigest, exceptionCode,
 * frameCount, causeStatus). This view lays out the remaining sections:
 * provenance, exception details, fault context, stack frames (including
 * source locations), modules, root-cause narrative, evidence excerpts, and
 * completeness. Schema version and report id are repeated once in a short
 * identity line. The stored document stays available behind "Show raw JSON".
 *
 * Analyzer strings are untrusted. Every string is a React text node.
 */

import { useId, useState, type ReactNode } from "react";
import { StatusPill } from "../../shared/components/status-pill";
import { formatBytes, formatUtcTimestamp } from "../../shared/format";
import type { StatusPresentation } from "../../shared/status";
import {
  prettyReportJson,
  parseRichReport,
  type CompletenessView,
  type ContextView,
  type EvidenceView,
  type ExceptionAccessView,
  type ExceptionView,
  type FaultInstructionView,
  type FrameView,
  type HypothesisView,
  type MechanismView,
  type ModuleView,
  type PdbView,
  type ProvenanceView,
  type RichReportDocument,
  type RootCauseView,
  type StackView,
  type SymbolsView,
} from "./rich-report-document";

const REGISTER_ORDER = [
  "rax",
  "rbx",
  "rcx",
  "rdx",
  "rsi",
  "rdi",
  "rbp",
  "rsp",
  "rip",
  "r8",
  "r9",
  "r10",
  "r11",
  "r12",
  "r13",
  "r14",
  "r15",
  "eflags",
] as const;

function capturePresentation(status: string): StatusPresentation {
  switch (status) {
    case "present":
      return { tone: "good", label: "Present" };
    case "partial":
      return { tone: "warn", label: "Partial" };
    case "absent":
      return { tone: "muted", label: "Absent" };
    case "unavailable":
      return { tone: "muted", label: "Unavailable" };
    case "failed":
      return { tone: "bad", label: "Failed" };
    case "timedOut":
      return { tone: "warn", label: "Timed out" };
    case "truncated":
      return { tone: "warn", label: "Truncated" };
    default:
      return { tone: "muted", label: status };
  }
}

function symbolPresentation(quality: string): StatusPresentation {
  switch (quality) {
    case "matched":
      return { tone: "good", label: "Matched" };
    case "exportsOnly":
      return { tone: "info", label: "Exports only" };
    case "missing":
      return { tone: "bad", label: "Missing" };
    case "mismatched":
      return { tone: "bad", label: "Mismatched" };
    case "unverified":
      return { tone: "warn", label: "Unverified" };
    default:
      return { tone: "muted", label: quality };
  }
}

function mechanismPresentation(status: string): StatusPresentation {
  switch (status) {
    case "confirmed":
      return { tone: "good", label: "Confirmed" };
    case "hypothesis":
      return { tone: "warn", label: "Hypothesis" };
    case "unknown":
      return { tone: "muted", label: "Unknown" };
    default:
      return { tone: "muted", label: status };
  }
}

function contextSourceLabel(source: string): string {
  switch (source) {
    case "exception":
      return "Exception context";
    case "initial":
      return "Initial context";
    case "otherThread":
      return "Other thread";
    case "unavailable":
      return "Unavailable";
    default:
      return source;
  }
}

function unwindLabel(unwind: string): string {
  switch (unwind) {
    case "reported":
      return "Unwind reported";
    case "unreliable":
      return "Unwind unreliable";
    case "unknown":
      return "Unwind unknown";
    default:
      return unwind;
  }
}

function accessLabel(operation: string): string {
  switch (operation) {
    case "read":
      return "Read";
    case "write":
      return "Write";
    case "execute":
      return "Execute";
    case "unknown":
      return "Unknown access";
    default:
      return operation;
  }
}

function pointerWidthLabel(width: number): string {
  if (width === 32 || width === 64) return `${width}-bit`;
  return String(width);
}

function hexToBigInt(value: string): bigint | null {
  if (!/^0x[0-9a-fA-F]+$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function timestampAnnotation(value: string): string | null {
  const seconds = hexToBigInt(value);
  // PE timestamps are Unix seconds. Stay inside a plausible build-time range
  // so an ordinary address is not presented as a date.
  if (seconds === null || seconds < 788918400n || seconds > 4102444800n) return null;
  if (seconds > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return formatUtcTimestamp(new Date(Number(seconds) * 1000).toISOString());
}

function orderedRegisters(registers: Readonly<Record<string, string>>): readonly (readonly [string, string])[] {
  const rank = (name: string): number => {
    const index = REGISTER_ORDER.indexOf(name.toLowerCase() as (typeof REGISTER_ORDER)[number]);
    return index === -1 ? REGISTER_ORDER.length : index;
  };
  return Object.entries(registers).sort(
    (left, right) => rank(left[0]) - rank(right[0]) || left[0].localeCompare(right[0]),
  );
}

function frameSymbol(frame: FrameView): string | null {
  if (frame.module !== null && frame.functionName !== null) {
    const base = `${frame.module}!${frame.functionName}`;
    return frame.displacement !== null ? `${base}+${frame.displacement}` : base;
  }
  if (frame.module !== null) {
    const offset = frame.moduleRva ?? frame.displacement;
    return offset !== null ? `${frame.module}+${offset}` : frame.module;
  }
  if (frame.functionName !== null) {
    return frame.displacement !== null ? `${frame.functionName}+${frame.displacement}` : frame.functionName;
  }
  return frame.instructionPointer;
}

function frameSource(frame: FrameView): string | null {
  if (frame.sourceFile !== null && frame.sourceLine !== null) return `${frame.sourceFile}:${frame.sourceLine}`;
  return frame.sourceFile;
}

function sortedFrames(frames: readonly FrameView[]): readonly FrameView[] {
  return [...frames].sort((left, right) => {
    if (left.index === null && right.index === null) return 0;
    if (left.index === null) return 1;
    if (right.index === null) return -1;
    return left.index - right.index;
  });
}

function Mono({ value }: { readonly value: string }): ReactNode {
  return <code className="mono">{value}</code>;
}

function HexSize({ value }: { readonly value: string }): ReactNode {
  const parsed = hexToBigInt(value);
  return (
    <>
      <Mono value={value} />
      {parsed !== null && <span className="analysis-rich-annot"> · {formatBytes(parsed)}</span>}
    </>
  );
}

function HexTimestamp({ value }: { readonly value: string }): ReactNode {
  const annotation = timestampAnnotation(value);
  return (
    <>
      <Mono value={value} />
      {annotation !== null && <span className="analysis-rich-annot"> · {annotation}</span>}
    </>
  );
}

function FactTable({ rows }: { readonly rows: readonly (readonly [string, ReactNode])[] }): ReactNode {
  const visible = rows.filter((row) => row[1] !== null && row[1] !== undefined && row[1] !== "");
  if (visible.length === 0) return null;
  return (
    <div className="table-responsive">
      <table className="table">
        <tbody>
          {visible.map(([label, value]) => (
            <tr key={label}>
              <td className="cell-strong">{label}</td>
              <td className="analysis-text">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BulletList({ label, items }: { readonly label: string; readonly items: readonly string[] }): ReactNode {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="analysis-rich-label">{label}</p>
      <ul className="analysis-rich-list">
        {items.map((item, index) => (
          <li key={`${label}-${index}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function EvidenceRefs({ ids }: { readonly ids: readonly string[] }): ReactNode {
  if (ids.length === 0) return null;
  return (
    <p className="analysis-rich-refs">
      Evidence{" "}
      {ids.map((id, index) => (
        <span key={`${id}-${index}`}>
          {index > 0 ? " " : null}
          <code className="mono">{id}</code>
        </span>
      ))}
    </p>
  );
}

function Section({
  title,
  extra = null,
  children,
}: {
  readonly title: string;
  readonly extra?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section className="analysis-rich-section">
      <div className="analysis-rich-section-head">
        <h4>{title}</h4>
        {extra}
      </div>
      {children}
    </section>
  );
}

function presentText(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}

function ProvenanceSection({ provenance }: { readonly provenance: ProvenanceView | null }): ReactNode {
  if (provenance === null) return null;
  const pointerWidth = provenance.pointerWidth === null ? null : pointerWidthLabel(provenance.pointerWidth);
  const process = presentText(provenance.processId);
  const rows = [
    presentText(provenance.provider),
    presentText(provenance.debuggerVersion),
    presentText(provenance.architecture),
    pointerWidth,
    process,
    presentText(provenance.model),
    presentText(provenance.analysisRevision),
  ];
  if (rows.every((row) => row === null)) return null;
  return (
    <Section title="Provenance">
      <FactTable
        rows={[
          ["Provider", presentText(provenance.provider)],
          ["Debugger", presentText(provenance.debuggerVersion)],
          ["Architecture", presentText(provenance.architecture)],
          ["Pointer width", pointerWidth],
          ["Process", process === null ? null : <Mono value={process} />],
          ["Model", presentText(provenance.model)],
          ["Analysis revision", presentText(provenance.analysisRevision)],
        ]}
      />
    </Section>
  );
}

function AccessValue({ access }: { readonly access: ExceptionAccessView }): ReactNode {
  const operation = access.operation === null ? null : accessLabel(access.operation);
  if (operation === null && access.address === null) return null;
  if (access.address === null) return operation;
  if (operation === null) {
    return (
      <>
        at <Mono value={access.address} />
      </>
    );
  }
  return (
    <>
      {operation} at <Mono value={access.address} />
    </>
  );
}

function accessNode(access: ExceptionAccessView | null): ReactNode {
  if (access === null || (access.operation === null && access.address === null)) return null;
  return <AccessValue access={access} />;
}

function ExceptionSection({ exception }: { readonly exception: ExceptionView | null }): ReactNode {
  if (exception === null) return null;
  const parameterLabel =
    exception.parameterCount === null ? "Parameters" : `Parameters (${exception.parameterCount})`;
  const parameters =
    exception.parameters.length === 0
      ? null
      : exception.parameters.map((value, index) => (
          <span key={`${value}-${index}`}>
            {index > 0 ? " " : null}
            <Mono value={value} />
          </span>
        ));
  const underlying = exception.access?.underlyingStatus ?? null;
  const hasDetails =
    presentText(exception.address) !== null ||
    presentText(exception.flags) !== null ||
    presentText(exception.recordPointer) !== null ||
    parameters !== null ||
    exception.parameterCount !== null ||
    accessNode(exception.access) !== null ||
    presentText(underlying) !== null ||
    exception.evidenceRefs.length > 0 ||
    presentText(exception.status) !== null;
  if (!hasDetails) return null;
  const status = presentText(exception.status);
  return (
    <Section
      title="Exception"
      {...(status === null ? {} : { extra: <StatusPill {...capturePresentation(status)} /> })}
    >
      <FactTable
        rows={[
          ["Address", presentText(exception.address) === null ? null : <Mono value={exception.address as string} />],
          ["Flags", presentText(exception.flags) === null ? null : <Mono value={exception.flags as string} />],
          [
            "Record",
            presentText(exception.recordPointer) === null ? null : <Mono value={exception.recordPointer as string} />,
          ],
          [parameterLabel, parameters],
          ["Access", accessNode(exception.access)],
          ["Underlying status", presentText(underlying) === null ? null : <Mono value={underlying as string} />],
        ]}
      />
      <EvidenceRefs ids={exception.evidenceRefs} />
    </Section>
  );
}

function FaultBlock({ instruction }: { readonly instruction: FaultInstructionView | null }): ReactNode {
  if (instruction === null) {
    return <p className="analysis-rich-notice">No faulting instruction recorded.</p>;
  }
  const table = (
    <FactTable
      rows={[
        ["Instruction address", instruction.address === null ? null : <Mono value={instruction.address} />],
        ["Bytes", instruction.bytes === null ? null : <Mono value={instruction.bytes} />],
        [
          "Effective address",
          instruction.effectiveAddress === null ? null : <Mono value={instruction.effectiveAddress} />,
        ],
      ]}
    />
  );
  return (
    <div className="analysis-rich-block">
      {instruction.disassembly !== null && instruction.disassembly !== "" && (
        <pre className="analysis-pre">{instruction.disassembly}</pre>
      )}
      {table}
      <EvidenceRefs ids={instruction.evidenceRefs} />
    </div>
  );
}

function ContextSection({ context }: { readonly context: ContextView | null }): ReactNode {
  if (context === null) return null;
  const registers = orderedRegisters(context.registers);
  return (
    <Section title="Fault context">
      <FactTable
        rows={[
          ["Source", context.source === null ? null : contextSourceLabel(context.source)],
          ["Thread", context.threadId === null ? null : <Mono value={context.threadId} />],
        ]}
      />
      <FaultBlock instruction={context.faultInstruction} />
      {registers.length === 0 ? (
        <p className="analysis-rich-notice">No registers recorded.</p>
      ) : (
        <div className="analysis-register-grid">
          {registers.map(([name, value]) => (
            <div className="analysis-register" key={name}>
              <span className="analysis-register-name">{name}</span>
              <span>{value}</span>
            </div>
          ))}
        </div>
      )}
      <EvidenceRefs ids={context.evidenceRefs} />
    </Section>
  );
}

function PointerLines({ frame }: { readonly frame: FrameView }): ReactNode {
  const candidates: readonly (readonly [string, string | null])[] = [
    ["IP", frame.instructionPointer],
    ["SP", frame.stackPointer],
    ["FP", frame.framePointer],
    ["Ret", frame.returnAddress],
    ["RVA", frame.moduleRva],
  ];
  const lines = candidates.filter((line): line is readonly [string, string] => line[1] !== null);
  if (lines.length === 0) return <span className="analysis-rich-meta">Not recorded</span>;
  return lines.map(([label, value]) => (
    <span className="analysis-pointer-line" key={label}>
      <span className="analysis-rich-annot">{label} </span>
      <Mono value={value} />
    </span>
  ));
}

function StackSection({ stack }: { readonly stack: StackView | null }): ReactNode {
  if (stack === null) return null;
  const frames = sortedFrames(stack.frames);
  return (
    <Section
      title="Stack"
      {...(presentText(stack.status) === null
        ? {}
        : { extra: <StatusPill {...capturePresentation(stack.status as string)} /> })}
    >
      {stack.threadId !== null && (
        <p className="analysis-rich-meta">
          Thread <Mono value={stack.threadId} />
        </p>
      )}
      <BulletList label="Limitations" items={stack.limitations} />
      {frames.length === 0 ? (
        <p className="analysis-rich-notice">No stack frames recorded.</p>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Frame</th>
                <th>Source</th>
                <th>Pointers</th>
                <th>Resolution</th>
              </tr>
            </thead>
            <tbody>
              {frames.map((frame, index) => {
                const symbol = frameSymbol(frame);
                const source = frameSource(frame);
                return (
                  <tr key={`${frame.index ?? "frame"}-${index}`}>
                    <td className="cell-strong">{frame.index ?? index}</td>
                    <td className="analysis-text">
                      {symbol === null ? <span className="analysis-rich-meta">Not recorded</span> : symbol}
                      <EvidenceRefs ids={frame.evidenceRefs} />
                    </td>
                    <td className="analysis-text">
                      {source === null ? <span className="analysis-rich-meta">Not recorded</span> : source}
                    </td>
                    <td>
                      <PointerLines frame={frame} />
                    </td>
                    <td>
                      {frame.resolution !== null && <StatusPill {...symbolPresentation(frame.resolution)} />}
                      {frame.unwind !== null && <span className="analysis-pointer-line analysis-rich-meta">{unwindLabel(frame.unwind)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function PdbLine({ label, pdb }: { readonly label: string; readonly pdb: PdbView | null }): ReactNode {
  if (pdb === null || (pdb.guid === null && pdb.age === null)) return null;
  return (
    <span className="analysis-pointer-line">
      <span className="analysis-rich-annot">{label} </span>
      {pdb.guid !== null && <Mono value={pdb.guid} />}
      {pdb.age !== null && (
        <span className="analysis-rich-annot">
          {pdb.guid !== null ? " · " : ""}age {pdb.age}
        </span>
      )}
    </span>
  );
}

function ModuleImage({ module }: { readonly module: ModuleView }): ReactNode {
  const lines: ReactNode[] = [];
  if (module.imageBase !== null) {
    lines.push(
      <span className="analysis-pointer-line" key="base">
        <span className="analysis-rich-annot">Base </span>
        <Mono value={module.imageBase} />
      </span>,
    );
  }
  if (module.imageSize !== null) {
    lines.push(
      <span className="analysis-pointer-line" key="size">
        <span className="analysis-rich-annot">Size </span>
        <HexSize value={module.imageSize} />
      </span>,
    );
  }
  if (module.timestamp !== null) {
    lines.push(
      <span className="analysis-pointer-line" key="time">
        <span className="analysis-rich-annot">Timestamp </span>
        <HexTimestamp value={module.timestamp} />
      </span>,
    );
  }
  if (lines.length === 0) return <span className="analysis-rich-meta">Not recorded</span>;
  return lines;
}

function pdbHasContent(pdb: PdbView | null): boolean {
  return pdb !== null && (presentText(pdb.guid) !== null || pdb.age !== null);
}

function ModulePdb({ module }: { readonly module: ModuleView }): ReactNode {
  const hasExpected = pdbHasContent(module.expectedPdb);
  const hasLoaded = pdbHasContent(module.loadedPdb);
  if (presentText(module.pdbPath) === null && !hasExpected && !hasLoaded) {
    return <span className="analysis-rich-meta">No PDB recorded</span>;
  }
  return (
    <>
      {presentText(module.pdbPath) !== null && (
        <span className="analysis-pointer-line analysis-text">{module.pdbPath}</span>
      )}
      {hasExpected && <PdbLine label="Expected" pdb={module.expectedPdb} />}
      {hasLoaded && <PdbLine label="Loaded" pdb={module.loadedPdb} />}
    </>
  );
}

function SymbolsSection({ symbols }: { readonly symbols: SymbolsView | null }): ReactNode {
  if (symbols === null) return null;
  return (
    <Section title="Modules">
      <BulletList label="Limitations" items={symbols.limitations} />
      {symbols.modules.length === 0 ? (
        <p className="analysis-rich-notice">No modules recorded.</p>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead>
              <tr>
                <th>Module</th>
                <th>Image</th>
                <th>PDB</th>
                <th>Quality</th>
              </tr>
            </thead>
            <tbody>
              {symbols.modules.map((module, index) => (
                <tr key={`${module.module ?? "module"}-${index}`}>
                  <td className="analysis-text">
                    <span className="cell-strong">{module.module ?? "Unnamed module"}</span>
                    <EvidenceRefs ids={module.evidenceRefs} />
                  </td>
                  <td>
                    <ModuleImage module={module} />
                  </td>
                  <td>
                    <ModulePdb module={module} />
                  </td>
                  <td>{module.quality === null ? null : <StatusPill {...symbolPresentation(module.quality)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function MechanismBlock({ mechanism }: { readonly mechanism: MechanismView }): ReactNode {
  const description = mechanism.description;
  const hasDescription = description !== null && description !== "";
  const hasStatus = mechanism.status !== null && mechanism.status !== "";
  if (!hasDescription && !hasStatus && mechanism.evidenceRefs.length === 0) return null;
  return (
    <div className="analysis-rich-block">
      {hasStatus && (
        <div className="analysis-rich-section-head">
          <p className="analysis-rich-label">Immediate mechanism</p>
          <StatusPill {...mechanismPresentation(mechanism.status as string)} />
        </div>
      )}
      {hasDescription && <p className="analysis-text">{description}</p>}
      <EvidenceRefs ids={mechanism.evidenceRefs} />
    </div>
  );
}

function HypothesisBlock({ hypothesis, index }: { readonly hypothesis: HypothesisView; readonly index: number }): ReactNode {
  return (
    <article className="analysis-hypothesis">
      <p className="analysis-rich-label">Hypothesis {index + 1}</p>
      {hypothesis.explanation !== null && hypothesis.explanation !== "" && (
        <p className="analysis-text">{hypothesis.explanation}</p>
      )}
      <EvidenceRefs ids={hypothesis.evidenceRefs} />
      <BulletList label="Missing evidence" items={hypothesis.missingEvidence} />
      <BulletList label="Next checks" items={hypothesis.nextChecks} />
    </article>
  );
}

function rootCauseHasBody(root: RootCauseView): boolean {
  const mechanism = root.mechanism;
  const mechanismStatus = mechanism?.status ?? null;
  return (
    presentText(root.conclusion) !== null ||
    root.evidenceRefs.length > 0 ||
    root.hypotheses.length > 0 ||
    root.missingEvidence.length > 0 ||
    root.nextChecks.length > 0 ||
    presentText(root.ruleId) !== null ||
    presentText(mechanism?.description ?? null) !== null ||
    (mechanismStatus !== null && mechanismStatus !== "" && mechanismStatus !== "unknown") ||
    (mechanism?.evidenceRefs.length ?? 0) > 0
  );
}

function RootCauseSection({ rootCause }: { readonly rootCause: RootCauseView | null }): ReactNode {
  if (rootCause === null || !rootCauseHasBody(rootCause)) return null;
  return (
    <Section title="Root cause">
      {rootCause.conclusion !== null && rootCause.conclusion !== "" && (
        <p className="analysis-text">{rootCause.conclusion}</p>
      )}
      {rootCause.mechanism !== null && <MechanismBlock mechanism={rootCause.mechanism} />}
      <EvidenceRefs ids={rootCause.evidenceRefs} />
      <BulletList label="Missing evidence" items={rootCause.missingEvidence} />
      <BulletList label="Next checks" items={rootCause.nextChecks} />
      {rootCause.ruleId !== null && rootCause.ruleId !== "" && (
        <p className="analysis-rich-meta">
          Rule <Mono value={rootCause.ruleId} />
        </p>
      )}
      {rootCause.hypotheses.length > 0 && (
        <div className="analysis-rich-block">
          {rootCause.hypotheses.map((hypothesis, index) => (
            <HypothesisBlock hypothesis={hypothesis} index={index} key={index} />
          ))}
        </div>
      )}
    </Section>
  );
}

function EvidenceItem({ item }: { readonly item: EvidenceView }): ReactNode {
  const title = item.id !== null && item.id !== "" ? item.id : "Evidence";
  return (
    <article className="analysis-evidence">
      <header className="analysis-evidence-header">
        <span className="analysis-evidence-id">{title}</span>
        {item.status !== null && item.status !== "" && <StatusPill {...capturePresentation(item.status)} />}
        {item.truncated === true && <StatusPill tone="warn" label="Excerpt truncated" />}
        {item.command !== null && item.command !== "" && <code className="mono analysis-evidence-command">{item.command}</code>}
      </header>
      {item.error !== null && item.error !== "" && <p className="analysis-rich-error">{item.error}</p>}
      {item.text !== null && item.text !== "" && <pre className="analysis-pre">{item.text}</pre>}
    </article>
  );
}

function EvidenceSection({ evidence }: { readonly evidence: readonly EvidenceView[] | null }): ReactNode {
  if (evidence === null) return null;
  return (
    <Section title="Evidence">
      {evidence.length === 0 ? (
        <p className="analysis-rich-notice">No evidence sections recorded.</p>
      ) : (
        evidence.map((item, index) => <EvidenceItem item={item} key={`${item.id ?? "evidence"}-${index}`} />)
      )}
    </Section>
  );
}

function CompletenessSection({ completeness }: { readonly completeness: CompletenessView | null }): ReactNode {
  if (completeness === null) return null;
  return (
    <Section
      title="Completeness"
      {...(completeness.truncated === null
        ? {}
        : {
            extra: (
              <StatusPill
                tone={completeness.truncated ? "warn" : "good"}
                label={completeness.truncated ? "Truncated" : "Not truncated"}
              />
            ),
          })}
    >
      {completeness.omissions.length === 0 ? (
        <p className="analysis-rich-notice">No omissions recorded.</p>
      ) : (
        <BulletList label="Omissions" items={completeness.omissions} />
      )}
    </Section>
  );
}

function StructuredReport({ document, reportJson }: { readonly document: RichReportDocument; readonly reportJson: string }): ReactNode {
  const titleId = useId();
  const [showRaw, setShowRaw] = useState(false);
  return (
    <div className="analysis-rich">
      <header className="analysis-rich-header">
        <div>
          <h3 id={titleId} className="analysis-rich-title">
            Rich report
          </h3>
          <p className="side-copy">
            Schema {document.schemaVersion}
            {document.reportId !== null && document.reportId !== "" && (
              <>
                {" · "}
                <code className="mono">{document.reportId}</code>
              </>
            )}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          aria-expanded={showRaw}
          onClick={() => setShowRaw((current) => !current)}
        >
          {showRaw ? "Hide raw JSON" : "Show raw JSON"}
        </button>
      </header>
      <div className="analysis-rich-body" aria-labelledby={titleId}>
        <RootCauseSection rootCause={document.rootCause} />
        <ExceptionSection exception={document.exception} />
        <ContextSection context={document.context} />
        <StackSection stack={document.stack} />
        <SymbolsSection symbols={document.symbols} />
        <EvidenceSection evidence={document.evidence} />
        <ProvenanceSection provenance={document.provenance} />
        <CompletenessSection completeness={document.completeness} />
      </div>
      {showRaw && (
        <pre className="analysis-pre" aria-label="Raw report JSON">
          {prettyReportJson(reportJson)}
        </pre>
      )}
    </div>
  );
}

export function RichReportView({ reportJson }: { readonly reportJson: string }): ReactNode {
  const document = parseRichReport(reportJson);
  if (document === null) {
    return (
      <pre className="analysis-pre" aria-label="Raw report JSON">
        {prettyReportJson(reportJson)}
      </pre>
    );
  }
  return <StructuredReport document={document} reportJson={reportJson} />;
}
