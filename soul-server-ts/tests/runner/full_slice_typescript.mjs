// Node 24 transforms TypeScript natively, but the source tree uses emitted
// .js and .mjs specifiers. Resolve their source siblings for test children.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && /\.m?js$/.test(specifier)
      && /\.m?ts$/.test(context.parentURL)) {
      const source = new URL(specifier.replace(/js$/, "ts"), context.parentURL);
      if (existsSync(source)) return { url: source.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
