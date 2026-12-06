// Renders an article body (tutorial chapter, case study) from Markdown to HTML
// at build time. The parsers have already rejected raw HTML, so the only HTML
// beyond Markdown's is what this file generates: heading ids and video embeds.
import { Marked, type Tokens } from "marked";
import { slugify } from "../src/content/documentFormat";
import type { RenderedArticle, Section } from "../src/content/types";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ENTITIES = Object.fromEntries(Object.entries(ESCAPES).map(([char, entity]) => [entity, char]));

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Plain text of inline HTML from marked: tags dropped, the entities marked escapes decoded. */
const htmlToText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);

const VIDEO_ID = /^[\w-]{11}$/;

/** The video ID in a YouTube watch or share link, or null for any other URL. */
export function youTubeId(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(?:www|m)\./, "");
  const id =
    host === "youtu.be" ? url.pathname.slice(1) : host === "youtube.com" && url.pathname === "/watch" ? url.searchParams.get("v") : null;
  return id && VIDEO_ID.test(id) ? id : null;
}

/**
 * A YouTube player at the column's width, titled for screen readers, with a
 * link to the video for readers whose browser blocks embeds. Privacy-enhanced
 * mode (youtube-nocookie.com) sets no cookies until the reader presses play.
 */
function videoEmbed(id: string, title: string): string {
  const name = escapeHtml(title);
  return (
    `<figure class="video">` +
    `<iframe src="https://www.youtube-nocookie.com/embed/${id}" title="${name}" loading="lazy" ` +
    `allow="clipboard-write; encrypted-media; picture-in-picture; web-share" ` +
    `referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>` +
    `<figcaption><a href="https://www.youtube.com/watch?v=${id}">${name}</a></figcaption>` +
    `</figure>\n`
  );
}

/**
 * Gives every heading an id and collects the ## headings as the outline.
 * A paragraph that is only a YouTube link becomes an embedded player titled by
 * the link text; a YouTube link inside other text stays a link.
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
      paragraph({ tokens }) {
        const link = tokens.length === 1 && tokens[0].type === "link" ? (tokens[0] as Tokens.Link) : null;
        const id = link && youTubeId(link.href);
        return link && id ? videoEmbed(id, htmlToText(this.parser.parseInline(link.tokens))) : false;
      },
    },
  });
  const html = marked.parse(markdown, { async: false }).replaceAll('href="#', `href="${pagePath}#`);
  return { html, sections };
}
