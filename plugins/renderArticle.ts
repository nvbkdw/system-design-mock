// Renders an article body (tutorial chapter, case study) from Markdown to HTML
// at build time. The parsers have already rejected raw HTML.
import { Marked } from "marked";
import { slugify } from "../src/content/documentFormat";
import type { RenderedArticle, Section } from "../src/content/types";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

/** Plain text of inline HTML from marked: tags dropped, the entities marked escapes decoded. */
const htmlToText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);

/**
 * Gives every heading an id and collects the ## headings as the outline.
 * `pagePath` is the article's path from the site root (e.g. "tutorials/<id>/"):
 * pages set <base> to the site root, so in-page "#anchor" links must carry it.
 */
export function renderArticle(markdown: string, pagePath: string): RenderedArticle {
  const taken = new Set<string>();
  const sections: Section[] = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const id = slugify(text, taken);
        const inner = this.parser.parseInline(tokens);
        if (depth === 2) sections.push({ id, title: htmlToText(inner) });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
    },
  });
  const html = marked.parse(markdown, { async: false }).replaceAll('href="#', `href="${pagePath}#`);
  return { html, sections };
}
