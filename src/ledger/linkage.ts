/**
 * Builds the dump-to-PDB identity index and linkage status from stored
 * inspection facts (docs/lru-retention/lru-retention-proposal.md).
 *
 * A present RSDS identity becomes an index edge. An absent CodeView record
 * supplies no store key. A parse failure that could conceal an identity keeps
 * the dump's linkage `uncertain` and blocks automatic PDB archive. Facts
 * written before `cvRecord` was recorded are treated as uncertain whenever a
 * module lacks a debug identity, because the two cases cannot be distinguished.
 */

import type { DumpLinkageStatus } from "../domain/retention.js";

export interface PdbReference {
  readonly debugFile: string;
  readonly debugId: string;
}

export interface LinkageAssessment {
  readonly status: DumpLinkageStatus;
  readonly detail: string | null;
  readonly refs: readonly PdbReference[];
}

interface ModuleFactView {
  readonly debugFile?: unknown;
  readonly debugId?: unknown;
  readonly cvRecord?: unknown;
}

function asModules(facts: Readonly<Record<string, unknown>> | null): readonly ModuleFactView[] | null {
  if (facts === null) return null;
  const modules = facts.modules;
  if (modules === undefined) return null;
  if (!Array.isArray(modules)) return null;
  return modules as ModuleFactView[];
}

function usableIdentity(file: unknown, id: unknown): PdbReference | null {
  if (typeof file !== "string" || file.length === 0 || file.length > 255) return null;
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return null;
  return { debugFile: file, debugId: id };
}

/**
 * Assesses linkage for a dump whose inspection already succeeded and stored
 * facts. Rejected or unreadable inspections should be recorded as `uncertain`
 * by the caller without going through this helper.
 */
export function assessInspectionLinkage(facts: Readonly<Record<string, unknown>> | null): LinkageAssessment {
  const modules = asModules(facts);
  if (modules === null) {
    return { status: "unindexed", detail: "inspection facts do not carry a module list", refs: [] };
  }
  const refs: PdbReference[] = [];
  const seen = new Set<string>();
  let uncertain = 0;
  let absent = 0;
  for (const module of modules) {
    const identity = usableIdentity(module.debugFile, module.debugId);
    if (identity !== null) {
      const key = `${identity.debugFile}\0${identity.debugId}`;
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(identity);
      }
      continue;
    }
    if (module.cvRecord === "absent") {
      absent += 1;
      continue;
    }
    uncertain += 1;
  }
  if (uncertain > 0) {
    return {
      status: "uncertain",
      detail: `${uncertain} module(s) have unverified or unreadable CodeView linkage`,
      refs,
    };
  }
  if (refs.length === 0) {
    return { status: "no_identity", detail: absent > 0 ? "inspected modules have no CodeView identity" : "inspected dump has no resolvable PDB identities", refs };
  }
  return { status: "ready", detail: null, refs };
}
