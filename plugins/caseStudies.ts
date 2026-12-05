// Vite plugin exposing case-studies/*.md, newest first, as two kinds of virtual module:
//   `virtual:case-studies`         the entries (no bodies) and loadCaseStudy(slug)
//   `virtual:case-study/<slug>`    one case study's body rendered to HTML
// Each body is dynamically imported, so it becomes its own chunk. The list page
// carries only titles and summaries, and opening a case study downloads only
// that one, however many there are. Invalid case studies fail the build (and
// show the error overlay in dev).
import path from "node:path";
import type { Plugin } from "vite";
import { parseCaseStudies, type CaseStudiesResult } from "../src/content/caseStudyFormat";
import { caseStudyPath } from "../src/content/routes";
import type { CaseStudy, CaseStudyEntry, RenderedCaseStudy } from "../src/content/types";
import { addWatchFiles, readMarkdownFiles, reloadOnChange } from "./contentFiles";
import { renderArticle } from "./renderArticle";

const INDEX_ID = "virtual:case-studies";
const BODY_PREFIX = "virtual:case-study/";
const ownsModule = (resolvedId: string) => resolvedId === "\0" + INDEX_ID || resolvedId.startsWith("\0" + BODY_PREFIX);

export const CASE_STUDIES_DIR = path.resolve(import.meta.dirname, "..", "case-studies");

export function loadCaseStudies(dir = CASE_STUDIES_DIR): CaseStudiesResult {
  return parseCaseStudies(readMarkdownFiles(dir));
}

/** Loads the case studies; throws with every problem listed if any is invalid. */
function loadValidCaseStudies(): CaseStudy[] {
  const { caseStudies, errors } = loadCaseStudies();
  if (errors.length) throw new Error("Invalid case studies:\n" + errors.map((e) => "  - " + e).join("\n"));
  return caseStudies;
}

export const renderCaseStudy = (c: CaseStudy): RenderedCaseStudy => ({ ...c, ...renderArticle(c.markdown, caseStudyPath(c.slug)) });

export const loadRenderedCaseStudies = (): RenderedCaseStudy[] => loadValidCaseStudies().map(renderCaseStudy);

/** Source of `virtual:case-studies`: the entries, and a loader with one dynamic import (one chunk) per body. */
export function indexModule(caseStudies: readonly CaseStudy[]): string {
  // The index leaves the bodies out; each ships in its own module.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const entries = caseStudies.map(({ markdown, ...entry }): CaseStudyEntry => entry);
  const loaders = caseStudies.map((c) => `  [${JSON.stringify(c.slug)}, () => import(${JSON.stringify(BODY_PREFIX + c.slug)})],`);
  return [
    `export const caseStudies = ${JSON.stringify(entries)};`,
    `const bodies = new Map([\n${loaders.join("\n")}\n]);`,
    `export function loadCaseStudy(slug) {`,
    `  const load = bodies.get(slug);`,
    `  return load ? load().then((m) => m.default) : Promise.reject(new Error("No case study " + slug));`,
    `}`,
  ].join("\n");
}

export function caseStudies(): Plugin {
  let serving = false;
  return {
    name: "case-studies",
    configResolved(config) {
      serving = config.command === "serve";
    },
    resolveId: (id) => (id === INDEX_ID || id.startsWith(BODY_PREFIX) ? "\0" + id : undefined),
    load(id) {
      if (!ownsModule(id)) return;
      if (!serving) addWatchFiles(this, CASE_STUDIES_DIR);
      let all: CaseStudy[];
      try {
        all = loadValidCaseStudies();
      } catch (error) {
        this.error((error as Error).message);
      }
      if (id === "\0" + INDEX_ID) return indexModule(all);
      const slug = id.slice(("\0" + BODY_PREFIX).length);
      const caseStudy = all.find((c) => c.slug === slug);
      if (!caseStudy) this.error(`No case study "${slug}" in case-studies/`);
      return "export default " + JSON.stringify(renderArticle(caseStudy.markdown, caseStudyPath(slug))) + ";";
    },
    configureServer(server) {
      reloadOnChange(server, CASE_STUDIES_DIR, ownsModule);
    },
  };
}
