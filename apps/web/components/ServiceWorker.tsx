"use client";

import { useEffect } from "react";

export function ServiceWorker() {
  useEffect(() => {
    // Not in development: cached files would fight with hot reloading.
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch((err: unknown) => console.warn(err));
  }, []);
  return null;
}
