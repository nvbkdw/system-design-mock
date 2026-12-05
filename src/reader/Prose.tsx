import { useEffect, useRef } from "react";
import { renderMermaid } from "../lib/renderMermaid";
import "./prose.css";

/**
 * Replaces each ```mermaid block in `root` with its rendered diagram. The code
 * block stays in the static HTML, so crawlers and failed renders show the source.
 * Blocks render one at a time: Mermaid's renderer is not safe to run concurrently.
 */
async function renderDiagrams(root: HTMLElement, cancelled: () => boolean) {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")) {
    const result = await renderMermaid(code.textContent ?? "");
    if (cancelled()) return;
    const pre = code.parentElement!;
    if (!result.ok) {
      pre.dataset.error = result.error;
      continue;
    }
    const figure = document.createElement("figure");
    figure.className = "diagram";
    figure.innerHTML = result.svg; // sanitized by Mermaid's strict security level
    pre.replaceWith(figure);
  }
}

/** An article body rendered to HTML at build time, with its ```mermaid blocks drawn as diagrams. */
export function Prose({ html }: { html: string }) {
  const body = useRef<HTMLDivElement>(null);

  // React resets the HTML when it changes, so render the diagrams again each time.
  useEffect(() => {
    let cancelled = false;
    if (body.current) void renderDiagrams(body.current, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [html]);

  // Built from the repo's own Markdown at build time; the parsers reject raw HTML.
  return <div className="prose" ref={body} dangerouslySetInnerHTML={{ __html: html }} />;
}
