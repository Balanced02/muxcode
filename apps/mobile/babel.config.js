// babel-preset-expo is the whole Babel config an Expo app needs: JSX, TypeScript, Hermes parsing, the react-compiler pass and
// expo-router's own transform. Nothing is added here — an alias plugin would be a second, divergent copy of the two aliases that
// metro.aliases.cjs, tsconfig.json and vitest.config.ts already agree on.
module.exports = function babelConfig(api) {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
