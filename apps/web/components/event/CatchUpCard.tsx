"use client";

import { useEffect, useState } from "react";
import type { CatchUp, ClientMessage } from "@relay/shared";
import { api } from "@/lib/api";

const AWAY_MS = 30 * 60_000;

/**
 * Asks "what did I miss?" and only AFTER that starts telling the server "I've seen everything".
 * The other way round, opening the page would mark the changes as seen before they were shown.
 */
export function CatchUpCard({
  eventId,
  online,
  confirmedSeq,
  send,
}: {
  eventId: string;
  online: boolean;
  confirmedSeq: number;
  send: (message: ClientMessage) => void;
}) {
  const [asked, setAsked] = useState(false);
  const [catchUp, setCatchUp] = useState<CatchUp | null>(null);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (!online || asked) return;
    let cancelled = false;
    api.startCatchUp(eventId).then(
      (result) => {
        if (cancelled) return;
        if (result) setCatchUp(result);
        setAsked(true);
      },
      () => {}, // try again after the next reconnect
    );
    return () => {
      cancelled = true;
    };
  }, [eventId, online, asked]);

  // The plain summary is there at once; swap in the AI version when the background job is done.
  const pendingId = catchUp?.status === "pending" ? catchUp.id : null;
  useEffect(() => {
    if (!pendingId) return;
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls > 30) return clearInterval(timer);
      api.catchUp(pendingId).then(
        (result) => {
          if (result.status === "ready") {
            setCatchUp((current) => (current?.id === pendingId ? result : current));
          }
        },
        () => {},
      );
    }, 2_000);
    return () => clearInterval(timer);
  }, [pendingId]);

  // A tab in the background isn't being looked at. Coming back after half an hour counts as
  // returning, even though the page was never closed.
  useEffect(() => {
    let hiddenAt = 0;
    const onChange = () => {
      setVisible(!document.hidden);
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) setAsked(false);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => {
    if (!asked || !online || !visible || confirmedSeq === 0) return;
    const timer = setTimeout(() => send({ t: "seen", seq: confirmedSeq }), 1_000);
    return () => clearTimeout(timer);
  }, [asked, online, visible, confirmedSeq, send]);

  if (!catchUp) return null;
  return (
    <section className="card catchup">
      <div className="panel-top">
        <h2>While you were away</h2>
        <button className="link" onClick={() => setCatchUp(null)}>
          Got it
        </button>
      </div>
      <ul>
        {catchUp.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {catchUp.status === "pending" && <span className="muted">Writing a better summary…</span>}
      {catchUp.source === "ai" && (
        <span className="muted">Written by AI from the event&apos;s change log.</span>
      )}
    </section>
  );
}
