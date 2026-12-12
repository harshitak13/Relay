"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type MouseEvent } from "react";
import { validateRegistration, type ValidationErrors } from "@relay/shared";
import { api, ApiRequestError } from "@/lib/api";

type Mode = "login" | "register";

/**
 * Where to go after signing in (e.g. back to an invite link). Only paths on THIS site: otherwise
 * /login?next=https://evil.example would make our login page a stepping stone for phishing.
 */
function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next") ?? "";
  return /^\/(?![/\\])/.test(next) ? next : "/dashboard";
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<ValidationErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (mode === "register") {
      // Same function the server runs, imported from @relay/shared.
      const errors = validateRegistration({ email, name, password });
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) return;
    }

    setSubmitting(true);
    try {
      if (mode === "register") await api.register({ email, name, password });
      else await api.login({ email, password });
      router.replace(nextPath());
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setFieldErrors((err.body.fields ?? {}) as ValidationErrors);
        setFormError(err.body.error);
      } else {
        setFormError("Could not reach the server. Is it running?");
      }
    } finally {
      setSubmitting(false);
    }
  }

  /** Switching between "sign in" and "create account" must not forget the invite link. */
  const keepNext = (path: string) => (e: MouseEvent) => {
    e.preventDefault();
    router.push(path + location.search);
  };

  const isRegister = mode === "register";

  return (
    <main className="auth-page">
      <form className="card" onSubmit={onSubmit} noValidate>
        <h1>{isRegister ? "Create your Relay account" : "Sign in to Relay"}</h1>

        <label>
          Email
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {fieldErrors.email && <span className="field-error">{fieldErrors.email}</span>}
        </label>

        {isRegister && (
          <label>
            Name
            <input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            {fieldErrors.name && <span className="field-error">{fieldErrors.name}</span>}
          </label>
        )}

        <label>
          Password
          <input
            type="password"
            autoComplete={isRegister ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {fieldErrors.password && <span className="field-error">{fieldErrors.password}</span>}
        </label>

        {formError && <p className="form-error">{formError}</p>}

        <button type="submit" disabled={submitting}>
          {submitting ? "…" : isRegister ? "Create account" : "Sign in"}
        </button>

        <p className="muted">
          {isRegister ? (
            <>
              Already have an account?{" "}
              <Link href="/login" onClick={keepNext("/login")}>
                Sign in
              </Link>
            </>
          ) : (
            <>
              New here?{" "}
              <Link href="/register" onClick={keepNext("/register")}>
                Create an account
              </Link>
            </>
          )}
        </p>
      </form>
    </main>
  );
}
