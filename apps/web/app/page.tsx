import { redirect } from "next/navigation";

// The dashboard decides whether you're signed in and sends you to /login if not.
export default function Home() {
  redirect("/dashboard");
}
