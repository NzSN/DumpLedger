import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CSRF_HEADER,
  decodeCreateCustomerResponse,
  decodeErrorResponse,
  decodeEventFeedResponse,
  decodeSessionResponse,
  decodeUserListResponse,
} from "@dump-ledger/http-contracts";
import { hashNewPassword } from "../../src/auth/passwords.js";
import { OperatorSessions, hashOperatorPassword, newAuthId } from "../../src/auth/sessions.js";
import { createDumpLedgerEngine, DeterministicClock, DeterministicEntropy, DeterministicIds } from "../../src/engine/dump-ledger-engine.js";
import { EngineHttpApplication } from "../../src/http/application.js";
import { buildHttpServer } from "../../src/http/server.js";
import { createVaultMinidumpInspectionPort } from "../../src/inspection/index.js";
import { EngineUploadLifecycle, EngineUploadPostProcessor, VaultUploadSink } from "../../src/intake/intake-facade.js";
import { MemoryVault } from "../../src/vault/memory-vault.js";

const FIXED_NOW = "2026-09-04T12:00:00.000Z";
const ROOT_PASSWORD = "local-password";
const SETUP_CODE = Buffer.alloc(32, 0x11).toString("base64url");
const ANALYST_PASSWORD = "analyst-dummy-pass";
const VIEWER_PASSWORD = "viewer-dummy-pass";

async function makeReady() {
  const vault = new MemoryVault();
  const engine = createDumpLedgerEngine({
    databasePath: ":memory:",
    vault,
    inspection: createVaultMinidumpInspectionPort(vault),
    grantSecretKey: Buffer.alloc(32, 0x5a),
    clock: new DeterministicClock(FIXED_NOW),
    entropy: new DeterministicEntropy(["s".repeat(40) + "0000"]),
    ids: new DeterministicIds(),
  });
  const sessions = new OperatorSessions({
    passwordHash: await hashOperatorPassword(ROOT_PASSWORD),
    secureCookies: false,
  });
  const server = buildHttpServer({
    application: new EngineHttpApplication(engine, vault),
    sessions,
    uploadLifecycle: new EngineUploadLifecycle(engine),
    uploadSink: new VaultUploadSink(vault),
    uploadPostProcessor: new EngineUploadPostProcessor(engine),
    now: () => Date.parse(FIXED_NOW),
  });
  return { server, engine, vault, sessions, cleanup: () => { void server.close(); engine.close(); } };
}

async function makeSetup() {
  const vault = new MemoryVault();
  const engine = createDumpLedgerEngine({
    databasePath: ":memory:",
    vault,
    inspection: createVaultMinidumpInspectionPort(vault),
    grantSecretKey: Buffer.alloc(32, 0x5a),
    clock: new DeterministicClock(FIXED_NOW),
    entropy: new DeterministicEntropy(["s".repeat(40) + "0001"]),
    ids: new DeterministicIds(),
  });
  const sessions = new OperatorSessions({ setupCode: SETUP_CODE, secureCookies: false });
  const server = buildHttpServer({
    application: new EngineHttpApplication(engine, vault),
    sessions,
    uploadLifecycle: new EngineUploadLifecycle(engine),
    uploadSink: new VaultUploadSink(vault),
    uploadPostProcessor: new EngineUploadPostProcessor(engine),
    now: () => Date.parse(FIXED_NOW),
  });
  return { server, engine, sessions, cleanup: () => { void server.close(); engine.close(); } };
}

function errorCode(response: { json(): unknown }): string {
  return decodeErrorResponse(response.json(), "$").error.code;
}

async function login(server: ReturnType<typeof buildHttpServer>, username: string, password: string) {
  const response = await server.inject({
    method: "POST",
    url: "/api/v1/session",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ username, password }),
  });
  assert.equal(response.statusCode, 200, response.body);
  const session = decodeSessionResponse(response.json(), "$");
  assert.equal(session.authenticated, true);
  assert.ok(session.csrfToken);
  const setCookie = response.headers["set-cookie"];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];
  assert.ok(cookie);
  return { cookie, csrf: session.csrfToken, user: session.user };
}

function headers(auth: { cookie: string; csrf: string }): Record<string, string> {
  return { cookie: auth.cookie, [CSRF_HEADER]: auth.csrf, "content-type": "application/json" };
}

async function addUser(
  sessions: OperatorSessions,
  input: { username: string; password: string; role: "admin" | "analyst" | "viewer" },
): Promise<void> {
  const created = sessions.directory.createUser(newAuthId("user"), {
    username: input.username,
    displayName: input.username,
    passwordHash: await hashNewPassword(input.password),
    role: input.role,
    mustChangePassword: false,
    now: FIXED_NOW,
  });
  assert.equal(created.ok, true);
}

test("fresh setup, replay, wrong code, and concurrent arbitration", async t => {
  const { server, sessions, cleanup } = await makeSetup();
  t.after(cleanup);

  const status = await server.inject({ method: "GET", url: "/api/v1/setup" });
  assert.equal(status.statusCode, 200);
  assert.deepEqual(status.json(), { required: true });

  const wrong = await server.inject({
    method: "POST",
    url: "/api/v1/setup",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ setupCode: Buffer.alloc(32, 0x22).toString("base64url"), displayName: "Root", password: "correct-horse-12" }),
  });
  assert.equal(wrong.statusCode, 401);
  assert.equal(errorCode(wrong), "unauthenticated");
  assert.equal(sessions.setupRequired, true);

  const first = await server.inject({
    method: "POST",
    url: "/api/v1/setup",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ setupCode: SETUP_CODE, displayName: "Root Operator", password: "correct-horse-12" }),
  });
  assert.equal(first.statusCode, 200);
  const created = decodeSessionResponse(first.json(), "$");
  assert.equal(created.authenticated, true);
  assert.equal(created.user?.username, "root");
  assert.equal(created.user?.role, "admin");

  const replay = await server.inject({
    method: "POST",
    url: "/api/v1/setup",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ setupCode: SETUP_CODE, displayName: "Other", password: "correct-horse-12" }),
  });
  assert.equal(replay.statusCode, 409);
  assert.equal(errorCode(replay), "invalid_transition");

  const after = await server.inject({ method: "GET", url: "/api/v1/setup" });
  assert.deepEqual(after.json(), { required: false });
});

test("two concurrent valid setups yield one root session", async t => {
  const { server, cleanup } = await makeSetup();
  t.after(cleanup);
  const body = JSON.stringify({ setupCode: SETUP_CODE, displayName: "Root", password: "correct-horse-12" });
  const [a, b] = await Promise.all([
    server.inject({ method: "POST", url: "/api/v1/setup", headers: { "content-type": "application/json" }, payload: body }),
    server.inject({ method: "POST", url: "/api/v1/setup", headers: { "content-type": "application/json" }, payload: body }),
  ]);
  const codes = [a.statusCode, b.statusCode].sort();
  assert.deepEqual(codes, [200, 409]);
  const winner = a.statusCode === 200 ? a : b;
  assert.equal(decodeSessionResponse(winner.json(), "$").authenticated, true);
});

test("role-by-route authorization: viewer download and analyst admin routes", async t => {
  const { server, sessions, cleanup } = await makeReady();
  t.after(cleanup);
  await addUser(sessions, { username: "analyst1", password: ANALYST_PASSWORD, role: "analyst" });
  await addUser(sessions, { username: "viewer1", password: VIEWER_PASSWORD, role: "viewer" });
  const admin = await login(server, "root", ROOT_PASSWORD);
  const analyst = await login(server, "analyst1", ANALYST_PASSWORD);
  const viewer = await login(server, "viewer1", VIEWER_PASSWORD);

  assert.equal(viewer.user?.role, "viewer");
  assert.equal(analyst.user?.role, "analyst");
  const dashboard = await server.inject({ method: "GET", url: "/api/v1/dashboard", headers: { cookie: viewer.cookie } });
  assert.equal(dashboard.statusCode, 200);

  const download = await server.inject({
    method: "GET",
    url: "/api/v1/dumps/dump_01JTEST0000000000000000000/content",
    headers: { cookie: viewer.cookie },
  });
  assert.equal(download.statusCode, 403, download.body);
  assert.equal(errorCode(download), "forbidden");
  const stillIn = await server.inject({ method: "GET", url: "/api/v1/session", headers: { cookie: viewer.cookie } });
  assert.equal(decodeSessionResponse(stillIn.json(), "$").authenticated, true);

  const users = await server.inject({ method: "GET", url: "/api/v1/users", headers: { cookie: analyst.cookie } });
  assert.equal(users.statusCode, 403);
  const ops = await server.inject({ method: "GET", url: "/api/v1/operations", headers: { cookie: analyst.cookie } });
  assert.equal(ops.statusCode, 403);
  const retention = await server.inject({
    method: "PUT",
    url: "/api/v1/dumps/dump_01JTEST0000000000000000000/retention",
    headers: headers(analyst),
    payload: JSON.stringify({ days: 2 }),
  });
  assert.equal(retention.statusCode, 403);
  const createUser = await server.inject({
    method: "POST",
    url: "/api/v1/users",
    headers: headers(analyst),
    payload: JSON.stringify({ username: "x", displayName: "X", password: "another-dummy-12", role: "viewer" }),
  });
  assert.equal(createUser.statusCode, 403);

  const adminUsers = await server.inject({ method: "GET", url: "/api/v1/users", headers: { cookie: admin.cookie } });
  assert.equal(adminUsers.statusCode, 200);
  assert.ok(decodeUserListResponse(adminUsers.json(), "$").users.length >= 3);
});

test("revocation, disable, password reset, and last-admin protection", async t => {
  const { server, sessions, cleanup } = await makeReady();
  t.after(cleanup);
  await addUser(sessions, { username: "analyst1", password: ANALYST_PASSWORD, role: "analyst" });
  const admin = await login(server, "root", ROOT_PASSWORD);
  const analyst = await login(server, "analyst1", ANALYST_PASSWORD);
  const listed = decodeUserListResponse(
    (await server.inject({ method: "GET", url: "/api/v1/users", headers: { cookie: admin.cookie } })).json(),
    "$",
  );
  const analystId = listed.users.find(user => user.username === "analyst1")?.id;
  const rootId = listed.users.find(user => user.username === "root")?.id;
  assert.ok(analystId);
  assert.ok(rootId);

  const lastAdmin = await server.inject({
    method: "PATCH",
    url: `/api/v1/users/${rootId}`,
    headers: headers(admin),
    payload: JSON.stringify({ enabled: false }),
  });
  assert.equal(lastAdmin.statusCode, 409);
  assert.equal(errorCode(lastAdmin), "invalid_transition");

  const before = sessions.directory.findById(analystId);
  assert.ok(before);
  const revoked = await server.inject({
    method: "POST",
    url: `/api/v1/users/${analystId}/revoke-sessions`,
    headers: headers(admin),
  });
  assert.equal(revoked.statusCode, 204);
  const afterRevoke = sessions.directory.findById(analystId);
  assert.ok(afterRevoke);
  assert.equal(afterRevoke.passwordChangedAt, before.passwordChangedAt);
  const revokedSession = await server.inject({ method: "GET", url: "/api/v1/dashboard", headers: { cookie: analyst.cookie } });
  assert.equal(revokedSession.statusCode, 401);

  const analystAgain = await login(server, "analyst1", ANALYST_PASSWORD);
  const reset = await server.inject({
    method: "PUT",
    url: `/api/v1/users/${analystId}/password`,
    headers: headers(admin),
    payload: JSON.stringify({ password: "reset-dummy-pass" }),
  });
  assert.equal(reset.statusCode, 200);
  assert.equal((reset.json() as { mustChangePassword?: boolean }).mustChangePassword, true);
  const afterReset = await server.inject({ method: "GET", url: "/api/v1/dashboard", headers: { cookie: analystAgain.cookie } });
  assert.equal(afterReset.statusCode, 401);

  const disable = await server.inject({
    method: "PATCH",
    url: `/api/v1/users/${analystId}`,
    headers: headers(admin),
    payload: JSON.stringify({ enabled: false }),
  });
  assert.equal(disable.statusCode, 200);
  const disabledLogin = await server.inject({
    method: "POST",
    url: "/api/v1/session",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ username: "analyst1", password: "reset-dummy-pass" }),
  });
  assert.equal(disabledLogin.statusCode, 401);
});

test("browser mutations attribute the authenticated user", async t => {
  const { server, cleanup } = await makeReady();
  t.after(cleanup);
  const admin = await login(server, "root", ROOT_PASSWORD);
  const created = await server.inject({
    method: "POST",
    url: "/api/v1/customers",
    headers: headers(admin),
    payload: JSON.stringify({ displayName: "Acme" }),
  });
  assert.equal(created.statusCode, 201);
  decodeCreateCustomerResponse(created.json(), "$");
  const events = await server.inject({
    method: "GET",
    url: "/api/v1/events?actions=CreateCustomer",
    headers: { cookie: admin.cookie },
  });
  assert.equal(events.statusCode, 200);
  const feed = decodeEventFeedResponse(events.json(), "$");
  assert.ok(feed.events.length >= 1);
  const actor = feed.events[0]?.detail.actor as { kind?: string; label?: string; role?: string } | undefined;
  assert.equal(actor?.kind, "user");
  assert.equal(actor?.label, "root");
  assert.equal(actor?.role, "admin");
});
