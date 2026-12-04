import { mode } from "../../core/config.ts";
import { Site } from "../site.tsx";

export const metadata = {
  title: { absolute: "Sembrel — Software understood." },
  description: "Sembrel connects implementation, product intent, architectural decisions, and verification evidence into a living model of your software.",
};
export const dynamic = "force-dynamic";

export default function About() {
  const hosted = mode() === "hosted";
  return <Site signIn={hosted ? "/api/github/signin" : null} primary={{ href: "/", label: hosted ? "Open Sembrel" : "Open workspace" }} />;
}
