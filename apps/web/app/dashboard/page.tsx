"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { PublicUser } from "@relay/shared";
import { api } from "@/lib/api";

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<PublicUser | null>(null);

  useEffect(() => {
    // Ask the server who we are. The httpOnly cookie rides along automatically; this page's
    // JavaScript can't read it, it can only ask the server. If the access token expired,
    // the server silently renews it from the refresh token. A 401 means "not signed in".
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => router.replace("/login"));
  }, [router]);

  async function signOut() {
    await api.logout();
    router.replace("/login");
  }

  if (!user) return <main className="dashboard muted">Loading…</main>;

  return (
    <main className="dashboard">
      <header>
        <strong>Relay</strong>
        <span className="muted">{user.email}</span>
        <button className="secondary" onClick={signOut}>
          Sign out
        </button>
      </header>
      <h1>Hi {user.name} 👋</h1>
      <p className="muted">No clubs yet. They arrive in Phase 1.</p>
    </main>
  );
}
