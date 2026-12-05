import { describe, expect, it } from "vitest";
import { CUSTOM_QUESTION } from "./customQuestion";
import { GUIDE_STEPS } from "./guide";
import { PHASES } from "./phases";
import {
  applyPageMeta,
  caseStudiesMeta,
  caseStudyMeta,
  chapterMeta,
  homeMeta,
  jsonForScript,
  pageBase,
  questionDescription,
  questionMeta,
  renderHead,
  robotsTxt,
  sitemap,
  truncate,
  tutorialsMeta,
} from "./seo";
import type { Question, RenderedCaseStudy, RenderedChapter } from "./types";

const SITE = "https://example.github.io/repo/";
const question: Question = {
  id: "url-shortener",
  title: 'TinyURL "shortener"',
  tags: ["storage", "caching"],
  difficulty: "easy",
  statement: "Design a URL shortening service like TinyURL. Users submit a long URL and get back a short alias.\n\nIt must stay fast.",
  summary: "Design a URL shortening service like TinyURL. Users submit a long URL and get back a short alias.",
  clarify: ["a", "b", "c"],
  probes: ["x", "y", "z"],
};
const chapter: RenderedChapter = {
  id: "interview-format",
  number: 1,
  title: "The system design interview",
  summary: "How the interview runs & what is scored.",
  markdown: "## Clock",
  html: '<h2 id="clock">Clock</h2>',
  sections: [{ id: "clock", title: "Clock" }],
};
const caseStudy: RenderedCaseStudy = {
  slug: "design-a-url-shortener",
  title: "Design a URL shortener",
  summary: "Short links & redirects at 100K requests a second.",
  date: "2026-12-05",
  tags: ["storage", "caching"],
  author: "octocat",
  readingMinutes: 7,
  markdown: "## Requirements",
  html: '<h2 id="requirements">Requirements</h2>',
  sections: [{ id: "requirements", title: "Requirements" }],
};
const TEMPLATE =
  '<!doctype html><html><head>\n<meta charset="utf-8" />\n<title>Old</title>\n<meta name="description" content="old" />\n' +
  '<script type="module" src="./assets/index.js"></script></head><body><div id="root"></div></body></html>';

const graph = (meta: { jsonLd?: Record<string, unknown> }) => (meta.jsonLd!["@graph"] as Record<string, unknown>[]);

describe("truncate", () => {
  it("cuts at a word boundary and keeps the result within the limit", () => {
    const text = "word ".repeat(60);
    const result = truncate(text, 50);
    expect(result.length).toBeLessThanOrEqual(50);
    expect(result.endsWith("word…")).toBe(true);
    expect(truncate("short", 50)).toBe("short");
  });
});

describe("questionMeta", () => {
  it("builds title, description and canonical path from the question", () => {
    const meta = questionMeta(question, SITE);
    expect(meta.title).toBe('TinyURL "shortener" · System Design Interview Mock');
    expect(meta.description).toBe(questionDescription(question));
    expect(meta.description.startsWith("System design interview question (easy): Design a URL")).toBe(true);
    expect(meta.description.length).toBeLessThanOrEqual(160);
    expect(meta.path).toBe("q/url-shortener/");
  });

  it("describes the question as a LearningResource with the six phases, plus breadcrumbs", () => {
    const [resource, breadcrumbs] = graph(questionMeta(question, SITE));
    expect(resource).toMatchObject({
      "@type": "LearningResource",
      name: question.title,
      text: question.statement,
      url: SITE + "q/url-shortener/",
      educationalLevel: "Easy",
      timeRequired: "PT50M",
      keywords: "storage, caching, system design interview, mock interview",
    });
    expect((resource.hasPart as unknown[]).length).toBe(PHASES.length);
    expect(breadcrumbs).toMatchObject({ "@type": "BreadcrumbList" });
  });

  it("puts the statement in crawler-visible HTML, escaped", () => {
    const body = questionMeta(question, SITE).body;
    expect(body).toContain("<h1>TinyURL &quot;shortener&quot;</h1>");
    expect(body).toContain("<p>It must stay fast.</p>");
  });

  it("keeps the custom question out of search results", () => {
    const meta = questionMeta(CUSTOM_QUESTION, SITE);
    expect(meta.noindex).toBe(true);
    const head = renderHead(meta, "../../", SITE);
    expect(head).toContain('<meta name="robots" content="noindex" />');
    expect(head).not.toContain("canonical");
  });
});

describe("homeMeta", () => {
  it("publishes the site, the app, the practice guide and the question list", () => {
    const types = graph(homeMeta([question], SITE)).map((node) => node["@type"]);
    expect(types).toEqual(["WebSite", "WebApplication", "HowTo", "ItemList"]);
    const howTo = graph(homeMeta([question], SITE))[2];
    expect((howTo.step as unknown[]).length).toBe(GUIDE_STEPS.length);
    expect(JSON.stringify(howTo)).not.toContain("*"); // emphasis markers are stripped
    const list = graph(homeMeta([question], SITE))[3];
    expect(list.itemListElement).toEqual([{ "@type": "ListItem", position: 1, name: question.title, url: SITE + "q/url-shortener/" }]);
  });
});

describe("tutorialsMeta / chapterMeta", () => {
  it("lists the chapters as parts of a course", () => {
    const meta = tutorialsMeta([chapter], SITE);
    expect(meta.path).toBe("tutorials/");
    const [course] = graph(meta);
    expect(course.hasPart).toEqual([expect.objectContaining({ name: chapter.title, position: 1, url: SITE + "tutorials/interview-format/" })]);
    expect(meta.body).toContain('<a href="tutorials/interview-format/">The system design interview</a>: How the interview runs &amp; what is scored.');
  });

  it("puts the chapter's full text in the crawler body, with breadcrumbs back to the tutorial", () => {
    const meta = chapterMeta(chapter, SITE);
    expect(meta.path).toBe("tutorials/interview-format/");
    expect(meta.ogType).toBe("article");
    expect(meta.body).toContain(chapter.html);
    const [article, breadcrumbs] = graph(meta);
    expect(article.isPartOf).toEqual(expect.objectContaining({ "@id": SITE + "tutorials/#course" }));
    expect((breadcrumbs.itemListElement as { item: string }[]).map((i) => i.item)).toEqual([SITE, SITE + "tutorials/", SITE + "tutorials/interview-format/"]);
  });
});

describe("caseStudiesMeta / caseStudyMeta", () => {
  it("lists the case studies as posts of a blog", () => {
    const meta = caseStudiesMeta([caseStudy], SITE);
    expect(meta.path).toBe("case-study/");
    expect(meta.noindex).toBe(false);
    const [blog] = graph(meta);
    expect(blog).toMatchObject({ "@type": "Blog", "@id": SITE + "case-study/#blog" });
    expect(blog.blogPost).toEqual([
      {
        "@type": "BlogPosting",
        headline: caseStudy.title,
        description: caseStudy.summary,
        datePublished: "2026-12-05",
        url: SITE + "case-study/design-a-url-shortener/",
        author: { "@type": "Person", name: "octocat" },
      },
    ]);
    expect(meta.body).toContain(
      '<a href="case-study/design-a-url-shortener/">Design a URL shortener</a> (2026-12-05): Short links &amp; redirects at 100K requests a second.',
    );
  });

  it("keeps an empty list out of search results", () => {
    const meta = caseStudiesMeta([], SITE);
    expect(meta.noindex).toBe(true);
    expect(meta.body).not.toContain("<ol>");
  });

  it("describes a case study as a BlogPosting with its full text for crawlers", () => {
    const meta = caseStudyMeta(caseStudy, SITE);
    expect(meta.path).toBe("case-study/design-a-url-shortener/");
    expect(meta.title).toBe("Design a URL shortener · System Design Case Studies");
    expect(meta.ogType).toBe("article");
    expect(meta.body).toContain(caseStudy.html);
    const [posting, breadcrumbs] = graph(meta);
    expect(posting).toMatchObject({
      "@type": "BlogPosting",
      datePublished: "2026-12-05",
      keywords: "storage, caching",
      timeRequired: "PT7M",
      isPartOf: expect.objectContaining({ "@id": SITE + "case-study/#blog" }),
    });
    expect((breadcrumbs.itemListElement as { item: string }[]).map((i) => i.item)).toEqual([
      SITE,
      SITE + "case-study/",
      SITE + "case-study/design-a-url-shortener/",
    ]);
  });

  it("leaves out the author and keywords when the case study has none", () => {
    const [posting] = graph(caseStudyMeta({ ...caseStudy, author: undefined, tags: [] }, SITE));
    expect(posting).not.toHaveProperty("author");
    expect(posting).not.toHaveProperty("keywords");
  });
});

describe("renderHead / applyPageMeta", () => {
  it("replaces the template title and description, keeping charset first and <base> before relative URLs", () => {
    const html = applyPageMeta(TEMPLATE, questionMeta(question, SITE), "../../", SITE);
    expect(html).not.toContain("<title>Old</title>");
    expect(html).not.toContain('content="old"');
    expect(html.indexOf("<meta charset")).toBeLessThan(html.indexOf("<base"));
    expect(html.indexOf("<meta charset")).toBeLessThan(1024);
    expect(html.indexOf('<base href="../../" />')).toBeLessThan(html.indexOf("./assets/index.js"));
    expect(html.indexOf("application/ld+json")).toBeGreaterThan(html.indexOf("./assets/index.js"));
    expect(html).toContain('<link rel="canonical" href="https://example.github.io/repo/q/url-shortener/" />');
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html).toContain('<div id="root"><main class="wrap prerender">');
  });

  it("points <base> from each page back to the site root", () => {
    expect(pageBase("")).toBe("./");
    expect(pageBase("tutorials/")).toBe("../");
    expect(pageBase("case-study/design-a-url-shortener/")).toBe("../../");
  });

  it("omits absolute URLs when the site URL is unknown", () => {
    const head = renderHead(questionMeta(question), "../../");
    expect(head).not.toContain("canonical");
    expect(head).not.toContain("og:url");
  });

  it("keeps JSON-LD from closing its script tag", () => {
    expect(jsonForScript({ text: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });
});

describe("sitemap and robots", () => {
  it("lists every indexable page, not the custom question or an empty case study list", () => {
    const pages = [
      homeMeta([question], SITE),
      questionMeta(question, SITE),
      questionMeta(CUSTOM_QUESTION, SITE),
      tutorialsMeta([chapter], SITE),
      chapterMeta(chapter, SITE),
      caseStudiesMeta([], SITE),
    ];
    const locs = [...sitemap(pages, SITE, "2026-10-24").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([SITE, SITE + "q/url-shortener/", SITE + "tutorials/", SITE + "tutorials/interview-format/"]);
    expect(robotsTxt(SITE)).toContain("Sitemap: https://example.github.io/repo/sitemap.xml");
    expect(robotsTxt()).not.toContain("Sitemap");
  });

  it("lists the case studies once there are some", () => {
    const xml = sitemap([caseStudiesMeta([caseStudy], SITE), caseStudyMeta(caseStudy, SITE)], SITE, "2026-10-24");
    expect(xml).toContain("<loc>https://example.github.io/repo/case-study/</loc>");
    expect(xml).toContain("<loc>https://example.github.io/repo/case-study/design-a-url-shortener/</loc>");
  });
});
