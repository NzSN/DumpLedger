import { useState, type FormEvent, type ReactNode } from "react";
import { useSession } from "../../app/SessionProvider";
import { errorText } from "../../shared/http-client";
import { PublicLayout } from "../../app/layouts";
import { Notice } from "../../shared/components/notice";

export function PasswordChangeRequired(): ReactNode {
  const { changePassword } = useSession();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      await changePassword(currentPassword, newPassword);
    } catch (cause) {
      setError(errorText(cause, "The password could not be changed."));
    }
  }

  return (
    <PublicLayout>
      <section className="auth-card">
        <h1 className="auth-title">Change temporary password</h1>
        {error !== null && <Notice tone="error" role="alert"><p>{error}</p></Notice>}
        <form onSubmit={(event) => void submit(event)}>
          <label htmlFor="current-password">Current password</label>
          <input id="current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
          <label htmlFor="new-password">New password</label>
          <input id="new-password" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
          <button type="submit">Update password</button>
        </form>
      </section>
    </PublicLayout>
  );
}
