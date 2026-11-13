// iOS 27's launch requirement: the UIScene life cycle. Without it the app never draws a frame.
//
// An app built with the iOS 27 SDK that does not adopt scenes is stopped by UIKit as it launches — a breakpoint trap in
// `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`, before the first frame — on an iPhone and an iPad alike. Apple
// gave notice with iOS 26 that the following release would require the scene life cycle of apps built with its SDK, and Xcode 27
// is that SDK. This app's generated project had the older shape: `AppDelegate` made its own `UIWindow` and started React Native
// in it, and Info.plist had no scene manifest — so a build made with Xcode 27 crashed at launch on iOS 27, iPhone and iPad alike.
//
// Expo SDK 57 ships the half that does the work, `ExpoAppSceneDelegate` (node_modules/expo/ios/AppDelegates): it makes the window
// from the connecting `UIWindowScene`, starts React Native in it with the factory the app delegate created, and forwards URLs, user
// activities, quick actions and the foreground/background events back through the app delegate, so `Linking` and every Expo
// module keep hearing what they heard before. Its prebuild template (expo-template-bare-minimum 57.0.35, the newest for this SDK)
// still writes the old shape, and `ios/` is gitignored and regenerated (docs/REMOTE.md §11.2), so the wiring is this plugin:
//
//   1. Info.plist names a scene configuration whose delegate is the `SceneDelegate` below. One scene: the app is one connection and
//      one store (src/session/live.tsx), so a second iPad window of it would be a second app fighting the first for the same socket.
//   2. `AppDelegate` keeps creating the React Native factory but no longer makes a window or starts React Native itself, and it
//      conforms to `ExpoReactNativeFactoryProvider`, which is how the scene delegate finds that factory.
//   3. `SceneDelegate`, a subclass of Expo's, declared in the app target — rather than Expo's Objective-C name in Info.plist — so the
//      class is certainly linked into this binary.
//
// It edits the template's own lines and checks each is there first: if a future template has changed them, prebuild fails here with
// a sentence, instead of writing an app delegate that starts React Native twice or not at all. A template that already adopts the
// scene life cycle (it conforms to `ExpoReactNativeFactoryProvider`) is left exactly as it is, and the plugin can come out.

import { withAppDelegate, withInfoPlist, type ConfigPlugin } from '@expo/config-plugins';

/** Resolved by Xcode at build time to `MuxCode.SceneDelegate`, the class appended to AppDelegate.swift below. */
export const SCENE_DELEGATE_CLASS = '$(PRODUCT_MODULE_NAME).SceneDelegate';

export const SCENE_MANIFEST = Object.freeze({
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: SCENE_DELEGATE_CLASS },
    ],
  },
});

/** The template's class line, and what it becomes: the conformance the scene delegate looks the factory up through. */
const CLASS_LINE = 'class AppDelegate: ExpoAppDelegate {';
const CLASS_LINE_ADOPTED = 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {';

/** The template's own window and React Native start, inside `application(_:didFinishLaunchingWithOptions:)`. */
const WINDOW_START =
  /\n#if os\(iOS\) \|\| os\(tvOS\)\n[ \t]*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n[ \t]*factory\.startReactNative\(\n[ \t]*withModuleName: "main",\n[ \t]*in: window,\n[ \t]*launchOptions: launchOptions\)\n#endif\n/;

const WINDOW_START_ADOPTED = `
    // No window here: under the scene life cycle iOS 27 requires, SceneDelegate (below) makes it from the connecting scene and
    // starts React Native in it with this factory (apps/mobile/plugins/withSceneLifecycle.ts).
`;

const SCENE_DELEGATE_SOURCE = `
// The window's owner under the scene life cycle, which iOS 27 requires at launch (apps/mobile/plugins/withSceneLifecycle.ts).
// Expo's ExpoAppSceneDelegate makes the window from the connecting scene and starts React Native in it with the factory the
// AppDelegate created; declared here so the class is in this target, and named in Info.plist as $(PRODUCT_MODULE_NAME).SceneDelegate.
class SceneDelegate: ExpoAppSceneDelegate {}
`;

/**
 * AppDelegate.swift as the template writes it, moved to the scene life cycle. Idempotent: a source that already conforms to
 * `ExpoReactNativeFactoryProvider` is returned unchanged, so a second prebuild over the same tree is harmless.
 */
export function adoptSceneLifecycle(source: string): string {
  if (source.includes('ExpoReactNativeFactoryProvider')) return source;
  if (!source.includes(CLASS_LINE)) {
    throw new Error(
      `withSceneLifecycle: AppDelegate.swift no longer declares "${CLASS_LINE}". Expo's template has changed; check whether it adopts ` +
        'the scene life cycle itself (then remove this plugin) or update the plugin to the new shape.',
    );
  }
  if (!WINDOW_START.test(source)) {
    throw new Error(
      'withSceneLifecycle: AppDelegate.swift no longer creates its window and starts React Native the way the template did. Expo\'s ' +
        'template has changed; check whether it adopts the scene life cycle itself (then remove this plugin) or update the plugin.',
    );
  }
  return `${source.replace(CLASS_LINE, CLASS_LINE_ADOPTED).replace(WINDOW_START, WINDOW_START_ADOPTED).trimEnd()}\n${SCENE_DELEGATE_SOURCE}`;
}

const withSceneLifecycle: ConfigPlugin = (config) => {
  config = withInfoPlist(config, (c) => {
    // A copy: the mod results are mutated by whatever runs after this, and the constant is frozen.
    c.modResults.UIApplicationSceneManifest = JSON.parse(JSON.stringify(SCENE_MANIFEST));
    return c;
  });
  return withAppDelegate(config, (c) => {
    if (c.modResults.language !== 'swift') {
      throw new Error(`withSceneLifecycle: expected a Swift AppDelegate, found ${c.modResults.language}.`);
    }
    c.modResults.contents = adoptSceneLifecycle(c.modResults.contents);
    return c;
  });
};

export default withSceneLifecycle;
