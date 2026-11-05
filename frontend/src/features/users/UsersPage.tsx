import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { decodeUserListResponse, type UserAccount } from "@dump-ledger/http-contracts";
import { useSession } from "../../app/SessionProvider";
import { useHttpClient } from "../../shared/http-client-context";
import { errorText, HttpRequestError } from "../../shared/http-client";
import { Notice } from "../../shared/components/notice";

export function UsersPage(): ReactNode {
  const { session } = useSession();
  const client = useHttpClient();
  const [users, setUsers] = useState<readonly UserAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"admin" | "analyst" | "viewer">("analyst");

  async function reload(): Promise<void> {
    const response = await client.query({ path: "/api/v1/users", decoder: decodeUserListResponse });
    setUsers(response.users);
  }

  useEffect(() => {
    if (session.status !== "authenticated" || session.user.role !== "admin") return;
    reload().catch((cause: unknown) => setError(errorText(cause, "Users could not be loaded.")));
  }, [client, session]);

  if (session.status === "authenticated" && session.user.role !== "admin") {
    return <Notice tone="error"><p>You do not have permission to manage users.</p></Notice>;
  }

  async function createUser(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      await client.mutate({
        path: "/api/v1/users",
        method: "POST",
        body: { username, displayName, password, role },
      });
      setPassword("");
      await reload();
    } catch (cause) {
      setError(errorText(cause, "The user could not be created."));
    }
  }

  async function patch(user: UserAccount, body: Record<string, unknown>): Promise<void> {
    setError(null);
    try {
      await client.mutate({ path: `/api/v1/users/${user.id}`, method: "PATCH", body });
      await reload();
    } catch (cause) {
      const message = cause instanceof HttpRequestError && cause.code === "invalid_transition"
        ? "The last enabled administrator cannot be disabled or demoted."
        : errorText(cause, "The user could not be updated.");
      setError(message);
    }
  }

  return (
    <section>
      <h1 className="page-title">Users</h1>
      {error !== null && <Notice tone="error" role="alert"><p>{error}</p></Notice>}
      <form onSubmit={(event) => void createUser(event)}>
        <label htmlFor="new-username">Username</label>
        <input id="new-username" value={username} onChange={(event) => setUsername(event.target.value)} required />
        <label htmlFor="new-display">Display name</label>
        <input id="new-display" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required />
        <label htmlFor="new-password">Temporary password</label>
        <input id="new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
        <label htmlFor="new-role">Role</label>
        <select id="new-role" value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
          <option value="admin">Admin</option>
          <option value="analyst">Analyst</option>
          <option value="viewer">Viewer</option>
        </select>
        <button type="submit">Create user</button>
      </form>
      <ul>
        {users.map((user) => (
          <li key={user.id}>
            <span>{user.username}</span>
            <span>{user.role}</span>
            <span>{user.enabled ? "enabled" : "disabled"}</span>
            <button type="button" onClick={() => void patch(user, { enabled: !user.enabled })}>
              {user.enabled ? "Disable" : "Enable"}
            </button>
            <button type="button" onClick={() => void client.mutate({ path: `/api/v1/users/${user.id}/revoke-sessions`, method: "POST" })}>
              Revoke sessions
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
