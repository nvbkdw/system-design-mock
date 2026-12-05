// Links in tutorial chapters and case studies must lead to a page of the site,
// and to a heading on it when they name an #anchor. Pages set <base> to the
// site root, so internal links are paths like "q/<id>/" or "tutorials/<id>/#anchor".
import { describe, expect, it } from "vitest";
import { CASE_STUDIES_PATH, TUTORIALS_PATH, caseStudyPath, chapterPath, questionPath } from "../src/content/routes";
import { loadRenderedCaseStudies } from "./caseStudies";
import { loadQuestionBank } from "./questionBank";
import { loadRenderedBook } from "./tutorialBook";

const articles = [
  ...loadRenderedBook().map((c) => ({ path: chapterPath(c.id), html: c.html })),
  ...loadRenderedCaseStudies().map((c) => ({ path: caseStudyPath(c.slug), html: c.html })),
];

/** Every page's path ("" for home) → the ids a link may point at. */
const pages = new Map<string, Set<string>>([
  ...["", TUTORIALS_PATH, CASE_STUDIES_PATH, ...loadQuestionBank().questions.map((q) => questionPath(q.id))].map((p) => [p, new Set<string>()] as const),
  ...articles.map((a) => [a.path, new Set([...a.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))] as const),
]);

function isBroken(href: string): boolean {
  if (/^[a-z]+:/i.test(href)) return false; // external: https:, mailto:
  const [page, anchor] = href.replace(/^\.\//, "").split("#");
  const ids = pages.get(page);
  return !ids || (anchor !== undefined && !ids.has(anchor));
}

describe("links in tutorials and case studies", () => {
  it("lead to existing pages and headings", () => {
    const broken = articles.flatMap((a) => [...a.html.matchAll(/href="([^"]*)"/g)].filter(([, href]) => isBroken(href)).map(([, href]) => `${a.path}: ${href}`));
    expect(broken).toEqual([]);
  });
});
