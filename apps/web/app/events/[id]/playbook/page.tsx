"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { PlaybookDetail } from "@relay/shared";
import { TopBar } from "@/components/TopBar";
import { api, errorMessage } from "@/lib/api";
import { useUser } from "@/lib/use-user";

export default function PlaybookPage() {
  const { id } = useParams<{ id: string }>();
  const user = useUser();
  const [detail, setDetail] = useState<PlaybookDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    // It's written by a background job, so right after closing the event it may not exist yet.
    const load = () =>
      api.playbook(id).then(
        (result) => {
          if (cancelled) return;
          if (result) setDetail(result);
          else timer = setTimeout(() => void load(), 1_500);
        },
        (err: unknown) => {
          if (!cancelled) setError(errorMessage(err));
        },
      );
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [user, id]);

  if (!user) return <main className="page muted">Loading…</main>;
  return (
    <>
      <TopBar user={user} />
      <main className="page">
        <Link href={`/events/${id}`} className="muted">
          ← Back to the event
        </Link>
        {error && <p className="form-error">{error}</p>}
        {!detail && !error && <p className="muted">Writing the playbook…</p>}
        {detail && <Playbook detail={detail} />}
      </main>
    </>
  );
}

function Playbook({ detail }: { detail: PlaybookDetail }) {
  const { playbook: p, lessons, source, clubId } = detail;
  return (
    <>
      <h1>{p.eventName}: playbook</h1>
      <section className="card">
        <h2>Lessons for next time</h2>
        <ul>
          {lessons.map((lesson, i) => (
            <li key={i}>{lesson}</li>
          ))}
        </ul>
        {source === "ai" && (
          <span className="muted">Written by AI from the numbers on this page.</span>
        )}
      </section>

      <h2>Planned and actual time</h2>
      <p className="muted">Days of work, counting finished tasks only.</p>
      <table>
        <thead>
          <tr>
            <th>Domain</th>
            <th>Finished</th>
            <th>Planned</th>
            <th>Actual</th>
            <th>Late</th>
          </tr>
        </thead>
        <tbody>
          {p.domains.map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td>
              <td>
                {d.finished} of {d.total}
              </td>
              <td>{d.plannedDays}</td>
              <td>{d.actualDays}</td>
              <td>{d.late}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {p.bottlenecks.length > 0 && (
        <>
          <h2>Biggest bottlenecks</h2>
          <ul>
            {p.bottlenecks.map((b, i) => (
              <li key={i}>
                <strong>{b.title}</strong> ({b.domain}) kept {b.blockedTasks} task
                {b.blockedTasks === 1 ? "" : "s"} waiting, {b.daysOthersWaited} days in total
              </li>
            ))}
          </ul>
        </>
      )}
      {p.lateHandoffs.length > 0 && (
        <>
          <h2>Late handoffs</h2>
          <ul>
            {p.lateHandoffs.map((h) => (
              <li key={`${h.from}>${h.to}`}>
                {h.from} → {h.to}: late {h.late} of {h.total} times
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Template</h2>
      <p className="muted">
        {p.template.tasks.length} tasks and {p.template.handoffs.length} handoffs. To reuse them,
        choose this playbook under “Start from” when you{" "}
        <Link href={`/clubs/${clubId}`}>create an event</Link>.
      </p>
      <ol>
        {p.template.tasks.map((t, i) => (
          <li key={i}>
            {t.title}{" "}
            <span className="muted">
              {t.plannedDays} day{t.plannedDays === 1 ? "" : "s"}
              {t.dueDaysBefore !== null &&
                (t.dueDaysBefore >= 0
                  ? `, due ${t.dueDaysBefore} days before the event`
                  : `, due ${-t.dueDaysBefore} days after the event`)}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
