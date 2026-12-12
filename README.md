# Relay

Real-time collaboration for student clubs. Each club has domains (Content, Design, Marketing...),
each event has one shared task board, and tasks are linked by **handoffs**: "Design can't start the
poster until Content finishes the copy."

- **Live board**: edits, presence, cursors and typing appear for everyone at once.
- **Stuck map**: the tasks as a graph, with who is blocking whom, for how long, and the critical path.
- **Works offline**: edits are stored on the device and merged on reconnect.
- **Catch me up**: up to three lines on what changed while you were away.
- **Playbooks**: closing an event turns it into a template and lessons for next year.
- **Survives a crashed server**: events move to another server and no confirmed edit is lost.

The sync engine is written from scratch, with no CRDT or sync library.

## Run it locally

Requires Node 22+ and Docker Desktop.

```bash
npm install
cp .env.example .env        # then set JWT_SECRET to a long random string
docker compose up -d --wait # Postgres + Redis
npm run dev                 # API on :4000, web on http://localhost:3000
```

The server applies database migrations when it starts. To try it: register, create a club, create an
event, then open the club's invite link in a private window and join as a second person.

`ANTHROPIC_API_KEY` is optional. With it, Claude writes the summaries and lessons; without it, the
app writes them with fixed rules.

## How an edit travels

```
browser ──ws──> any server ──Redis──> the server that OWNS the event
                                        1. seen this opId before? -> same answer again
                                        2. allowed? (rules + roles)
                                        3. INSERT into the log as the next seq (Postgres)
                                        4. publish on Redis ──> all servers ──ws──> all browsers
```

The append-only `operations` table is the source of truth. There is no `tasks` table: a task is what
you get by replaying the log, and the browser and server run the same `applyOp` to do it.

| To understand...                    | Read                                                        |
| ----------------------------------- | ----------------------------------------------------------- |
| Operations and conflict rules       | `packages/shared/src/ops.ts`, `state.ts`, `hlc.ts`          |
| Offline queue, resend, gap handling | `packages/shared/src/sync-client.ts`                        |
| Ordering and storing edits          | `apps/server/src/events/owner.ts`, `store.ts`               |
| WebSocket rooms                     | `apps/server/src/realtime/hub.ts`                           |
| Ownership and failover              | `apps/server/src/cluster/`                                  |
| Graph algorithms                    | `packages/shared/src/graph.ts`                              |
| Summaries and playbooks             | `apps/server/src/insights/`, `packages/shared/src/facts.ts` |

## Checks

```bash
npm test          # needs Postgres and Redis running; uses its own relay_test database
npm run typecheck
npm run lint
```

## Three servers, and killing one

```bash
npm run chaos                # 3 server processes on this machine
npm run scale:up             # 3 servers + web behind Nginx on http://localhost:8080
npm run chaos -- --docker    # the same demo through Nginx
npm run loadtest             # k6; set the VUS environment variable to change the user count
npm run scale:down
```

The chaos script has 50 bots edit one event, kills the server that owns it, starts it again, then
compares the bots' edits with the log and every bot's final state with a replay of it.

### Measured results

One laptop running everything at once (clients, 3 servers, Nginx, Postgres, Redis), so treat these
as a check that the design works, not as a capacity limit.

| Chaos demo            | Edits made | In the log | Lost | Duplicated | Longest pause in saving |
| --------------------- | ---------- | ---------- | ---- | ---------- | ----------------------- |
| 3 processes           | 3,333      | 3,333      | 0    | 0          | 4.6 s                   |
| Docker, through Nginx | 3,029      | 3,029      | 0    | 0          | 3.8 s                   |

| k6: 300 users, 10 events, 1 edit/s each, 60 s |                                     |
| --------------------------------------------- | ----------------------------------- |
| Edits saved / refused                         | 16,500 / 0 (about 265/s)            |
| Edit confirmed as saved                       | median 15 ms, p95 38 ms, max 1.02 s |
| Edit visible to another user                  | p95 36 ms                           |
| Updates delivered                             | about 7,900/s                       |

## Known limits

- Saving to an event pauses for a few seconds when its owner crashes (the lease has to expire).
  Edits made meanwhile wait in the browser.
- Postgres and Redis are single instances. They are the remaining single points of failure.
- Beyond `localhost` it needs HTTPS: secure cookies, service workers and `crypto.randomUUID` all
  require it.
- There is no rate limit on login attempts, email verification or password reset yet.

> **Windows note:** `.env` uses `127.0.0.1` rather than `localhost` on purpose. Node prefers the
> IPv6 `::1` for `localhost`, and if another program is listening on `::1:5432` the connection
> goes there instead of to Docker.
