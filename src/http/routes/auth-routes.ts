import type { FastifyInstance } from "fastify";

import {
  decodeLoginRequest,
  decodePasswordChangeRequest,
  decodeSetupRequest,
  encodeSessionResponse,
  encodeSetupStatusResponse,
  type SessionResponse,
} from "@dump-ledger/http-contracts";
import { normalizeUsername } from "../../auth/user-directory.js";
import { decodeJsonRequest, fetchMetadataAllowed, jsonRequireMutation, jsonSession, originAllowed, sendError } from "../contracts/json.js";
import type { RouteContext } from "./common.js";

function sessionBody(session: {
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: "admin" | "analyst" | "viewer";
  readonly mustChangePassword: boolean;
}): SessionResponse {
  return {
    authenticated: true,
    csrfToken: session.csrfToken,
    expiresAt: new Date(session.expiresAt).toISOString(),
    user: {
      id: session.userId,
      username: session.username,
      displayName: session.displayName,
      role: session.role,
      mustChangePassword: session.mustChangePassword,
    },
  };
}

export function registerAuthRoutes(server: FastifyInstance, ctx: RouteContext): void {
  const { options } = ctx;
  const { loginRateLimiter } = ctx;

  server.get("/api/v1/setup", async (_request, reply) => {
    return reply
      .header("Cache-Control", "no-store")
      .type("application/json; charset=utf-8")
      .send(encodeSetupStatusResponse({ required: options.sessions.setupRequired }));
  });

  server.post("/api/v1/setup", async (request, reply) => {
    if (!loginRateLimiter.take(request.ip)) {
      reply.header("Retry-After", "300");
      return sendError(reply, "rate_limited");
    }
    if (!options.sessions.setupRequired) return sendError(reply, "invalid_transition");
    if (!originAllowed(request, options.allowedOrigins) || !fetchMetadataAllowed(request)) return sendError(reply, "forbidden");
    const decoded = decodeJsonRequest(request, decodeSetupRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const completed = await options.sessions.completeSetup({
      setupCode: decoded.value.setupCode,
      displayName: decoded.value.displayName,
      password: decoded.value.password,
      remoteAddress: request.ip,
    });
    if (!completed.ok) return sendError(reply, completed.code === "invalid_request" ? "invalid_request" : completed.code);
    return reply
      .header("Set-Cookie", completed.login.setCookie)
      .type("application/json; charset=utf-8")
      .send(encodeSessionResponse(sessionBody(completed.login.principal)));
  });

  server.get("/api/v1/session", async (request, reply) => {
    const session = jsonSession(request, options.sessions);
    if (session === undefined) {
      return reply
        .type("application/json; charset=utf-8")
        .send(encodeSessionResponse({ authenticated: false }));
    }
    return reply.type("application/json; charset=utf-8").send(encodeSessionResponse(sessionBody(session)));
  });

  server.post("/api/v1/session", async (request, reply) => {
    if (!loginRateLimiter.take(request.ip)) {
      reply.header("Retry-After", "300");
      return sendError(reply, "rate_limited");
    }
    const decoded = decodeJsonRequest(request, decodeLoginRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const normalized = normalizeUsername(decoded.value.username) ?? decoded.value.username.toLowerCase();
    if (!options.sessions.takeUsernameAttempt(normalized)) {
      reply.header("Retry-After", "300");
      return sendError(reply, "rate_limited");
    }
    const loggedIn = await options.sessions.login(decoded.value.username, decoded.value.password, request.ip);
    if (loggedIn === undefined) return sendError(reply, "unauthenticated");
    return reply
      .header("Set-Cookie", loggedIn.setCookie)
      .type("application/json; charset=utf-8")
      .send(encodeSessionResponse(sessionBody(loggedIn.principal)));
  });

  server.delete("/api/v1/session", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, { allowPasswordChange: true });
    if (session === undefined) return reply;
    return reply.header("Set-Cookie", options.sessions.logout(session)).code(204).send();
  });

  server.put("/api/v1/session/password", async (request, reply) => {
    const session = jsonRequireMutation(request, reply, options.sessions, options.allowedOrigins, { allowPasswordChange: true });
    if (session === undefined) return reply;
    const decoded = decodeJsonRequest(request, decodePasswordChangeRequest);
    if (!decoded.ok) return sendError(reply, "invalid_request");
    const changed = await options.sessions.changeOwnPassword(session, decoded.value.currentPassword, decoded.value.newPassword);
    if (changed === undefined) return sendError(reply, "invalid_request");
    return reply
      .header("Set-Cookie", changed.setCookie)
      .type("application/json; charset=utf-8")
      .send(encodeSessionResponse(sessionBody(changed.principal)));
  });
}
