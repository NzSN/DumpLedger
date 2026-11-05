import { booleanField, fail, field, object, oneOf, optional, text, type Decoder } from "./decode.js";
import { MAX_PASSWORD_LENGTH, type UserRoleName } from "./auth.js";

export interface UserAccount {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: UserRoleName;
  readonly enabled: boolean;
  readonly mustChangePassword: boolean;
}

export interface UserListResponse {
  readonly users: readonly UserAccount[];
}

export interface CreateUserRequest {
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
  readonly role: UserRoleName;
}

export interface UpdateUserRequest {
  readonly displayName?: string;
  readonly role?: UserRoleName;
  readonly enabled?: boolean;
}

export interface ResetPasswordRequest {
  readonly password: string;
}

const decodeUserAccount: Decoder<UserAccount> = (value, path) => object(
  {
    id: field(text({ max: 128, label: "user id" })),
    username: field(text({ max: 64, label: "username" })),
    displayName: field(text({ max: 200, label: "display name" })),
    role: field(oneOf(["admin", "analyst", "viewer"] as const, "role")),
    enabled: field(booleanField()),
    mustChangePassword: field(booleanField()),
  },
  "user account",
)(value, path);

export const decodeUserListResponse: Decoder<UserListResponse> = (value, path) => {
  const decoded = object({ users: field((input: unknown, child: string) => {
    if (!Array.isArray(input)) fail(child, "users must be an array");
    return input.map((entry, index) => decodeUserAccount(entry, `${child}[${index}]`));
  }) }, "user list")(value, path);
  return { users: decoded.users };
};

export function encodeUserAccount(user: UserAccount): Record<string, unknown> {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    enabled: user.enabled,
    mustChangePassword: user.mustChangePassword,
  };
}

export function encodeUserListResponse(response: UserListResponse): Record<string, unknown> {
  return { users: response.users.map(encodeUserAccount) };
}

export const decodeCreateUserRequest: Decoder<CreateUserRequest> = (value, path) => object(
  {
    username: field(text({ min: 1, max: 64, label: "username" })),
    displayName: field(text({ min: 1, max: 200, label: "display name" })),
    password: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "password" })),
    role: field(oneOf(["admin", "analyst", "viewer"] as const, "role")),
  },
  "create user request",
)(value, path);

export const decodeUpdateUserRequest: Decoder<UpdateUserRequest> = (value, path) => {
  const decoded = object(
    {
      displayName: optional(text({ min: 1, max: 200, label: "display name" })),
      role: optional(oneOf(["admin", "analyst", "viewer"] as const, "role")),
      enabled: optional(booleanField()),
    },
    "update user request",
  )(value, path);
  if (decoded.displayName === undefined && decoded.role === undefined && decoded.enabled === undefined) {
    fail(path, "update user request must change a field");
  }
  return {
    ...(decoded.displayName === undefined ? {} : { displayName: decoded.displayName }),
    ...(decoded.role === undefined ? {} : { role: decoded.role }),
    ...(decoded.enabled === undefined ? {} : { enabled: decoded.enabled }),
  };
};

export const decodeResetPasswordRequest: Decoder<ResetPasswordRequest> = (value, path) => object(
  { password: field(text({ min: 1, max: MAX_PASSWORD_LENGTH, label: "password" })) },
  "reset password request",
)(value, path);
