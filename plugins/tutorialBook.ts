// Vite plugin exposing tutorials/*.md as `virtual:tutorial-book`: the chapters
// in book order, each with its body rendered to HTML. Only the lazy tutorial
// page imports it, so other pages don't carry the text. Invalid chapters fail
// the build (and show the error overlay in dev).
import path from "node:path";
import type { Plugin } from "vite";
import { parseTutorialBook, type BookResult } from "../src/content/tutorialFormat";
import { chapterPath } from "../src/content/routes";
import type { Chapter, RenderedChapter } from "../src/content/types";
import { addWatchFiles, readMarkdownFiles, reloadOnChange } from "./contentFiles";
import { renderArticle } from "./renderArticle";

const MODULE_ID = "virtual:tutorial-book";
const RESOLVED_ID = "\0" + MODULE_ID;

export const TUTORIALS_DIR = path.resolve(import.meta.dirname, "..", "tutorials");

export function loadTutorialBook(dir = TUTORIALS_DIR): BookResult {
  return parseTutorialBook(readMarkdownFiles(dir));
}

export const renderChapter = (chapter: Chapter): RenderedChapter => ({ ...chapter, ...renderArticle(chapter.markdown, chapterPath(chapter.id)) });

/** Loads and renders the book; throws with every problem listed if it is invalid. */
export function loadRenderedBook(): RenderedChapter[] {
  const { chapters, errors } = loadTutorialBook();
  if (errors.length) throw new Error("Invalid tutorials:\n" + errors.map((e) => "  - " + e).join("\n"));
  return chapters.map(renderChapter);
}

export function tutorialBook(): Plugin {
  let serving = false;
  return {
    name: "tutorial-book",
    configResolved(config) {
      serving = config.command === "serve";
    },
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return;
      if (!serving) addWatchFiles(this, TUTORIALS_DIR);
      try {
        return "export default " + JSON.stringify(loadRenderedBook()) + ";";
      } catch (error) {
        this.error((error as Error).message);
      }
    },
    configureServer(server) {
      reloadOnChange(server, TUTORIALS_DIR, (id) => id === RESOLVED_ID);
    },
  };
}
