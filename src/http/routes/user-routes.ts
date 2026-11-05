import type { FastifyInstance } from "fastify";

import {
  decodeCreateUserRequest,
  decodeResetPasswordRequest,
  decodeUpdateUserRequest,
  encodeUserAccount,
  encodeUserListResponse,
  type UserAccount,
} from "@dump-ledger/http-contracts";
import type { UserRecord } from "../../auth/user-directory.js";
import { decodeJsonRequest, jsonRequireMutation, jsonRequireSession, sendError } from "../contracts/json.js";
import type { RouteContext } from "./common.js";

function accountOf(user: UserRecord): UserAccount {
  return {
    id: user.userId,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    enabled: user.enabled,
    mustChangePassword: user.mustChangePassword,
  };
}

export function registerUserRoutes(server: FastifyInstance, ctx: RouteContext): void {
  const { options } = ctx;
  const guard = { permission: "users.manage" as const };

  server.get("/api/v1/users", async (request, reply) => {
    if (jsonRequireSession(request, reply, options.sessions, guard) === undefined) return reply;
    return reply.type("application/json; charset=utf-8").send(
      encodeUserListResponse({ users: options.sessions.directory.listUsers().map(accountOf) }),
    );
  });

  server.post("/api/v1/users", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, guard);
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodeCreateUserRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const created = await options.sessions.createUser(session, decoded.value);
    if (!created.ok) {
      return sendError(reply, created.code === "conflict" ? "invalid_transition" : "invalid_request");
    }
    return reply.code(201).type("application/json; charset=utf-8").send(encodeUserAccount(accountOf(created.value)));
  });

  server.patch<{ Params: { userId: string } }>("/api/v1/users/:userId", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, guard);
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodeUpdateUserRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const updated = options.sessions.updateUser(session, request.params.userId, decoded.value);
    if (!updated.ok) {
      return sendError(reply, updated.code === "not_found" ? "not_found" : updated.code === "last_admin" ? "invalid_transition" : "invalid_request");
    }
    return reply.type("application/json; charset=utf-8").send(encodeUserAccount(accountOf(updated.value)));
  });

  server.put<{ Params: { userId: string } }>("/api/v1/users/:userId/password", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, guard);
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodeResetPasswordRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const updated = await options.sessions.resetPassword(session, request.params.userId, decoded.value.password);
    if (!updated.ok) return sendError(reply, updated.code === "not_found" ? "not_found" : "invalid_request");
    return reply.type("application/json; charset=utf-8").send(encodeUserAccount(accountOf(updated.value)));
  });

  server.post<{ Params: { userId: string } }>("/api/v1/users/:userId/revoke-sessions", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, guard);
    if (session === undefined) return reply;
    if (!options.sessions.revokeSessions(session, request.params.userId)) return sendError(reply, "not_found");
    return reply.code(204).send();
  });
}
