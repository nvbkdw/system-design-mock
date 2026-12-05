// @vitest-environment jsdom
// Every ```mermaid block in tutorials/ and case-studies/ (templates included)
// must parse, so no page ships a diagram that renders as an error. Mermaid's
// parser needs a DOM, hence jsdom.
import path from "node:path";
import mermaid from "mermaid";
import { beforeAll, describe, expect, it } from "vitest";
import { CASE_STUDIES_DIR } from "./caseStudies";
import { readMarkdownFiles } from "./contentFiles";
import { TUTORIALS_DIR } from "./tutorialBook";

const blocks = [TUTORIALS_DIR, CASE_STUDIES_DIR].flatMap((dir) =>
  Object.entries(readMarkdownFiles(dir)).flatMap(([file, text]) =>
    [...text.matchAll(/^```mermaid\n([\s\S]*?)^```/gm)].map((match, i) => ({
      name: `${path.basename(dir)}/${file} diagram ${i + 1}: ${match[1].split("\n")[0]}`,
      source: match[1],
    })),
  ),
);

describe("Mermaid diagrams in articles", () => {
  beforeAll(() => mermaid.initialize({ startOnLoad: false }));

  it.each(blocks.length ? blocks : [{ name: "(no diagrams yet)", source: "" }])("$name", async ({ source }) => {
    if (source) await expect(mermaid.parse(source)).resolves.toBeTruthy();
  });
});
