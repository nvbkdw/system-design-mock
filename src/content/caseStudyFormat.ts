// Parser and validator for case-studies/*.md. Pure functions with no Node or
// DOM dependencies, shared by the Vite plugin and the tests.
//
// Format: front matter with `title`, `summary` and `date` (plus optional `tags`
// and `author`), then the body (see documentFormat.ts). The URL slug is the
// title in kebab-case, and the file must be named "<slug>.md". Changing a title
// therefore shows up as a file rename, because it moves the page to a new URL.
import { parseDocument, requiredText } from "./documentFormat";
import { TAG_PATTERN } from "./questionFormat";
import type { CaseStudy, CaseStudyEntry } from "./types";

const FIELDS = new Set(["title", "summary", "date", "tags", "author"]);
const LIMITS = { title: 100, summary: 240, maxTags: 4 };
const WORDS_PER_MINUTE = 220;

export type CaseStudyResult = { ok: true; caseStudy: CaseStudy } | { ok: false; errors: string[] };

/** The URL slug for a title: "Discord's message store, v2" → "discords-message-store-v2". */
export function titleSlug(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // "é" → "e"
    .toLowerCase()
    .replace(/['’]/g, "") // "discord's" → "discords", not "discord-s"
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** A real calendar date written as YYYY-MM-DD. */
const isIsoDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

/** Reading time at 220 words a minute, counting prose only (code and diagrams are skipped). */
export function readingMinutes(markdown: string): number {
  const words = markdown
    .replace(/```[\s\S]*?```/g, "")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

export function parseCaseStudy(file: string, text: string): CaseStudyResult {
  const errors: string[] = [];
  const doc = parseDocument(text, FIELDS, errors);
  if (!doc) return { ok: false, errors };
  const { meta, markdown } = doc;

  const title = requiredText(meta, "title", LIMITS.title, errors);
  const summary = requiredText(meta, "summary", LIMITS.summary, errors);
  const slug = titleSlug(title);
  if (title && !slug) errors.push("title needs a letter or digit to make its URL");
  else if (slug && file !== `${slug}.md`) errors.push(`file name must match the title; rename it to "${slug}.md"`);

  const { date, tags = [], author } = meta;
  if (typeof date !== "string" || !isIsoDate(date)) errors.push("date must be a real date written YYYY-MM-DD, e.g. date: 2026-12-05");
  if (!Array.isArray(tags) || tags.length > LIMITS.maxTags) {
    errors.push(`tags must be a list of up to ${LIMITS.maxTags} items, e.g. tags: [storage, streaming]`);
  } else {
    for (const tag of tags) {
      if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) errors.push(`tag "${tag}" must be lowercase, max 24 chars`);
    }
  }
  if (author !== undefined && (typeof author !== "string" || !author)) errors.push("author must be a non-empty string");

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    caseStudy: {
      slug,
      title,
      summary,
      date: date as string,
      tags: tags as string[],
      ...(author !== undefined && { author: author as string }),
      readingMinutes: readingMinutes(markdown),
      markdown,
    },
  };
}

/** Newest first; same-day case studies by title. */
export const compareCaseStudies = (a: CaseStudyEntry, b: CaseStudyEntry) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title);

export interface CaseStudiesResult {
  caseStudies: CaseStudy[];
  /** "case-studies/<file>: <message>" for every problem found. */
  errors: string[];
}

/** Parses a set of files (name → contents), newest first. Files starting with "_" (templates, drafts) are skipped. */
export function parseCaseStudies(files: Record<string, string>): CaseStudiesResult {
  const caseStudies: CaseStudy[] = [];
  const errors: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith(".md") || file.startsWith("_")) continue;
    const result = parseCaseStudy(file, text);
    if (result.ok) caseStudies.push(result.caseStudy);
    else errors.push(...result.errors.map((e) => `case-studies/${file}: ${e}`));
  }
  return { caseStudies: caseStudies.sort(compareCaseStudies), errors };
}
