"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ClubDetail, Domain, PlaybookSummary } from "@relay/shared";
import { TopBar } from "@/components/TopBar";
import { api, errorMessage } from "@/lib/api";
import { formatDate, today } from "@/lib/format";
import { useUser } from "@/lib/use-user";

/** Runs an API call and shows its error, or puts the updated club on screen. */
type Act = (action: () => Promise<ClubDetail>) => Promise<boolean>;

export default function ClubPage() {
  const { id } = useParams<{ id: string }>();
  const user = useUser();
  const [club, setClub] = useState<ClubDetail | null>(null);
  const [playbooks, setPlaybooks] = useState<PlaybookSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    Promise.all([api.club(id), api.playbooks(id)]).then(
      ([club, playbooks]) => {
        setClub(club);
        setPlaybooks(playbooks);
      },
      (err: unknown) => setError(errorMessage(err)),
    );
  }, [user, id]);

  const act = useCallback<Act>(async (action) => {
    setError(null);
    try {
      setClub(await action());
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }, []);

  if (!user) return <main className="page muted">Loading…</main>;
  const canCreate = club && (club.access.isAdmin || club.access.leadDomainIds.length > 0);

  return (
    <>
      <TopBar user={user} />
      <main className="page">
        <Link href="/dashboard" className="muted">
          ← All clubs
        </Link>
        {error && <p className="form-error">{error}</p>}
        {!club && !error && <p className="muted">Loading…</p>}
        {club && (
          <>
            <h1>{club.name}</h1>
            <h2>Events</h2>
            {club.events.length === 0 && <p className="muted">No events yet.</p>}
            <div className="tiles">
              {club.events.map((event) => (
                <Link key={event.id} href={`/events/${event.id}`} className="card tile">
                  <strong>{event.name}</strong>
                  <span className="muted">{formatDate(event.eventDate)}</span>
                  {event.status === "closed" && <span className="pill">Closed</span>}
                </Link>
              ))}
            </div>
            {canCreate && <CreateEvent clubId={club.id} playbooks={playbooks} />}
            <Domains club={club} act={act} />
            <Members club={club} act={act} onError={setError} />
          </>
        )}
      </main>
    </>
  );
}

function CreateEvent({ clubId, playbooks }: { clubId: string; playbooks: PlaybookSummary[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      const { id } = await api.createEvent(clubId, {
        name,
        eventDate,
        fromEventId: from || undefined,
      });
      router.push(`/events/${id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <form className="card form" onSubmit={onSubmit}>
      <h3>New event</h3>
      <div className="row">
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="SellFiesta 2027"
            maxLength={80}
            required
          />
        </label>
        <label>
          Date
          <input
            type="date"
            value={eventDate}
            min={today()}
            onChange={(e) => setEventDate(e.target.value)}
            required
          />
        </label>
        {playbooks.length > 0 && (
          <label>
            Start from
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">A blank event</option>
              {playbooks.map((p) => (
                <option key={p.eventId} value={p.eventId}>
                  {p.eventName} (playbook)
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {from && (
        <p className="muted">
          Copies last time&apos;s tasks and handoffs, shifts every due date to fit the new date, and
          uses how long things really took.
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      <button>Create event</button>
    </form>
  );
}

function Domains({ club, act }: { club: ClubDetail; act: Act }) {
  const [name, setName] = useState("");
  return (
    <section>
      <h2>Domains</h2>
      <div className="tiles">
        {club.domains.map((domain) => (
          <DomainCard key={domain.id} club={club} domain={domain} act={act} />
        ))}
      </div>
      {club.access.isAdmin && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.addDomain(club.id, name)).then((ok) => ok && setName(""));
          }}
        >
          <input
            aria-label="New domain name"
            placeholder="Add a domain"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <button className="secondary">Add</button>
        </form>
      )}
    </section>
  );
}

function DomainCard({ club, domain, act }: { club: ClubDetail; domain: Domain; act: Act }) {
  const { isAdmin, leadDomainIds } = club.access;
  const canManage = isAdmin || leadDomainIds.includes(domain.id);
  const nameOf = (userId: string) => club.members.find((m) => m.userId === userId)?.name ?? "?";
  const outside = club.members.filter((m) => !domain.members.some((d) => d.userId === m.userId));

  return (
    <div className="card tile" style={{ borderTop: `4px solid ${domain.color}` }}>
      <strong>{domain.name}</strong>
      {domain.members.length === 0 && <span className="muted">Nobody yet</span>}
      <ul className="plain-list">
        {domain.members.map(({ userId, isLead }) => (
          <li key={userId}>
            <span>
              {nameOf(userId)} {isLead && <span className="pill">Lead</span>}
            </span>
            <span>
              {isAdmin && (
                <button
                  className="link"
                  onClick={() =>
                    void act(() => api.setDomainMember(club.id, domain.id, userId, !isLead))
                  }
                >
                  {isLead ? "Remove as lead" : "Make lead"}
                </button>
              )}
              {canManage && (isAdmin || !isLead) && (
                <button
                  className="link"
                  aria-label={`Remove ${nameOf(userId)} from ${domain.name}`}
                  onClick={() => void act(() => api.removeDomainMember(club.id, domain.id, userId))}
                >
                  ✕
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {canManage && outside.length > 0 && (
        <select
          aria-label={`Add someone to ${domain.name}`}
          value=""
          onChange={(e) => {
            const userId = e.target.value;
            void act(() => api.setDomainMember(club.id, domain.id, userId, false));
          }}
        >
          <option value="">Add a member…</option>
          {outside.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function Members({
  club,
  act,
  onError,
}: {
  club: ClubDetail;
  act: Act;
  onError: (message: string) => void;
}) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const { isAdmin, userId: me } = club.access;

  async function remove(userId: string, name: string) {
    if (!confirm(userId === me ? `Leave ${club.name}?` : `Remove ${name} from ${club.name}?`)) {
      return;
    }
    try {
      await api.removeMember(club.id, userId);
      if (userId === me) router.replace("/dashboard");
      else await act(() => api.club(club.id));
    } catch (err) {
      onError(errorMessage(err));
    }
  }

  async function copyInvite() {
    const link = `${location.origin}/join/${club.inviteToken}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      prompt("Copy this invite link:", link);
    }
  }

  return (
    <section>
      <h2>Members</h2>
      {isAdmin && (
        <p>
          <button onClick={() => void copyInvite()}>
            {copied ? "Copied" : "Copy invite link"}
          </button>{" "}
          <button
            className="link"
            onClick={() => {
              if (confirm("Make a new link? The old one will stop working.")) {
                void act(() => api.newInvite(club.id));
              }
            }}
          >
            Replace link
          </button>
        </p>
      )}
      <ul className="card plain-list">
        {club.members.map((m) => (
          <li key={m.userId}>
            <span>
              {m.name} <span className="muted">{m.email}</span>{" "}
              {m.isAdmin && <span className="pill">Admin</span>}
            </span>
            <span>
              {isAdmin && (
                <button
                  className="link"
                  onClick={() => void act(() => api.setAdmin(club.id, m.userId, !m.isAdmin))}
                >
                  {m.isAdmin ? "Remove as admin" : "Make admin"}
                </button>
              )}
              {(isAdmin || m.userId === me) && (
                <button className="link" onClick={() => void remove(m.userId, m.name)}>
                  {m.userId === me ? "Leave" : "Remove"}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
