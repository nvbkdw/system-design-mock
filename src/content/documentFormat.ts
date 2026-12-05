// Shared format for Markdown articles (tutorial chapters, case studies): a
// front matter block followed by a Markdown body. Pure functions with no Node
// or DOM dependencies, used by the article parsers and the build plugins.
//
// The body is rendered to HTML at build time and injected into the page, so it
// must stay plain Markdown: no raw HTML. It starts at ## because the page
// renders the title as the only # heading.
import { parseFrontMatter, type FrontMatter } from "./questionFormat";

const RAW_HTML = /<\/?[a-z][^>]*>/i;

export interface MarkdownDocument {
  meta: FrontMatter;
  /** The body after the front matter, trimmed. */
  markdown: string;
}

/**
 * Splits a document into front matter (allowing only `fields`) and body, and
 * checks the body. Every problem is appended to `errors`. Returns null when
 * there is no front matter block, since nothing else can be read then.
 */
export function parseDocument(text: string, fields: ReadonlySet<string>, errors: string[]): MarkdownDocument | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") {
    errors.push("file must start with a front matter block (---)");
    return null;
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) {
    errors.push("front matter block is not closed with ---");
    return null;
  }
  const meta = parseFrontMatter(lines.slice(1, end), errors, fields);
  const markdown = lines.slice(end + 1).join("\n").trim();

  // Code may legitimately contain "# comments" and "<tags>", so check prose only.
  const prose = markdown.replace(/```[\s\S]*?```|`[^`\n]*`/g, "");
  if (!markdown) errors.push("body is empty");
  if (/^#\s/m.test(prose)) errors.push("use ## and below in the body; the title is the page's only # heading");
  if (RAW_HTML.test(prose)) errors.push("body must be Markdown without raw HTML tags");
  return { meta, markdown };
}

/** A required text field of at most `max` chars; "" (with an error) when missing. */
export function requiredText(meta: FrontMatter, field: string, max: number, errors: string[]): string {
  const value = meta[field];
  if (typeof value !== "string" || !value) {
    errors.push(`${field} is required`);
    return "";
  }
  if (value.length > max) errors.push(`${field} is ${value.length} chars; keep it under ${max}`);
  return value;
}

/** URL fragment for a heading: lowercase words joined by "-", unique within `taken`. */
export function slugify(text: string, taken: Set<string>): string {
  const base =
    text
      .toLowerCase()
      .replace(/[`*_]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "section";
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}
