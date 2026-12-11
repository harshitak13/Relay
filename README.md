# Relay

Real-time collaboration for student clubs: live task handoffs between domains, a dependency
"Stuck Map", offline sync, and AI catch-up summaries. A learning project in backend and distributed
systems, built phase by phase. See [docs/CONCEPTS.md](docs/CONCEPTS.md) for the concepts behind
each piece.

## Layout

```
apps/server       Node + TypeScript API (Express; WebSockets from Phase 2)
apps/web          Next.js App Router frontend
packages/shared   Types and logic shared by both apps
docs/             CONCEPTS.md: revision notes per phase
```

## Run it locally

Requires Node 22+ and Docker Desktop.

```bash
npm install
cp .env.example .env        # then set JWT_SECRET to a long random string
docker compose up -d --wait # Postgres + Redis
npm run migrate
npm run dev                 # API on :4000, web on http://localhost:3000
```

## Checks

```bash
npm test          # Vitest, all workspaces
npm run typecheck
npm run lint
```

> **Windows note:** `.env` uses `127.0.0.1` rather than `localhost` on purpose. Node prefers the
> IPv6 `::1` for `localhost`, and if another program is listening on `::1:5432` the connection
> goes there instead of to Docker.
