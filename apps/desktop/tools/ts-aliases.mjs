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
// Usage: `node --import ./tools/ts-aliases.mjs tools/remote-probe.ts …` (see `npm run probe -w apps/desktop`).

import { existsSync } from 'node:fs';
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
});
