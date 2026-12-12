"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useUser } from "@/lib/use-user";

export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const user = useUser(); // not signed in? -> login, which comes back here afterwards
  const [clubName, setClubName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    api.invite(token).then(
      (invite) => setClubName(invite.clubName),
      (err: unknown) => setError(errorMessage(err)),
    );
  }, [user, token]);

  async function join() {
    try {
      const { clubId } = await api.join(token);
      router.replace(`/clubs/${clubId}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="auth-page">
      <div className="card form narrow">
        {error ? (
          <p className="form-error">{error}</p>
        ) : clubName ? (
          <>
            <h1>Join {clubName}?</h1>
            <p className="muted">You&apos;ll be able to see its events and work on tasks.</p>
            <button onClick={() => void join()}>Join club</button>
          </>
        ) : (
          <p className="muted">Checking your invite…</p>
        )}
      </div>
    </main>
  );
}
