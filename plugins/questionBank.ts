// Vite plugin exposing questions/*.md as two virtual modules:
//   `virtual:question-bank`        the questions, imported by every page
//   `virtual:question-statements`  id → statement HTML, imported only by the
//                                  lazy practice page so home doesn't carry it
// Invalid questions fail the build (and show the error overlay in dev).
import path from "node:path";
import { marked } from "marked";
import type { Plugin } from "vite";
import { parseQuestionBank, type BankResult } from "../src/content/questionFormat";
import { addWatchFiles, readMarkdownFiles, reloadOnChange } from "./contentFiles";

const BANK_ID = "virtual:question-bank";
const STATEMENTS_ID = "virtual:question-statements";
const RESOLVED = new Map([BANK_ID, STATEMENTS_ID].map((id) => ["\0" + id, id]));

export const QUESTIONS_DIR = path.resolve(import.meta.dirname, "..", "questions");

export function loadQuestionBank(dir = QUESTIONS_DIR): BankResult {
  return parseQuestionBank(readMarkdownFiles(dir));
}

/** Statement Markdown → HTML. The parser has already rejected raw HTML. */
export const renderStatement = (markdown: string) => marked.parse(markdown, { async: false });

export function questionBank(): Plugin {
  let serving = false;
  return {
    name: "question-bank",
    configResolved(config) {
      serving = config.command === "serve";
    },
    resolveId: (id) => (id === BANK_ID || id === STATEMENTS_ID ? "\0" + id : undefined),
    load(id) {
      const module = RESOLVED.get(id);
      if (!module) return;
      if (!serving) addWatchFiles(this, QUESTIONS_DIR);
      const { questions, errors } = loadQuestionBank();
      if (errors.length) this.error("Invalid question bank:\n" + errors.map((e) => "  - " + e).join("\n"));
      if (module === BANK_ID) return "export default " + JSON.stringify(questions) + ";";
      const html = Object.fromEntries(questions.map((q) => [q.id, renderStatement(q.statement)]));
      return "export default " + JSON.stringify(html) + ";";
    },
    configureServer(server) {
      reloadOnChange(server, QUESTIONS_DIR, (id) => RESOLVED.has(id));
    },
  };
}
