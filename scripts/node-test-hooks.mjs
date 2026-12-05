// Lets `node --test` load the app's TypeScript sources directly (Node 22.18+ strips the types itself):
// maps the "@/..." path alias to src/ (as in tsconfig.json) and adds the file extension that the app's imports and
// some package imports (such as "next/server") leave out.
// Usage: node --experimental-test-module-mocks --import ./scripts/node-test-hooks.mjs --test <files>
import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const NODE_MODULES = path.join(ROOT, "node_modules") + path.sep;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

function existingFile(base) {
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let base = null;
    if (specifier.startsWith("@/")) {
      base = path.join(SRC, specifier.slice(2));
    } else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const parent = fileURLToPath(context.parentURL);
      if (parent.startsWith(ROOT + path.sep) && !parent.startsWith(NODE_MODULES)) {
        base = path.resolve(path.dirname(parent), specifier); // app sources only
      }
    }
    const file = base && existingFile(base);
    if (file) return nextResolve(pathToFileURL(file).href, context);
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      // Package files imported without an extension (e.g. "next/server" → next/server.js)
      if (error?.code === "ERR_MODULE_NOT_FOUND" && /^[^./][^:]*\/[^/]+$/.test(specifier) && !specifier.endsWith(".js")) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  },
});
