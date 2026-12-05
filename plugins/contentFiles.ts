// Shared plumbing for the plugins that compile a folder of Markdown files
// (questions/, tutorials/, case-studies/) into virtual modules.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ViteDevServer } from "vite";

const markdownFiles = (dir: string) => readdirSync(dir).filter((file) => file.endsWith(".md"));

/** File name → contents for every .md file in `dir`. */
export function readMarkdownFiles(dir: string): Record<string, string> {
  return Object.fromEntries(markdownFiles(dir).map((file) => [file, readFileSync(path.join(dir, file), "utf8")]));
}

/**
 * For `vite build --watch`: rebuild when a file in `dir` changes. Not for the
 * dev server, where watch files become import-analysis dependencies; it
 * watches the folder through `reloadOnChange` instead.
 */
export function addWatchFiles(context: { addWatchFile(id: string): void }, dir: string) {
  for (const file of markdownFiles(dir)) context.addWatchFile(path.join(dir, file));
}

/** For the dev server: when a file in `dir` is added, changed or removed, rebuild the virtual modules made from it and reload the page. */
export function reloadOnChange(server: ViteDevServer, dir: string, ownsModule: (resolvedId: string) => boolean) {
  server.watcher.add(dir);
  const refresh = (file: string) => {
    if (!file.startsWith(dir)) return;
    for (const [id, mod] of server.moduleGraph.idToModuleMap) {
      if (ownsModule(id)) server.moduleGraph.invalidateModule(mod);
    }
    server.ws.send({ type: "full-reload" });
  };
  server.watcher.on("add", refresh);
  server.watcher.on("unlink", refresh);
  server.watcher.on("change", refresh);
}
