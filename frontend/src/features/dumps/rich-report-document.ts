/**
 * Best-effort read of a DumpAnalyzer schema-version-2 report.
 *
 * The HTTP decoder already rejects documents that violate the canonical
 * schema. This parser stays defensive so a body the UI cannot structure
 * falls back to raw JSON instead of throwing. It does not re-validate
 * citations, digests, or cause rules — presentation only.
 *
 * Compact card fields (identity, outcome, summary, and the v2 fact keys)
 * are intentionally not part of the view model. The raw document still
 * carries them.
 */

export interface PdbView {
  readonly guid: string | null;
  readonly age: number | null;
}

export interface EvidenceView {
  readonly id: string | null;
  readonly command: string | null;
  readonly status: string | null;
  readonly text: string | null;
  readonly truncated: boolean | null;
  readonly error: string | null;
}

export interface ExceptionAccessView {
  readonly operation: string | null;
  readonly address: string | null;
  readonly underlyingStatus: string | null;
}

export interface ExceptionView {
  readonly status: string | null;
  readonly flags: string | null;
  readonly address: string | null;
  readonly recordPointer: string | null;
  readonly parameterCount: number | null;
  readonly parameters: readonly string[];
  readonly access: ExceptionAccessView | null;
  readonly evidenceRefs: readonly string[];
}

export interface FaultInstructionView {
  readonly address: string | null;
  readonly bytes: string | null;
  readonly disassembly: string | null;
  readonly effectiveAddress: string | null;
  readonly evidenceRefs: readonly string[];
}

export interface ContextView {
  readonly source: string | null;
  readonly threadId: string | null;
  readonly registers: Readonly<Record<string, string>>;
  readonly faultInstruction: FaultInstructionView | null;
  readonly evidenceRefs: readonly string[];
}

export interface FrameView {
  readonly index: number | null;
  readonly instructionPointer: string | null;
  readonly stackPointer: string | null;
  readonly framePointer: string | null;
  readonly returnAddress: string | null;
  readonly module: string | null;
  readonly moduleRva: string | null;
  readonly functionName: string | null;
  readonly displacement: string | null;
  readonly sourceFile: string | null;
  readonly sourceLine: number | null;
  readonly resolution: string | null;
  readonly unwind: string | null;
  readonly evidenceRefs: readonly string[];
}

export interface StackView {
  readonly threadId: string | null;
  readonly status: string | null;
  readonly frames: readonly FrameView[];
  readonly limitations: readonly string[];
}

export interface ModuleView {
  readonly module: string | null;
  readonly imageBase: string | null;
  readonly imageSize: string | null;
  readonly timestamp: string | null;
  readonly expectedPdb: PdbView | null;
  readonly loadedPdb: PdbView | null;
  readonly pdbPath: string | null;
  readonly quality: string | null;
  readonly evidenceRefs: readonly string[];
}

export interface SymbolsView {
  readonly modules: readonly ModuleView[];
  readonly limitations: readonly string[];
}

export interface MechanismView {
  readonly status: string | null;
  readonly description: string | null;
  readonly evidenceRefs: readonly string[];
}

export interface HypothesisView {
  readonly explanation: string | null;
  readonly evidenceRefs: readonly string[];
  readonly missingEvidence: readonly string[];
  readonly nextChecks: readonly string[];
}

export interface RootCauseView {
  readonly mechanism: MechanismView | null;
  readonly conclusion: string | null;
  readonly evidenceRefs: readonly string[];
  readonly hypotheses: readonly HypothesisView[];
  readonly missingEvidence: readonly string[];
  readonly nextChecks: readonly string[];
  readonly ruleId: string | null;
}

export interface ProvenanceView {
  readonly provider: string | null;
  readonly debuggerVersion: string | null;
  readonly architecture: string | null;
  readonly pointerWidth: number | null;
  readonly processId: string | null;
  readonly model: string | null;
  readonly analysisRevision: string | null;
}

export interface CompletenessView {
  readonly omissions: readonly string[];
  readonly truncated: boolean | null;
}

export interface RichReportDocument {
  readonly schemaVersion: 2;
  readonly reportId: string | null;
  readonly provenance: ProvenanceView | null;
  readonly exception: ExceptionView | null;
  readonly context: ContextView | null;
  readonly stack: StackView | null;
  readonly symbols: SymbolsView | null;
  readonly rootCause: RootCauseView | null;
  readonly evidence: readonly EvidenceView[] | null;
  readonly completeness: CompletenessView | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asStringList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function readPdb(value: unknown): PdbView | null {
  if (!isRecord(value)) return null;
  return { guid: asString(value.guid), age: asNumber(value.age) };
}

function readEvidence(value: unknown): readonly EvidenceView[] | null {
  if (!Array.isArray(value)) return null;
  const items: EvidenceView[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    items.push({
      id: asString(raw.id),
      command: asString(raw.command),
      status: asString(raw.status),
      text: asString(raw.text),
      truncated: asBoolean(raw.truncated),
      error: asString(raw.error),
    });
  }
  return items;
}

function readAccess(value: unknown): ExceptionAccessView | null {
  if (!isRecord(value)) return null;
  return {
    operation: asString(value.operation),
    address: asString(value.address),
    underlyingStatus: asString(value.underlyingStatus),
  };
}

function readException(value: unknown): ExceptionView | null {
  if (!isRecord(value)) return null;
  return {
    status: asString(value.status),
    flags: asString(value.flags),
    address: asString(value.address),
    recordPointer: asString(value.recordPointer),
    parameterCount: asNumber(value.parameterCount),
    parameters: asStringList(value.parameters),
    access: readAccess(value.access),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readFaultInstruction(value: unknown): FaultInstructionView | null {
  if (!isRecord(value)) return null;
  return {
    address: asString(value.address),
    bytes: asString(value.bytes),
    disassembly: asString(value.disassembly),
    effectiveAddress: asString(value.effectiveAddress),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readRegisters(value: unknown): Readonly<Record<string, string>> {
  if (!isRecord(value)) return {};
  const registers: Record<string, string> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry === "string") registers[name] = entry;
  }
  return registers;
}

function readContext(value: unknown): ContextView | null {
  if (!isRecord(value)) return null;
  return {
    source: asString(value.source),
    threadId: asString(value.threadId),
    registers: readRegisters(value.registers),
    faultInstruction: readFaultInstruction(value.faultInstruction),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readFrame(value: unknown): FrameView | null {
  if (!isRecord(value)) return null;
  return {
    index: asNumber(value.index),
    instructionPointer: asString(value.instructionPointer),
    stackPointer: asString(value.stackPointer),
    framePointer: asString(value.framePointer),
    returnAddress: asString(value.returnAddress),
    module: asString(value.module),
    moduleRva: asString(value.moduleRva),
    functionName: asString(value.function),
    displacement: asString(value.displacement),
    sourceFile: asString(value.sourceFile),
    sourceLine: asNumber(value.sourceLine),
    resolution: asString(value.resolution),
    unwind: asString(value.unwind),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readStack(value: unknown): StackView | null {
  if (!isRecord(value)) return null;
  const frames: FrameView[] = [];
  if (Array.isArray(value.frames)) {
    for (const raw of value.frames) {
      const frame = readFrame(raw);
      if (frame !== null) frames.push(frame);
    }
  }
  return {
    threadId: asString(value.threadId),
    status: asString(value.status),
    frames,
    limitations: asStringList(value.limitations),
  };
}

function readModule(value: unknown): ModuleView | null {
  if (!isRecord(value)) return null;
  return {
    module: asString(value.module),
    imageBase: asString(value.imageBase),
    imageSize: asString(value.imageSize),
    timestamp: asString(value.timestamp),
    expectedPdb: readPdb(value.expectedPdb),
    loadedPdb: readPdb(value.loadedPdb),
    pdbPath: asString(value.pdbPath),
    quality: asString(value.quality),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readSymbols(value: unknown): SymbolsView | null {
  if (!isRecord(value)) return null;
  const modules: ModuleView[] = [];
  if (Array.isArray(value.modules)) {
    for (const raw of value.modules) {
      const module = readModule(raw);
      if (module !== null) modules.push(module);
    }
  }
  return { modules, limitations: asStringList(value.limitations) };
}

function readMechanism(value: unknown): MechanismView | null {
  if (!isRecord(value)) return null;
  return {
    status: asString(value.status),
    description: asString(value.description),
    evidenceRefs: asStringList(value.evidenceRefs),
  };
}

function readHypothesis(value: unknown): HypothesisView | null {
  if (!isRecord(value)) return null;
  return {
    explanation: asString(value.explanation),
    evidenceRefs: asStringList(value.evidenceRefs),
    missingEvidence: asStringList(value.missingEvidence),
    nextChecks: asStringList(value.nextChecks),
  };
}

function readRootCause(value: unknown): RootCauseView | null {
  if (!isRecord(value)) return null;
  const hypotheses: HypothesisView[] = [];
  if (Array.isArray(value.hypotheses)) {
    for (const raw of value.hypotheses) {
      const hypothesis = readHypothesis(raw);
      if (hypothesis !== null) hypotheses.push(hypothesis);
    }
  }
  return {
    mechanism: readMechanism(value.mechanism),
    conclusion: asString(value.conclusion),
    evidenceRefs: asStringList(value.evidenceRefs),
    hypotheses,
    missingEvidence: asStringList(value.missingEvidence),
    nextChecks: asStringList(value.nextChecks),
    ruleId: asString(value.ruleId),
  };
}

function readProvenance(value: unknown): ProvenanceView | null {
  if (!isRecord(value)) return null;
  return {
    provider: asString(value.provider),
    debuggerVersion: asString(value.debuggerVersion),
    architecture: asString(value.architecture),
    pointerWidth: asNumber(value.pointerWidth),
    processId: asString(value.processId),
    model: asString(value.model),
    analysisRevision: asString(value.analysisRevision),
  };
}

function readCompleteness(value: unknown): CompletenessView | null {
  if (!isRecord(value)) return null;
  return { omissions: asStringList(value.omissions), truncated: asBoolean(value.truncated) };
}

function hasStructuredSection(document: RichReportDocument): boolean {
  return (
    document.provenance !== null ||
    document.exception !== null ||
    document.context !== null ||
    document.stack !== null ||
    document.symbols !== null ||
    document.rootCause !== null ||
    document.evidence !== null ||
    document.completeness !== null
  );
}

/** Parse `reportJson` into the sections the rich-report view can lay out. */
export function parseRichReport(reportJson: string): RichReportDocument | null {
  let value: unknown;
  try {
    value = JSON.parse(reportJson) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value) || value.schemaVersion !== 2) return null;
  const document: RichReportDocument = {
    schemaVersion: 2,
    reportId: asString(value.reportId),
    provenance: readProvenance(value.provenance),
    exception: readException(value.exception),
    context: readContext(value.context),
    stack: readStack(value.stack),
    symbols: readSymbols(value.symbols),
    rootCause: readRootCause(value.rootCause),
    evidence: readEvidence(value.evidence),
    completeness: readCompleteness(value.completeness),
  };
  return hasStructuredSection(document) ? document : null;
}

/** Pretty-print stored report JSON. Unparseable text is returned unchanged. */
export function prettyReportJson(reportJson: string): string {
  try {
    return JSON.stringify(JSON.parse(reportJson) as unknown, null, 2);
  } catch {
    return reportJson;
  }
}
