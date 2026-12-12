"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import type { ClubSummary, MyTurn } from "@relay/shared";
import { TopBar } from "@/components/TopBar";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useUser } from "@/lib/use-user";

const DEFAULT_DOMAINS = "Tech, Design, Content, Marketing, Management";

export default function DashboardPage() {
  const user = useUser();
  const [clubs, setClubs] = useState<ClubSummary[] | null>(null);
  const [turns, setTurns] = useState<MyTurn[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    Promise.all([api.clubs(), api.myTurn()]).then(
      ([clubs, turns]) => {
        setClubs(clubs);
        setTurns(turns);
      },
      (err: unknown) => setError(errorMessage(err)),
    );
  }, [user]);

  if (!user) return <main className="page muted">Loading…</main>;
  return (
    <>
      <TopBar user={user} />
      <main className="page">
        <h1>Hi {user.name}</h1>
        {error && <p className="form-error">{error}</p>}

        {turns.length > 0 && (
          <section className="card turn-card">
            <h2>Your turn</h2>
            <ul className="plain-list">
              {turns.map((t) => (
                <li key={t.taskId}>
                  <Link href={`/events/${t.eventId}?task=${t.taskId}`}>{t.title}</Link>
                  <span className="muted">
                    {t.eventName}
                    {t.dueDate && `, due ${formatDate(t.dueDate)}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <h2>Your clubs</h2>
        {clubs === null && !error && <p className="muted">Loading…</p>}
        {clubs?.length === 0 && (
          <p className="muted">
            You&apos;re not in a club yet. Create one below, or ask a club admin for their invite
            link.
          </p>
        )}
        <div className="tiles">
          {clubs?.map((club) => (
            <Link key={club.id} href={`/clubs/${club.id}`} className="card tile">
              <strong>{club.name}</strong>
              <span className="muted">
                {club.memberCount} member{club.memberCount === 1 ? "" : "s"}, {club.openEvents} open
                event{club.openEvents === 1 ? "" : "s"}
              </span>
              {club.isAdmin && <span className="pill">Admin</span>}
            </Link>
          ))}
        </div>
        <CreateClub />
      </main>
    </>
  );
}

function CreateClub() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [domains, setDomains] = useState(DEFAULT_DOMAINS);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const club = await api.createClub(name, domains.split(","));
      router.push(`/clubs/${club.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="card form" onSubmit={onSubmit}>
      <h2>Create a club</h2>
      <label>
        Club name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="E-Cell"
          maxLength={80}
          required
        />
      </label>
      <label>
        Domains, separated by commas
        <input value={domains} onChange={(e) => setDomains(e.target.value)} />
      </label>
      {error && <p className="form-error">{error}</p>}
      <button disabled={busy}>Create club</button>
    </form>
  );
}
