import { describe, expect, it } from "vitest";
import { renderArticle, youTubeId } from "./renderArticle";

const WATCH = "https://www.youtube.com/watch?v=sNIvHttFjdI";

describe("youTubeId", () => {
  it("reads the video ID from watch and share links", () => {
    expect(youTubeId(WATCH)).toBe("sNIvHttFjdI");
    expect(youTubeId("https://youtube.com/watch?v=sNIvHttFjdI&t=42s")).toBe("sNIvHttFjdI");
    expect(youTubeId("https://m.youtube.com/watch?v=sNIvHttFjdI")).toBe("sNIvHttFjdI");
    expect(youTubeId("https://youtu.be/sNIvHttFjdI")).toBe("sNIvHttFjdI");
  });

  it("rejects other sites, other YouTube pages and malformed IDs", () => {
    for (const href of [
      "https://example.com/watch?v=sNIvHttFjdI",
      "https://www.youtube.com/@UsenixOrg",
      "https://www.youtube.com/watch?v=short",
      "https://www.youtube.com/watch?v=sNIvHttFj%22",
      "tutorials/a/",
      "#anchor",
    ])
      expect(youTubeId(href)).toBeNull();
  });
});

describe("renderArticle video embeds", () => {
  it("embeds a paragraph that is only a YouTube link, titled by the link text", () => {
    const { html } = renderArticle(`Intro.\n\n[The TAO talk](${WATCH})\n`, "case-study/x/");
    expect(html).toContain('<iframe src="https://www.youtube-nocookie.com/embed/sNIvHttFjdI" title="The TAO talk"');
    expect(html).toContain(`<figcaption><a href="${WATCH}">The TAO talk</a></figcaption>`);
    expect(html).not.toContain("<p><a");
  });

  it("keeps a YouTube link inside text, and a lone link to another site, as plain links", () => {
    const { html } = renderArticle(`Watch [the talk](${WATCH}) first.\n\n[Example](https://example.com/)`, "case-study/x/");
    expect(html).not.toContain("<iframe");
    expect(html).toContain(`<a href="${WATCH}">the talk</a>`);
    expect(html).toContain('<p><a href="https://example.com/">Example</a></p>');
  });

  it("escapes the link text in the player's title", () => {
    const { html } = renderArticle(`[USENIX ATC '13: Q&A "live"](${WATCH})`, "case-study/x/");
    expect(html).toContain('title="USENIX ATC &#39;13: Q&amp;A &quot;live&quot;"');
  });
});
