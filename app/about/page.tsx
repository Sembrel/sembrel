import { mode } from "../../core/config.ts";
import { Site } from "../site.tsx";

export const metadata = {
  title: { absolute: "Sembrel — Software understood." },
  description: "Sembrel is free and open-source software under AGPL-3.0-only. Connect implementation, product intent, architecture, and verification evidence on your machine.",
};
export const dynamic = "force-dynamic";

export default function About() {
  const hosted = mode() === "hosted";
  return <Site signIn={hosted ? "/api/github/signin" : null} primary={{ href: "/", label: hosted ? "Open Sembrel" : "Open workspace" }} />;
}
