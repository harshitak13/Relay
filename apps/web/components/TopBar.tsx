"use client";

import Link from "next/link";
import type { PublicUser } from "@relay/shared";
import { useSignOut } from "@/lib/use-user";

export function TopBar({ user }: { user: PublicUser }) {
  const signOut = useSignOut();
  return (
    <header className="topbar">
      <Link href="/dashboard" className="brand">
        Relay
      </Link>
      <span className="muted">{user.name}</span>
      <button className="secondary small" onClick={() => void signOut()}>
        Sign out
      </button>
    </header>
  );
}
