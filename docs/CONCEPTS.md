# Relay: Concepts

Revision notes tied to the code. Each entry: what it is, where it lives, one interview question.

---

## Phase 0: Setup & Auth

### Monorepo with npm workspaces

**What:** One repo, several packages (`apps/web`, `apps/server`, `packages/shared`). npm links
them, so `import { PublicUser } from "@relay/shared"` works in both apps with no publishing.
Both apps import the shared package's TypeScript source directly, so if the server changes a type,
the web app fails to compile right away.

**Where:** root `package.json` (`workspaces`), `packages/shared/src/`, `apps/web/next.config.ts`
(`transpilePackages`).

**Q:** Why put API types in a shared package instead of copying them into each app?
**A:** One source of truth. Copies drift: the server renames a field, the client still reads the old
name, and you get `undefined` at runtime instead of a compile error. With a shared package the
mismatch is a build failure. This matters even more from Phase 4, when the operation format is the
contract between every client and every server.

### Password hashing (bcrypt)

**What:** Store `bcrypt(password + random salt)`, never the password. bcrypt is _deliberately slow_
(cost 12 ≈ 4096 rounds), so a leaked table can only be brute-forced at a few guesses per second per
user. The salt means identical passwords get different hashes (rainbow tables don't work). Login for
an unknown email still runs bcrypt against a dummy hash so response time doesn't reveal which emails
exist (_user enumeration via timing_). bcrypt ignores bytes beyond 72, so we reject longer passwords.

**Where:** `apps/server/src/auth/password.ts`, tests in `apps/server/test/password.test.ts`.

**Q:** Why bcrypt/argon2 for passwords but plain SHA-256 for refresh tokens?
**A:** Slowness only helps when the input is _guessable_. Passwords are low-entropy, so attackers
try likely ones, and a slow hash makes each guess expensive. A refresh token is 256 random bits:
there's nothing to guess, so a fast hash is enough to make a DB leak useless, and it keeps lookups
cheap.

### JWT access tokens + refresh tokens

**What:** A JWT is `header.payload.signature`. The server signs `{sub: userId, sid, exp}` with a
secret and can later verify it **without a database lookup** (stateless). The catch: you can't revoke
a JWT, so it stays valid until `exp`. The fix is two tokens:

- **access token**: JWT, 15 min, checked on every request with no DB lookup
- **refresh token**: random string, 30 days, its hash stored in the `sessions` table; when the
  access token expires the server checks the refresh token against the DB and issues a fresh access
  token. Logout sets `revoked_at`, which kills the refresh token immediately.

We also pin `algorithms: ["HS256"]` on verify, which blocks the `"alg": "none"` forgery.

**Where:** `apps/server/src/auth/tokens.ts`, `apps/server/src/auth/sessions.ts` (`resolveSession`),
`apps/server/migrations/001_users.sql` (`sessions`). Tests: `apps/server/test/tokens.test.ts`.

**Q:** A user clicks "log out", but an attacker already copied their access token. What can the
attacker do, and for how long?
**A:** They can keep using the access token until it expires, up to 15 minutes, because JWTs are
verified by signature alone and logout only revokes the refresh token's DB row. They can't get a new
access token after that, because the refresh token is revoked. To close the window entirely you'd
check `sid` against a denylist on every request (e.g. in Redis), which trades away some of the
"stateless" benefit. That trade-off is the core of the question.

### httpOnly, SameSite cookies (vs localStorage)

**What:** Tokens live in cookies with `httpOnly` (page JS can't read them, so XSS can't steal them)
and `SameSite=Lax` (the browser won't attach them to cross-site POSTs, so CSRF is blocked). `Secure`
(HTTPS only) is enabled in production. The Next.js dev server proxies `/api/*` to the Node server,
so the browser sees one origin: no CORS, and cookies just work.

**Where:** `cookieOptions()` in `apps/server/src/auth/sessions.ts`; `rewrites()` in
`apps/web/next.config.ts`.

**Q:** Why not store the JWT in localStorage and send it as an `Authorization` header?
**A:** Any script on the page can read localStorage, so one XSS bug (a malicious npm package, an
unescaped string) can exfiltrate the token and use it from anywhere. An httpOnly cookie can't be
read by JS. XSS could still _make requests_ while the victim has the page open, but it can't steal
the token for later. The cost of cookies is CSRF exposure, which `SameSite=Lax` plus JSON-only
endpoints address.

### Database migrations (+ advisory locks)

**What:** Schema changes are numbered SQL files applied in order, each once, each in its own
transaction. The `schema_migrations` table records which ones have run. A Postgres **advisory lock**
makes sure that when several server instances start at once (Phase 7), only one runs migrations at a
time. Notice the idea: an _append-only log_ plus a record of _how far it's been applied_. Phase 4's
operation log and `lastSeenSeq` work the same way.

**Where:** `apps/server/src/migrate.ts`, `apps/server/migrations/`.

**Q:** Three instances of your server boot simultaneously and each runs migrations on startup.
What can go wrong and how do you prevent it?
**A:** Two could both see "002 not applied" and run it at the same time, giving duplicate-object
errors, or worse, a half-applied data migration. Use a single shared lock: `pg_advisory_lock(id)`
blocks the others until the first finishes, and then they see 002 already recorded and skip it.
(Alternative: run migrations as a separate deploy step, never at app startup.)

### Uniqueness belongs in the database (race conditions)

**What:** "Check whether the email exists, then insert" has a race: two concurrent sign-ups can both
pass the check. The `UNIQUE` index makes the database reject the second insert atomically, and we
turn Postgres error `23505` into a clean 409.

**Where:** `createUser()` in `apps/server/src/users.ts`; `users_email_key` in `001_users.sql`.

**Q:** Why isn't `if (await findUserByEmail(email)) return 409;` enough?
**A:** It's a check-then-act race (TOCTOU, "time of check to time of use"). Between the SELECT and
the INSERT another request can insert the same email. Only the database can make "check and insert"
atomic, via a unique constraint (or a transaction at SERIALIZABLE isolation).

### Validate on the server, share the rules with the client

**What:** `validateRegistration` lives in `@relay/shared`. The web app calls it for instant
feedback; the server calls it again because the server is the real security boundary (anyone can
skip the UI and `curl` the API). TypeScript types don't exist at runtime, so the server also checks
that JSON fields really are strings (`stringFields` in `routes.ts`).

**Where:** `packages/shared/src/validation.ts`, `apps/server/src/auth/routes.ts`,
`apps/web/components/AuthForm.tsx`.

**Q:** If the client already validates the form, why validate again on the server?
**A:** The client is under the user's control: they can disable JS, edit the bundle, or call the
API directly. Client validation is for UX; server validation is for correctness and security.
Sharing the code just keeps both sets of rules identical.
