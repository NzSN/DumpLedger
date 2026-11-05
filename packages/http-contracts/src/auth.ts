/**
 * Authentication contracts (design section 7.2).
 *
 *   GET    /api/v1/session  -> SessionResponse
 *   POST   /api/v1/session  <- LoginRequest, -> SessionResponse (sets cookie)
 *   DELETE /api/v1/session  (CSRF header, 204 no content)
 *
 * The session cookie remains HttpOnly, SameSite=Strict, and Secure on an
 * asserted HTTPS deployment. The CSRF token is kept in memory by the browser;
 * a reload obtains it from `GET /api/v1/session`.
 */

import {
  booleanField,
  canonicalTimestamp,
  fail,
  field,
  object,
  oneOf,
  optional,
  text,
  type Decoder,
} from "./decode.js";

/** Browser header carrying the in-memory session CSRF token on mutations. */
export const CSRF_HEADER = "x-csrf-token";

export const MAX_CSRF_TOKEN_LENGTH = 256;
export const MAX_PASSWORD_LENGTH = 1024;

export interface LoginRequest {
  readonly username: string;
  readonly password: string;
}

export type UserRoleName = "admin" | "analyst" | "viewer";

export interface SessionUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: UserRoleName;
  readonly mustChangePassword: boolean;
}

export interface SessionResponse {
  readonly authenticated: boolean;
  /** Present only when `authenticated` is true. */
  readonly csrfToken?: string;
  /** Canonical UTC session expiry; present only when `authenticated` is true. */
  readonly expiresAt?: string;
  /** Present only when `authenticated` is true. */
  readonly user?: SessionUser;
}

export const MAX_USERNAME_LENGTH = 64;

export const decodeLoginRequest: Decoder<LoginRequest> = (value, path) => {
  const decoded = object(
    {
      username: field(text({ min: 1, max: MAX_USERNAME_LENGTH, label: "username" })),
      password: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "password" })),
    },
    "login request",
  )(value, path);
  return { username: decoded.username, password: decoded.password };
};

export function encodeLoginRequest(request: LoginRequest): Record<string, unknown> {
  return { username: request.username, password: request.password };
}

export interface SetupStatusResponse {
  readonly required: boolean;
}

export const decodeSetupStatusResponse: Decoder<SetupStatusResponse> = (value, path) => {
  const decoded = object({ required: field(booleanField()) }, "setup status")(value, path);
  return { required: decoded.required };
};

export function encodeSetupStatusResponse(status: SetupStatusResponse): Record<string, unknown> {
  return { required: status.required };
}

export interface SetupRequest {
  readonly setupCode: string;
  readonly displayName: string;
  readonly password: string;
}

export const decodeSetupRequest: Decoder<SetupRequest> = (value, path) => {
  const decoded = object(
    {
      setupCode: field(text({ min: 1, max: 256, label: "setup code" })),
      displayName: field(text({ min: 1, max: 200, label: "display name" })),
      password: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "password" })),
    },
    "setup request",
  )(value, path);
  return decoded;
};

export function encodeSetupRequest(request: SetupRequest): Record<string, unknown> {
  return { setupCode: request.setupCode, displayName: request.displayName, password: request.password };
};

export interface PasswordChangeRequest {
  readonly currentPassword: string;
  readonly newPassword: string;
}

export const decodePasswordChangeRequest: Decoder<PasswordChangeRequest> = (value, path) => object(
  {
    currentPassword: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "current password" })),
    newPassword: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "new password" })),
  },
  "password change",
)(value, path);

const decodeSessionUser: Decoder<SessionUser> = (value, path) => {
  const decoded = object(
    {
      id: field(text({ max: 128, label: "user id" })),
      username: field(text({ max: MAX_USERNAME_LENGTH, label: "username" })),
      displayName: field(text({ max: 200, label: "display name" })),
      role: field(oneOf(["admin", "analyst", "viewer"] as const, "role")),
      mustChangePassword: field(booleanField()),
    },
    "session user",
  )(value, path);
  return decoded;
};

/**
 * An authenticated session carries the CSRF token and expiry; an
 * unauthenticated session must carry neither. This asymmetry is deliberate:
 * an authenticated `false` with a stray token is a rejected response rather
 * than silently readable state.
 */
export const decodeSessionResponse: Decoder<SessionResponse> = (value, path) => {
  const decoded = object(
    {
      authenticated: field(booleanField()),
      csrfToken: optional(text({ max: MAX_CSRF_TOKEN_LENGTH, label: "csrf token", pattern: /^\S+$/ })),
      expiresAt: optional(canonicalTimestamp("expiresAt")),
      user: optional(decodeSessionUser),
    },
    "session response",
  )(value, path);
  if (decoded.authenticated) {
    if (decoded.csrfToken === undefined) fail("$.csrfToken", "missing required field for an authenticated session");
    if (decoded.expiresAt === undefined) fail("$.expiresAt", "missing required field for an authenticated session");
    if (decoded.user === undefined) fail("$.user", "missing required field for an authenticated session");
    return { authenticated: true, csrfToken: decoded.csrfToken, expiresAt: decoded.expiresAt, user: decoded.user };
  }
  if (decoded.csrfToken !== undefined) fail("$.csrfToken", "must be absent for an unauthenticated session");
  if (decoded.expiresAt !== undefined) fail("$.expiresAt", "must be absent for an unauthenticated session");
  if (decoded.user !== undefined) fail("$.user", "must be absent for an unauthenticated session");
  return { authenticated: false };
};

export function encodeSessionResponse(session: SessionResponse): Record<string, unknown> {
  const output: Record<string, unknown> = { authenticated: session.authenticated };
  if (session.csrfToken !== undefined) output.csrfToken = session.csrfToken;
  if (session.expiresAt !== undefined) output.expiresAt = session.expiresAt;
  if (session.user !== undefined) output.user = session.user;
  return output;
}

