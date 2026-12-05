// Parser and validator for tutorials/*.md. Pure functions with no Node or DOM
// dependencies, shared by the Vite plugin and the tests.
//
// Format: the file name is "<NN>-<id>.md", where NN is the chapter number
// (its position in the book) and <id> the URL slug, so chapters can be
// reordered without breaking links. A front matter block with `title` and
// `summary` is followed by the chapter body (see documentFormat.ts).
import { parseDocument, requiredText } from "./documentFormat";
import type { Chapter } from "./types";

const FIELDS = new Set(["title", "summary"]);
const FILE_PATTERN = /^(\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const LIMITS = { title: 80, summary: 240 };

export type ChapterResult = { ok: true; chapter: Chapter } | { ok: false; errors: string[] };

export function parseChapter(file: string, text: string): ChapterResult {
  const name = file.match(FILE_PATTERN);
  if (!name) return { ok: false, errors: ['file name must be "<NN>-<kebab-case-id>.md", e.g. 01-interview-format.md'] };

  const errors: string[] = [];
  const doc = parseDocument(text, FIELDS, errors);
  if (!doc) return { ok: false, errors };
  const title = requiredText(doc.meta, "title", LIMITS.title, errors);
  const summary = requiredText(doc.meta, "summary", LIMITS.summary, errors);

  if (errors.length) return { ok: false, errors };
  return { ok: true, chapter: { id: name[2], number: Number(name[1]), title, summary, markdown: doc.markdown } };
}

export interface BookResult {
  chapters: Chapter[];
  /** "tutorials/<file>: <message>" for every problem found. */
  errors: string[];
}

/** Parses a set of files (name → contents) into chapters ordered by number. Files starting with "_" are skipped. */
export function parseTutorialBook(files: Record<string, string>): BookResult {
  const chapters: Chapter[] = [];
  const errors: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith(".md") || file.startsWith("_")) continue;
    const result = parseChapter(file, text);
    if (result.ok) chapters.push(result.chapter);
    else errors.push(...result.errors.map((e) => `tutorials/${file}: ${e}`));
  }
  chapters.sort((a, b) => a.number - b.number);
  chapters.forEach((chapter, i) => {
    if (chapter.number !== i + 1) errors.push(`tutorials: chapter numbers must run 1, 2, 3… without gaps or repeats; found ${chapter.number} at position ${i + 1}`);
    if (chapters.findIndex((c) => c.id === chapter.id) !== i) errors.push(`tutorials: duplicate chapter id "${chapter.id}"`);
  });
  return { chapters, errors };
}
