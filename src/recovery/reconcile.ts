import type { DumpId, SymbolArtifactId } from "../domain/ids.js";
import type { DumpLedgerEngine } from "../engine/dump-ledger-engine.js";
import type { TransitionReceipt } from "../engine/projection.js";
import type { SymbolVault, Vault } from "../vault/vault.js";
export interface ReconciliationAction { readonly dumpId?: DumpId; readonly artifactId?: SymbolArtifactId; readonly outcome: "available"|"rejected"|"deleted"|"archived"|"transfer-failed"|"orphan-removed"|"integrity-alarm"; readonly detail: string }
export interface ReconciliationReport { readonly actions: readonly ReconciliationAction[] }
export interface ReconciliationOptions { readonly nowMs?: number; readonly orphanGraceMs?: number }
function requireSuccess(receipt: TransitionReceipt): void { if(!receipt.ok) throw new Error(`reconciliation ${receipt.action} failed: ${receipt.error.code}`); }
function inspectQuarantined(engine:DumpLedgerEngine,dumpId:DumpId):"available"|"rejected" { const accepted=engine.executeInteractive({type:"AcceptDump",dumpId}, {kind:"system"}); if(accepted.ok)return "available"; if(accepted.error.code!=="inspection_outcome_mismatch")requireSuccess(accepted); requireSuccess(engine.executeInteractive({type:"RejectDump",dumpId}, {kind:"system"})); return "rejected"; }
export function reconcile(engine:DumpLedgerEngine,vault:Vault,options:ReconciliationOptions={}):ReconciliationReport {
  const actions:ReconciliationAction[]=[]; const initial=engine.snapshot(); const known=new Set(initial.dumps.map(d=>d.dumpId)); const nowMs=options.nowMs??Date.now(); const grace=options.orphanGraceMs??3600000;
  engine.backfillLinkage();
  for(const orphan of vault.listStagingIds()) if(!known.has(orphan)){const modified=vault.stagingModifiedAt(orphan);if(modified!==null&&nowMs-modified>=grace){vault.removeStaging(orphan);actions.push({dumpId:orphan,outcome:"orphan-removed",detail:"removed aged unreferenced startup staging object"});}}
  for(const dump of initial.dumps){const presence=vault.inspectPresence(dump.dumpId);switch(dump.phase){
    case "receiving": vault.removeStaging(dump.dumpId);requireSuccess(engine.executeInteractive({type:"FailUpload",dumpId:dump.dumpId}, {kind:"system"}));actions.push({dumpId:dump.dumpId,outcome:"transfer-failed",detail:"interrupted receiving upload was rejected"});break;
    case "sealed": {
      if(presence.staging===presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"sealed dump does not have exactly one recoverable object"});break;}
      if(dump.blobState==="staging")requireSuccess(engine.executeInteractive({type:"PromoteObject",dumpId:dump.dumpId}, {kind:"system"}));
      else if(dump.blobState!=="vault"||!presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"sealed ledger and vault blob states disagree"});break;}
      requireSuccess(engine.executeInteractive({type:"MarkQuarantined",dumpId:dump.dumpId}, {kind:"system"}));const outcome=inspectQuarantined(engine,dump.dumpId);actions.push({dumpId:dump.dumpId,outcome,detail:"resumed sealed dump promotion and inspection"});break;
    }
    case "quarantined": {if(!presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"quarantined dump has no vault object"});break;}const outcome=inspectQuarantined(engine,dump.dumpId);actions.push({dumpId:dump.dumpId,outcome,detail:"repeated idempotent inspection"});break;}
    case "available": if(!presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"available dump is missing vault bytes; live serving is suppressed"});}break;
    case "rejected": if(presence.staging){vault.removeStaging(dump.dumpId);actions.push({dumpId:dump.dumpId,outcome:"rejected",detail:"removed rejected staging residue"});}break;
    case "archiving": {
      if(!presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"archiving dump is missing vault bytes; archive was not completed"});break;}
      const finished=engine.executeInteractive({type:"FinishArchive",dumpId:dump.dumpId}, {kind:"system"});
      if(!finished.ok){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:`interrupted archive could not be finished: ${finished.error.code}`});break;}
      actions.push({dumpId:dump.dumpId,outcome:"archived",detail:"finished interrupted archive"});
      break;
    }
    case "archived": if(!presence.vault){actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"archived dump is missing vault bytes"}); } break;
    case "deleting": requireSuccess(engine.executeInteractive({type:"FinishPurge",dumpId:dump.dumpId}, {kind:"system"}));actions.push({dumpId:dump.dumpId,outcome:"deleted",detail:"finished interrupted purge"});break;
    case "deleted": if(presence.staging||presence.vault){vault.remove(dump.dumpId);actions.push({dumpId:dump.dumpId,outcome:"integrity-alarm",detail:"removed bytes found after tombstone"});}break;
  }}
  const symbolVault = vault as Partial<SymbolVault>;
  if (typeof symbolVault.symbolPresence === "function" && typeof symbolVault.openSymbol === "function") {
    for (const artifact of engine.listSymbolArtifacts()) {
      const presence = symbolVault.symbolPresence(artifact.artifactId);
      if (artifact.servingState === "archiving") {
        if (!presence.vault) { actions.push({artifactId:artifact.artifactId,outcome:"integrity-alarm",detail:"archiving symbol is missing vault bytes; archive was not completed"}); continue; }
        const finished=engine.executeInteractive({type:"FinishSymbolArchive",artifactId:artifact.artifactId}, {kind:"system"});
        if(!finished.ok){actions.push({artifactId:artifact.artifactId,outcome:"integrity-alarm",detail:`interrupted symbol archive could not be finished: ${finished.error.code}`});continue;}
        const current=engine.findSymbolArtifactById(artifact.artifactId);
        actions.push({artifactId:artifact.artifactId,outcome: current?.servingState==="live" ? "available" : "archived",detail: current?.servingState==="live" ? "cancelled interrupted symbol archive after a new protection" : "finished interrupted symbol archive"});
        continue;
      }
      if (artifact.servingState === "live" && !presence.vault) {
        actions.push({artifactId:artifact.artifactId,outcome:"integrity-alarm",detail:"live symbol is missing vault bytes; live serving is suppressed"});
      }
      if (artifact.servingState === "archived" && !presence.vault) {
        actions.push({artifactId:artifact.artifactId,outcome:"integrity-alarm",detail:"archived symbol is missing vault bytes"});
      }
    }
  }
  return {actions};
}
