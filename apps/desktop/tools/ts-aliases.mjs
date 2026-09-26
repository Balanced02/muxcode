// Lets `node` run the TypeScript in `tools/` straight from source (docs/REMOTE.md §7: the probe is a script, not a build target).
//
// Node 22.6+ strips the types itself; what it cannot do is resolve the two things the repo's own source uses:
//
//   - the `@protocol/*` and `@shared/*` aliases, which are a tsconfig `paths` entry and a bundler setting everywhere else;
//   - the extensionless relative imports inside those packages (`./frames`), which ESM does not resolve on its own.
//
// Both are handled here, in `module.registerHooks` (synchronous, in-thread), so the probe imports exactly what the app imports and
// there is no second copy of the protocol to keep in step. Nothing else in the repo needs this: the app is built by electron-vite
// and the tests by vitest, and both already understand the aliases.
//
// A third thing bundlers allow and Node does not: `import { version } from '../../../package.json'` (main's env/childEnv.ts does it).
// A JSON file imported without `with { type: 'json' }` is loaded here as a module with a default export and one named export per
// top-level key, the way Vite serves it — so tools/computer-probe.ts can build its child env with the app's own buildChildEnv().
//
// Usage: `node --import ./tools/ts-aliases.mjs tools/remote-probe.ts …` (see `npm run probe -w apps/desktop`).

import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ALIASES = {
  '@protocol/': path.resolve(here, '../../../packages/protocol/src/'),
  '@shared/': path.resolve(here, '../../../packages/shared/src/'),
};

/** `./frames` -> `./frames.ts`, `./noise` -> `./noise/index.ts`. Returns undefined when neither exists, so `next()` still decides. */
function withExtension(file) {
  if (existsSync(`${file}.ts`)) return `${file}.ts`;
  const index = path.join(file, 'index.ts');
  return existsSync(index) ? index : undefined;
}

registerHooks({
  resolve(specifier, context, next) {
    for (const [prefix, dir] of Object.entries(ALIASES)) {
      if (!specifier.startsWith(prefix)) continue;
      const file = path.join(dir, specifier.slice(prefix.length));
      const resolved = existsSync(file) && path.extname(file) !== '' ? file : withExtension(file);
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    // A relative import from a file we loaded ourselves: TypeScript source writes these without an extension.
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:') && path.extname(specifier) === '') {
      const resolved = withExtension(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.json') && context.importAttributes?.type !== 'json') {
      const data = JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
      const keys = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).filter((k) => k !== 'default') : [];
      // String export names (`export { v0 as "private" }`) take any key, reserved words included.
      const source = [`const data = ${JSON.stringify(data)};`, 'export default data;',
        ...keys.map((k, i) => `const v${i} = data[${JSON.stringify(k)}]; export { v${i} as ${JSON.stringify(k)} };`)].join('\n');
      return { format: 'module', source, shortCircuit: true };
    }
    return next(url, context);
  },
});
