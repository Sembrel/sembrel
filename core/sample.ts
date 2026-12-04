export const sampleFiles: Record<string, string> = {
  "README.md": `# Fieldnotes

Fieldnotes is a small reference repository for keeping field observations.
An entry is private by default and can be published explicitly.
`,
  "package.json": `{
  "name": "fieldnotes",
  "dependencies": { "next": "16.2.0", "react": "19.2.0", "@prisma/client": "6.19.0" }
}`,
  "app/notes/page.tsx": `import { listNotes } from "../../lib/notes";

export default async function NotesPage() {
  const notes = await listNotes();
  return <ul>{notes.map(note => <li key={note.id}>{note.title}</li>)}</ul>;
}`,
  "app/notes/[id]/page.tsx": `import { getNote } from "../../../lib/notes";

export default async function NotePage({ params }) {
  const { id } = await params;
  const note = await getNote(id);
  return <article>{note?.body}</article>;
}`,
  "app/api/notes/route.ts": `import { createNote, listNotes } from "../../../lib/notes";

export async function GET() {
  return Response.json(await listNotes());
}

export async function POST(request: Request) {
  const { title, body } = await request.json();
  return Response.json(await createNote(title, body), { status: 201 });
}`,
  "lib/notes.ts": `import { db } from "./storage";

export function createNote(title: string, body: string) {
  return db.note.create({ data: { title, body, published: false } });
}

export function listNotes() {
  return db.note.findMany({ where: { published: true } });
}

export function getNote(id: string) {
  return db.note.findFirst({ where: { id, published: true } });
}`,
  "lib/storage.ts": `import { PrismaClient } from "@prisma/client";

export const db = new PrismaClient();`,
  "prisma/schema.prisma": `model Note {
  id        String  @id @default(uuid())
  title     String
  body      String
  published Boolean @default(false)
}`,
  "docs/decisions/001-private-by-default.md": `# Private by default

New notes are drafts. Publication must be deliberate to keep incomplete
or sensitive observations out of public listings.
`,
};
