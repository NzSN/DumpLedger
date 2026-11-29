import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parseAnalyzerTokenHash } from "./auth/analyzer-token.js";
import { parseIngestTokenHash } from "./auth/ingest-token.js";
import { parseWebhookAdminTokenHash } from "./auth/webhook-admin-token.js";
import { initializeIdentity, pruneSecurityEvents, securityEventRetentionDays } from "./auth/bootstrap.js";
import { createDumpLedgerEngine } from "./engine/dump-ledger-engine.js";
import { EngineHttpApplication } from "./http/application.js";
import { PeriodicRuntimeJob } from "./http/runtime-jobs.js";
import { buildHttpServer } from "./http/server.js";
import { buildSymbolsListener } from "./http/symbols-listener.js";
import { symbolsListenerConfig, trustedProxyAddresses } from "./http/listener-config.js";
import { DEFAULT_UPLOAD_TIMEOUTS, validateUploadTimeouts } from "./intake/bounded-pipeline.js";
import { createVaultMinidumpInspectionPort } from "./inspection/index.js";
import { EngineUploadLifecycle, EngineUploadPostProcessor, VaultUploadSink } from "./intake/intake-facade.js";
import { PostProcessingQueue } from "./intake/post-processing-queue.js";
import { retentionSettingsFromEnvironment } from "./domain/retention.js";
import { reconcile } from "./recovery/reconcile.js";
import { runRetention } from "./recovery/retention.js";
import { TransferManager } from "./transfer/manager.js";
import { FilesystemVault } from "./vault/filesystem-vault.js";
import { WebhookDispatcher } from "./webhooks/dispatcher.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required`);
  return value;
}

function grantKey(): Buffer {
  const encoded = requiredEnvironment("DUMP_LEDGER_GRANT_KEY");
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error("DUMP_LEDGER_GRANT_KEY must be unpadded base64url");
  const key = Buffer.from(encoded, "base64url");
  if (key.toString("base64url") !== encoded) throw new Error("DUMP_LEDGER_GRANT_KEY must use canonical base64url encoding");
  if (key.byteLength < 32) throw new Error("DUMP_LEDGER_GRANT_KEY must decode to at least 32 bytes");
  return key;
}

function positiveIntegerEnvironment(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? String(fallback));
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

export async function main(): Promise<void> {
  const dataRoot = resolve(process.env.DUMP_LEDGER_DATA_DIR ?? "data");
  const configuredGrantKey = grantKey();
  const legacyPasswordHash = process.env.DUMP_LEDGER_OPERATOR_PASSWORD_HASH;
  const securityRetentionDays = securityEventRetentionDays(process.env.DUMP_LEDGER_SECURITY_EVENT_RETENTION_DAYS);
  // Optional CI symbol-ingest token (docs/security-model.md): unset or empty
  // disables token auth entirely; a malformed digest fails boot fast.
  const ingestTokenHash = parseIngestTokenHash(process.env.DUMP_LEDGER_INGEST_TOKEN_HASH);
  // Optional analyzer read token (docs/analyzer-integration-design.md,
  // "Analyzer tokens"): unset or empty disables the bearer path entirely; a
  // malformed digest fails boot fast, exactly like the ingest token above.
  const analyzerTokenHash = parseAnalyzerTokenHash(process.env.DUMP_LEDGER_ANALYZER_TOKEN_HASH);
  // Optional webhook-administration bearer token
  // (docs/webhook-admin-token-design.md, "The credential"): unset or empty
  // disables the bearer path entirely; a malformed digest fails boot fast,
  // exactly like the two tokens above.
  const webhookAdminTokenHash = parseWebhookAdminTokenHash(process.env.DUMP_LEDGER_WEBHOOK_ADMIN_TOKEN_HASH);
  const maxConcurrentUploads = positiveIntegerEnvironment("DUMP_LEDGER_MAX_CONCURRENT_UPLOADS", 2);
  const uploadTimeouts = validateUploadTimeouts({
    idleMs: positiveIntegerEnvironment("DUMP_LEDGER_UPLOAD_IDLE_TIMEOUT_MS", DEFAULT_UPLOAD_TIMEOUTS.idleMs),
    totalMs: positiveIntegerEnvironment("DUMP_LEDGER_UPLOAD_TOTAL_TIMEOUT_MS", DEFAULT_UPLOAD_TIMEOUTS.totalMs),
  });
  const postProcessingCapacity = positiveIntegerEnvironment("DUMP_LEDGER_POST_PROCESSING_QUEUE", 128);
  const postProcessingAttempts = positiveIntegerEnvironment("DUMP_LEDGER_POST_PROCESSING_ATTEMPTS", 5);
  const retentionIntervalMs = positiveIntegerEnvironment("DUMP_LEDGER_RETENTION_INTERVAL_MS", 60_000);
  const retentionBatchSize = positiveIntegerEnvironment("DUMP_LEDGER_RETENTION_BATCH_SIZE", 32);
  const lruSettings = retentionSettingsFromEnvironment(process.env);
  // Webhook dispatcher (docs/webhook-notifications-design.md, "Configuration"):
  // exactly `on` enables it; when off, no dispatcher is built and the
  // management routes still serve subscriptions. The tuning variables are read
  // only when enabled, so an unused setting cannot fail an off deployment.
  const webhookDispatcherOptions = process.env.DUMP_LEDGER_WEBHOOKS === "on" ? {
    tickMs: positiveIntegerEnvironment("DUMP_LEDGER_WEBHOOK_TICK_MS", 2_000),
    timeoutMs: positiveIntegerEnvironment("DUMP_LEDGER_WEBHOOK_TIMEOUT_MS", 10_000),
    retryBaseMs: positiveIntegerEnvironment("DUMP_LEDGER_WEBHOOK_RETRY_BASE_MS", 10_000),
    maxAttempts: positiveIntegerEnvironment("DUMP_LEDGER_WEBHOOK_MAX_ATTEMPTS", 5),
  } : undefined;
  const https = process.env.DUMP_LEDGER_HTTPS === "true";
  const host = process.env.DUMP_LEDGER_HOST ?? "127.0.0.1";
  const trustedProxies = https ? trustedProxyAddresses(process.env.DUMP_LEDGER_TRUSTED_PROXIES) : [];
  const symbolsConfig = symbolsListenerConfig(process.env);
  const symbolsTls = symbolsConfig?.tls === undefined ? undefined : {
    cert: readFileSync(symbolsConfig.tls.certFile),
    key: readFileSync(symbolsConfig.tls.keyFile),
  };
  if (!https && host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new Error("non-loopback listening requires DUMP_LEDGER_HTTPS=true behind a trusted HTTPS endpoint");
  }
  const port = Number(process.env.DUMP_LEDGER_PORT ?? "4080");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("DUMP_LEDGER_PORT must be an integer from 1 through 65535");
  }
  mkdirSync(dataRoot, { mode: 0o700, recursive: true });
  const vault = new FilesystemVault(dataRoot);
  const engine = createDumpLedgerEngine({
    databasePath: join(dataRoot, "ledger.sqlite"),
    vault,
    inspection: createVaultMinidumpInspectionPort(vault),
    grantSecretKey: configuredGrantKey,
    retention: lruSettings,
  });
  let webhookDispatcher: WebhookDispatcher | undefined;
  let identity;
  try {
    identity = initializeIdentity({
      dataRoot,
      legacyPasswordHash,
      allowLegacyImport: process.env.DUMP_LEDGER_IMPORT_LEGACY_OPERATOR === "true",
      setupToken: process.env.DUMP_LEDGER_SETUP_TOKEN,
      probe: engine,
      interactiveTerminal: process.stdout.isTTY === true,
      secureCookies: https,
    });
    pruneSecurityEvents(identity.directory, securityRetentionDays, Date.now());
    reconcile(engine, vault);
    webhookDispatcher = webhookDispatcherOptions === undefined ? undefined : new WebhookDispatcher({
      source: engine,
      storage: engine.webhookStorage(),
      ...webhookDispatcherOptions,
    });
  } catch (error) {
    identity?.directory.close();
    engine.close();
    throw error;
  }
  const postProcessor = new EngineUploadPostProcessor(engine);
  const postProcessingQueue = new PostProcessingQueue({
    processor: postProcessor,
    maxPending: postProcessingCapacity,
    maxAttempts: postProcessingAttempts,
  });
  const retentionJob = new PeriodicRuntimeJob({
    name: "retention",
    intervalMs: retentionIntervalMs,
    run: () => {
      runRetention(engine, undefined, { limit: retentionBatchSize });
      pruneSecurityEvents(identity.directory, securityRetentionDays, Date.now());
    },
  });
  // Import/export transfer surface (import/export design): one manager per
  // process over the real engine and vault. The constructor runs the startup
  // reconciliation scan of the exports directory (sealed bundles are listed,
  // leftover .part/import work areas are removed).
  const transferExportsDir = join(dataRoot, "exports");
  const transfer = new TransferManager({ engine, vault, exportsDir: transferExportsDir });
  const application = new EngineHttpApplication(engine, vault);
  const symbolsListener = symbolsConfig === undefined
    ? undefined
    : buildSymbolsListener({
        openArtifact: (name, id) => application.openSymbolArtifact(name, id),
      }, symbolsTls);
  const server = buildHttpServer({
    application,
    sessions: identity.sessions,
    ...(ingestTokenHash === undefined ? {} : { ingestTokenHash }),
    ...(analyzerTokenHash === undefined ? {} : { analyzerTokenHash }),
    ...(webhookAdminTokenHash === undefined ? {} : { webhookAdminTokenHash }),
    uploadLifecycle: new EngineUploadLifecycle(engine),
    uploadSink: new VaultUploadSink(vault),
    uploadPostProcessor: postProcessor,
    postProcessingQueue,
    maxConcurrentUploads,
    uploadTimeouts,
    secureDeployment: https,
    trustedProxies,
    transfer,
    transferExportsDir,
    runtimeJobs: [retentionJob],
  });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    retentionJob.close();
    await server.close();
    await symbolsListener?.close();
    postProcessingQueue.close();
    webhookDispatcher?.close();
    identity.directory.close();
    engine.close();
  };
  process.once("SIGINT", () => { void close(); });
  process.once("SIGTERM", () => { void close(); });
  try {
    await server.listen({ host, port });
    if (symbolsListener !== undefined && symbolsConfig !== undefined) {
      await symbolsListener.listen({ host: symbolsConfig.host, port: symbolsConfig.port });
      process.stdout.write(
        `DumpLedger symbols listener on ${symbolsTls === undefined ? "http" : "https"}://${symbolsConfig.host}:${symbolsConfig.port} ` +
        "(symsrv protocol, unauthenticated read-only)\n",
      );
    }
    retentionJob.start();
    webhookDispatcher?.start();
  } catch (error) {
    retentionJob.close();
    await server.close();
    await symbolsListener?.close();
    postProcessingQueue.close();
    webhookDispatcher?.close();
    identity.directory.close();
    engine.close();
    throw error;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  main().catch(error => {
    process.stderr.write(`DumpLedger failed to start: ${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exitCode = 1;
  });
}
