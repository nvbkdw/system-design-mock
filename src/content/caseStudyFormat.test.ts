import { describe, expect, it } from "vitest";
import { parseCaseStudies, parseCaseStudy, readingMinutes, titleSlug } from "./caseStudyFormat";

const file = (front: string, body = "## Requirements\n\nRedirect fast.") => `---\n${front}\n---\n\n${body}\n`;
const FRONT = "title: Design a URL shortener\nsummary: Short links at scale.\ndate: 2026-12-05";

const errorsOf = (name: string, text: string) => {
  const result = parseCaseStudy(name, text);
  return result.ok ? [] : result.errors;
};

describe("titleSlug", () => {
  it("turns a title into a kebab-case URL slug", () => {
    expect(titleSlug("Design a URL shortener")).toBe("design-a-url-shortener");
    expect(titleSlug("Discord's message store, v2")).toBe("discords-message-store-v2");
    expect(titleSlug("Search & ranking: 10× faster")).toBe("search-ranking-10-faster");
    expect(titleSlug("Café payments")).toBe("cafe-payments");
    expect(titleSlug("???")).toBe("");
  });
});

describe("readingMinutes", () => {
  it("counts prose words at 220 a minute, skipping code and diagrams, and is at least 1", () => {
    expect(readingMinutes("word ".repeat(660))).toBe(3);
    expect(readingMinutes("Short.\n\n```mermaid\n" + "A --> B\n".repeat(1000) + "```")).toBe(1);
    expect(readingMinutes("| a | b |\n|---|---|")).toBe(1);
  });
});

describe("parseCaseStudy", () => {
  it("reads the front matter, derives the slug from the title and estimates reading time", () => {
    const result = parseCaseStudy("design-a-url-shortener.md", file(FRONT + "\ntags: [storage, caching]\nauthor: octocat"));
    expect(result).toEqual({
      ok: true,
      caseStudy: {
        slug: "design-a-url-shortener",
        title: "Design a URL shortener",
        summary: "Short links at scale.",
        date: "2026-12-05",
        tags: ["storage", "caching"],
        author: "octocat",
        readingMinutes: 1,
        markdown: "## Requirements\n\nRedirect fast.",
      },
    });
  });

  it("makes tags and author optional", () => {
    const result = parseCaseStudy("design-a-url-shortener.md", file(FRONT));
    expect(result.ok && result.caseStudy).toMatchObject({ tags: [] });
    expect(result.ok && result.caseStudy).not.toHaveProperty("author");
  });

  it("requires the file to be named after the title", () => {
    expect(errorsOf("url-shortener.md", file(FRONT))).toEqual(['file name must match the title; rename it to "design-a-url-shortener.md"']);
    expect(errorsOf("x.md", file("title: ???\nsummary: S\ndate: 2026-12-05"))).toEqual(["title needs a letter or digit to make its URL"]);
  });

  it("rejects missing fields and invalid dates, tags and authors", () => {
    expect(errorsOf("x.md", file("date: 2026-12-05"))).toEqual(["title is required", "summary is required"]);
    const long = "word ".repeat(21).trim(); // 104 chars
    expect(errorsOf(`${titleSlug(long)}.md`, file(`title: ${long}\nsummary: S.\ndate: 2026-12-05`))).toEqual(["title is 104 chars; keep it under 100"]);
    for (const date of ["", "2026-12", "2026-02-30", "Dec 5, 2026"]) {
      expect(errorsOf("design-a-url-shortener.md", file(FRONT.replace("2026-12-05", date)))).toEqual([expect.stringContaining("YYYY-MM-DD")]);
    }
    expect(errorsOf("design-a-url-shortener.md", file(FRONT + "\ntags: [a, b, c, d, e]"))).toEqual([expect.stringContaining("up to 4")]);
    expect(errorsOf("design-a-url-shortener.md", file(FRONT + "\ntags: [Caching]"))).toEqual(['tag "Caching" must be lowercase, max 24 chars']);
    expect(errorsOf("design-a-url-shortener.md", file(FRONT + "\nauthor:"))).toEqual(["author must be a non-empty string"]);
  });

  it("applies the shared body rules", () => {
    expect(errorsOf("design-a-url-shortener.md", file(FRONT, "# Again"))).toEqual([expect.stringContaining("only # heading")]);
    expect(errorsOf("design-a-url-shortener.md", file(FRONT, "<iframe src=x></iframe>"))).toEqual(["body must be Markdown without raw HTML tags"]);
  });
});

describe("parseCaseStudies", () => {
  const study = (title: string, date: string) => file(`title: ${title}\nsummary: S.\ndate: ${date}`);

  it("orders newest first, then by title, and skips templates and drafts", () => {
    const { caseStudies, errors } = parseCaseStudies({
      "older.md": study("Older", "2026-01-01"),
      "newest-b.md": study("Newest B", "2026-12-05"),
      "newest-a.md": study("Newest A", "2026-12-05"),
      "_template.md": "x",
      "_draft.md": study("Draft", "2027-01-01"),
      "notes.txt": "x",
    });
    expect(errors).toEqual([]);
    expect(caseStudies.map((c) => c.slug)).toEqual(["newest-a", "newest-b", "older"]);
  });

  it("prefixes every problem with its file", () => {
    expect(parseCaseStudies({ "a.md": "nope" }).errors).toEqual(["case-studies/a.md: file must start with a front matter block (---)"]);
  });
});
