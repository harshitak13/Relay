import { toDays } from "@relay/shared";

export const formatDate = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** "2.5 days", "3 hours", "just now" */
export function formatDuration(ms: number): string {
  const days = toDays(ms);
  if (days >= 1) return `${days} day${days === 1 ? "" : "s"}`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 1 ? `${minutes} min` : "less than a minute";
}

/** Today in the user's own time zone, as YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString("en-CA");

const CURSOR_COLORS = ["#d6409f", "#f76b15", "#30a46c", "#8e4ec6", "#0797b9", "#e5484d"];
export function colorFor(id: string): string {
  let sum = 0;
  for (const char of id) sum += char.charCodeAt(0);
  return CURSOR_COLORS[sum % CURSOR_COLORS.length]!;
}
