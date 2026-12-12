"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { PublicUser } from "@relay/shared";
import { api, ApiRequestError } from "./api";
import { clearOfflineData, unsentEdits } from "./offline-store";

const KEY = "relay-user";

/** The signed-in user, or null while loading. Sends you to the login page if there is none. */
export function useUser(): PublicUser | null {
  const router = useRouter();
  const [user, setUser] = useState<PublicUser | null>(null);

  useEffect(() => {
    // The httpOnly cookie rides along automatically; this code can't read it, it can only ask.
    api.me().then(
      ({ user }) => {
        localStorage.setItem(KEY, JSON.stringify(user));
        setUser(user);
      },
      (err: unknown) => {
        if (err instanceof ApiRequestError && err.status === 401) {
          router.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
          return;
        }
        // Offline: carry on as whoever was signed in last. This grants nothing, it only decides
        // what to show: the server checks the cookie again before accepting anything.
        const saved = localStorage.getItem(KEY);
        if (saved) setUser(JSON.parse(saved) as PublicUser);
      },
    );
  }, [router]);

  return user;
}

export function useSignOut(): () => Promise<void> {
  const router = useRouter();
  return async () => {
    const unsent = await unsentEdits();
    if (
      unsent > 0 &&
      !confirm(`${unsent} of your edits haven't been sent yet and will be lost. Sign out anyway?`)
    ) {
      return;
    }
    await api.logout();
    localStorage.removeItem(KEY);
    await clearOfflineData();
    router.replace("/login");
  };
}
