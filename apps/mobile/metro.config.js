// Metro for the phone, inside an npm-workspaces monorepo (docs/REMOTE.md §7).
//
// Three jobs, and nothing else:
//   1. watch the two workspace packages the phone shares with the desktop, so editing packages/shared reloads the app;
//   2. resolve `@shared/*` and `@protocol/*` to their sources, the same aliases tsconfig and vitest use;
//   3. keep React and React Native to one copy each, which npm's hoisting does not guarantee here (metro.aliases.cjs).
//
// Expo's getDefaultConfig already infers watchFolders and nodeModulesPaths from the workspace. Both are set again below: the
// inferred watch list includes apps/desktop, whose out/, out-dev/ and dist/ trees the phone never imports and Metro should not
// be watching, and an explicit list is the one that stays true if the repo layout moves.

const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const { WORKSPACE_ROOT, isSingleton, resolveWorkspaceAlias } = require('./metro.aliases.cjs');

const projectRoot = __dirname;
const config = getDefaultConfig(projectRoot);

config.watchFolders = [
  path.join(WORKSPACE_ROOT, 'node_modules'),
  path.join(WORKSPACE_ROOT, 'packages', 'shared'),
  path.join(WORKSPACE_ROOT, 'packages', 'protocol'),
];

// The app's own node_modules first (that is where Expo SDK 57's React sits), then the hoisted root.
config.resolver.nodeModulesPaths = [
  path.join(projectRoot, 'node_modules'),
  path.join(WORKSPACE_ROOT, 'node_modules'),
];

// Hierarchical lookup stays ON: npm nests a package's own dependencies whenever versions conflict (which is why React is nested
// here at all), and turning it off would make those nested copies unreachable.
config.resolver.disableHierarchicalLookup = false;

// `context.resolveRequest` is Metro's own resolver, so calling it does not recurse. Expo SDK 57's default config leaves
// resolveRequest unset, so there is no upstream hook to chain — assert that rather than silently dropping one.
if (config.resolver.resolveRequest) {
  throw new Error('expo/metro-config now sets resolver.resolveRequest; chain it here instead of replacing it.');
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const aliased = resolveWorkspaceAlias(moduleName);
  if (aliased !== undefined) {
    return context.resolveRequest(context, aliased, platform);
  }
  if (isSingleton(moduleName)) {
    // Resolve as though the app itself had asked, whoever actually asked.
    const fromTheApp = { ...context, originModulePath: path.join(projectRoot, 'package.json') };
    return context.resolveRequest(fromTheApp, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
