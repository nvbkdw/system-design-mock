import { describe, expect, it } from "vitest";
import { parseDocument, requiredText, slugify } from "./documentFormat";

const FIELDS = new Set(["title"]);

function parse(text: string) {
  const errors: string[] = [];
  const doc = parseDocument(text, FIELDS, errors);
  return { doc, errors };
}

describe("parseDocument", () => {
  it("splits the front matter from the trimmed body", () => {
    expect(parse("---\ntitle: A\n---\n\n## Body\n\nText.\n")).toEqual({ doc: { meta: { title: "A" }, markdown: "## Body\n\nText." }, errors: [] });
  });

  it("needs a closed front matter block", () => {
    expect(parse("## Body")).toEqual({ doc: null, errors: ["file must start with a front matter block (---)"] });
    expect(parse("---\ntitle: A\n## Body")).toEqual({ doc: null, errors: ["front matter block is not closed with ---"] });
  });

  it("rejects unknown fields, an empty body, # headings and raw HTML", () => {
    expect(parse("---\ntitle: A\ncolor: red\n---\n\n## X").errors).toEqual([expect.stringContaining('unknown front matter field "color"')]);
    expect(parse("---\ntitle: A\n---\n").errors).toEqual(["body is empty"]);
    expect(parse("---\ntitle: A\n---\n\n# Title again").errors).toEqual([expect.stringContaining("only # heading")]);
    expect(parse("---\ntitle: A\n---\n\n<script>alert(1)</script>").errors).toEqual(["body must be Markdown without raw HTML tags"]);
  });

  it("allows angle brackets and # comments inside code", () => {
    expect(parse("---\ntitle: A\n---\n\nUse `<base>` here.\n\n```\n<div></div>\n# not a heading\n```").errors).toEqual([]);
  });
});

describe("requiredText", () => {
  it("returns the value, or reports it missing or too long", () => {
    const errors: string[] = [];
    expect(requiredText({ title: "Hello" }, "title", 10, errors)).toBe("Hello");
    expect(requiredText({}, "title", 10, errors)).toBe("");
    expect(requiredText({ title: "Far too long" }, "title", 10, errors)).toBe("Far too long");
    expect(errors).toEqual(["title is required", "title is 12 chars; keep it under 10"]);
  });
});

describe("slugify", () => {
  it("makes readable, unique fragments", () => {
    const taken = new Set<string>();
    expect(slugify("1. Requirements & scope", taken)).toBe("1-requirements-scope");
    expect(slugify("What the `interviewer` scores", taken)).toBe("what-the-interviewer-scores");
    expect(slugify("1. Requirements & scope", taken)).toBe("1-requirements-scope-2");
    expect(slugify("???", taken)).toBe("section");
  });
});
