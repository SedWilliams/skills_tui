// Bundles the app into dist/cli.js. Without this, Node resolves and reads about 570 files before the first frame.
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "rolldown";
import { NARROW } from "./src/fast/narrow.js";

const source = (file: string) => fileURLToPath(new URL(`src/fast/${file}`, import.meta.url));

/** Packages replaced by a module in src/fast that returns the same results for less work. */
const REPLACED: Record<string, string> = {
  "string-width": source("string-width.ts"),
  "@alcalzone/ansi-tokenize": source("ansi-tokenize.ts"),
};

/** Edits to packages. The build fails if an edit no longer applies, so an update can't drop one unnoticed. */
const EDITS: Record<string, [from: string, to: string][]> = {
  // Ink measures and splits every line again for each frame. Keep the results, and start over when they pile up.
  "ink/build/output.js": [
    ["export default class Output {", "let sharedCaches = new OutputCaches();\nexport default class Output {"],
    ["caches = new OutputCaches();",
      "caches = sharedCaches.styledChars.size < 2000 ? sharedCaches : (sharedCaches = new OutputCaches());"],
  ],
  // Use the short path for border characters too, not only for ASCII.
  "ink/build/line-update.js": [["/^[ -~]*$/u", `/^[${NARROW}]*$/`]],
  "wrap-ansi/index.js": [["/^[ -~]*$/", `/^[${NARROW}]*$/`]],
  // Compiling this expression takes about 19 ms, so wait until a string needs it.
  "string-width/index.js": [["const rgiEmojiRegex = /^\\p{RGI_Emoji}$/v;",
    "let rgiEmoji;\nconst rgiEmojiRegex = { test: (text) => (rgiEmoji ??= new RegExp('^\\\\p{RGI_Emoji}$', 'v')).test(text) };"]],
};

const fastText: Plugin = {
  name: "fast-text",
  resolveId: (id, importer) => (importer?.includes("/src/fast/") ? undefined : REPLACED[id]),
  transform(code, id) {
    const file = Object.keys(EDITS).find((name) => id.endsWith(`/node_modules/${name}`));
    if (!file) return;
    for (const [from, to] of EDITS[file]) {
      if (code.split(from).length !== 2) throw new Error(`rolldown.config.ts: ${file} changed. Check its edit: ${from}`);
      code = code.replace(from, () => to);
    }
    return { code };
  },
};

export default defineConfig({
  input: { cli: "src/start.ts" },
  platform: "node",
  external: ["react-devtools-core"],
  plugins: [fastText],
  treeshake: { moduleSideEffects: [{ test: /node_modules\/es-toolkit\//, sideEffects: false }] },
  transform: {
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.DEV": '"false"',
      // yoga-layout would fetch its own embedded WebAssembly, which makes Node load its HTTP client. It can decode it instead.
      fetch: "undefined",
      "Intl.Segmenter": "LazySegmenter",
    },
    inject: { LazySegmenter: [source("segmenter.ts"), "LazySegmenter"] },
  },
  output: { dir: "dist", format: "esm", entryFileNames: "[name].js", chunkFileNames: "chunks/[name].js", minify: true },
});
