// Vite plugin for search engines and link previews.
//
// Build: after Vite writes dist/, turns dist/index.html into one static page per
// route (home, q/<id>/, tutorials/, tutorials/<id>/, case-study/,
// case-study/<slug>/), each with its own title, description, canonical URL,
// Open Graph tags, JSON-LD and crawler-visible content, plus sitemap.xml,
// robots.txt and 404.html. Every route is a real file, so GitHub Pages serves
// it directly. Dev: applies the same metadata to each route on the fly.
//
// Absolute URLs (canonical, sitemap) need SITE_URL, e.g.
// https://<user>.github.io/<repo>/. Without it, those parts are skipped.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";
import { CUSTOM_QUESTION } from "../src/content/customQuestion";
import {
  applyPageMeta,
  caseStudiesMeta,
  caseStudyMeta,
  chapterMeta,
  homeMeta,
  pageBase,
  questionMeta,
  robotsTxt,
  sitemap,
  tutorialsMeta,
  type PageMeta,
} from "../src/content/seo";
import { SITE_NAME } from "../src/content/site";
import { loadRenderedCaseStudies } from "./caseStudies";
import { loadQuestionBank, renderStatement } from "./questionBank";
import { loadRenderedBook } from "./tutorialBook";

function siteUrlFromEnv(): string | undefined {
  const raw = process.env.SITE_URL?.trim();
  if (!raw) return undefined;
  return raw.endsWith("/") ? raw : raw + "/";
}

/** Every page of the site, home first, built from the current content. */
function sitePages(siteUrl?: string): PageMeta[] {
  const { questions } = loadQuestionBank();
  const chapters = loadRenderedBook();
  const caseStudies = loadRenderedCaseStudies();
  return [
    homeMeta(questions, siteUrl),
    ...[...questions, CUSTOM_QUESTION].map((q) => questionMeta(q, siteUrl, renderStatement(q.statement))),
    tutorialsMeta(chapters, siteUrl),
    ...chapters.map((c) => chapterMeta(c, siteUrl)),
    caseStudiesMeta(caseStudies, siteUrl),
    ...caseStudies.map((c) => caseStudyMeta(c, siteUrl)),
  ];
}

export function seoPages(): Plugin {
  let config: ResolvedConfig;
  const siteUrl = siteUrlFromEnv();

  return {
    name: "seo-pages",
    configResolved(resolved) {
      config = resolved;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.server) return html; // the build is handled in closeBundle
        const route = new URL(ctx.originalUrl ?? ctx.path, "http://dev").pathname.replace(/^\/+|\/+$/g, "");
        const pages = sitePages(siteUrl);
        const page = pages.find((p) => p.path.replace(/\/$/, "") === route) ?? pages[0];
        return applyPageMeta(html, page, "/", siteUrl);
      },
    },
    closeBundle() {
      if (config.command !== "build") return;
      const outDir = path.resolve(config.root, config.build.outDir);
      const template = readFileSync(path.join(outDir, "index.html"), "utf8");
      const write = (file: string, content: string) => {
        mkdirSync(path.dirname(path.join(outDir, file)), { recursive: true });
        writeFileSync(path.join(outDir, file), content);
      };

      const pages = sitePages(siteUrl);
      for (const page of pages) write(path.join(page.path, "index.html"), applyPageMeta(template, page, pageBase(page.path), siteUrl));
      write("robots.txt", robotsTxt(siteUrl));

      if (!siteUrl) {
        config.logger.warn("seo-pages: SITE_URL is not set; skipping canonical URLs, sitemap.xml and 404.html.");
        return;
      }
      write("sitemap.xml", sitemap(pages, siteUrl, new Date().toISOString().slice(0, 10)));
      // GitHub Pages serves 404.html at any depth, so its <base> must be absolute.
      const notFound: PageMeta = { ...pages[0], title: `Page not found · ${SITE_NAME}`, noindex: true, jsonLd: undefined };
      write("404.html", applyPageMeta(template, notFound, new URL(siteUrl).pathname, siteUrl));
      config.logger.info(`seo-pages: wrote ${pages.length} pages, sitemap.xml, robots.txt and 404.html for ${siteUrl}`);
    },
  };
}
