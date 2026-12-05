import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCaseStudy, titleSlug } from "../src/content/caseStudyFormat";
import type { CaseStudy } from "../src/content/types";
import { CASE_STUDIES_DIR, indexModule, loadCaseStudies, renderCaseStudy } from "./caseStudies";

const caseStudy: CaseStudy = {
  slug: "design-a-url-shortener",
  title: "Design a URL shortener",
  summary: "S.",
  date: "2026-12-05",
  tags: [],
  readingMinutes: 1,
  markdown: "## Requirements\n\nSee [the design](#design).\n\n## Design",
};

describe("renderCaseStudy", () => {
  it("lists the ## headings and points in-page anchors at the case study's path", () => {
    const rendered = renderCaseStudy(caseStudy);
    expect(rendered.sections).toEqual([
      { id: "requirements", title: "Requirements" },
      { id: "design", title: "Design" },
    ]);
    expect(rendered.html).toContain('<a href="case-study/design-a-url-shortener/#design">the design</a>');
  });
});

describe("indexModule", () => {
  it("carries the entries without bodies and imports each body as its own module", () => {
    const source = indexModule([caseStudy]);
    expect(source).toContain('"title":"Design a URL shortener"');
    expect(source).not.toContain("markdown");
    expect(source).not.toContain("Requirements");
    expect(source).toContain('["design-a-url-shortener", () => import("virtual:case-study/design-a-url-shortener")]');
  });
});

describe("case-studies/", () => {
  it("has only valid case studies", () => {
    expect(loadCaseStudies().errors).toEqual([]);
  });

  it("has a valid template", () => {
    const text = readFileSync(path.join(CASE_STUDIES_DIR, "_template.md"), "utf8");
    const title = text.match(/^title: (.+)$/m)![1];
    const result = parseCaseStudy(`${titleSlug(title)}.md`, text);
    expect(result.ok || result.errors).toBe(true);
  });
});
