// The UIScene life cycle (plugins/withSceneLifecycle.ts), asserted the only way it can be without a device.
//
// Its failure is total and invisible here: an app built with the iOS 27 SDK that does not adopt scenes is stopped by UIKit at launch,
// on an iPhone and an iPad alike, and nothing in this suite builds or launches the app. So what is checked is the plugin's own
// transform, against AppDelegate.swift exactly as `expo prebuild` writes it from expo-template-bare-minimum 57.0.35 — a copy rather
// than a read, because `ios/` is gitignored and a test that read it would depend on whether someone had run prebuild.

import { describe, expect, it } from 'vitest';

import config from '../app.config';
import { SCENE_DELEGATE_CLASS, SCENE_MANIFEST, adoptSceneLifecycle } from '../plugins/withSceneLifecycle';

const TEMPLATE_APP_DELEGATE = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return super.application(app, open: url, options: options) || RCTLinkingManager.application(app, open: url, options: options)
  }

  // Universal Links
  public override func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    let result = RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)
    return super.application(application, continue: userActivity, restorationHandler: restorationHandler) || result
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
  // Extension point for config-plugins

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    // needed to return the correct URL for expo-dev-client.
    bridge.bundleURL ?? bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")
#else
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
`;

describe('the scene life cycle', () => {
  const adopted = adoptSceneLifecycle(TEMPLATE_APP_DELEGATE);

  it('is what the template lacks: its app delegate makes its own window and starts React Native in it', () => {
    expect(TEMPLATE_APP_DELEGATE).toContain('window = UIWindow(frame: UIScreen.main.bounds)');
    expect(TEMPLATE_APP_DELEGATE).not.toContain('SceneDelegate');
  });

  it('leaves the window and the React Native start to the scene delegate', () => {
    expect(adopted).not.toContain('UIWindow(frame:');
    expect(adopted).not.toContain('factory.startReactNative(');
    // The factory itself is still made, and kept, by the app delegate: the scene delegate looks it up there.
    expect(adopted).toContain('let factory = ExpoReactNativeFactory(delegate: delegate)');
    expect(adopted).toContain('reactNativeFactory = factory');
    expect(adopted).toContain('return super.application(application, didFinishLaunchingWithOptions: launchOptions)');
  });

  it('makes the app delegate the factory provider the scene delegate needs', () => {
    expect(adopted).toContain('class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {');
    // The protocol's two requirements are the template's own properties.
    expect(adopted).toContain('var window: UIWindow?');
    expect(adopted).toContain('var reactNativeFactory: RCTReactNativeFactory?');
  });

  it('declares the scene delegate in the app target, under the name Info.plist gives it', () => {
    expect(adopted).toMatch(/^class SceneDelegate: ExpoAppSceneDelegate \{\}$/m);
    expect(SCENE_DELEGATE_CLASS).toBe('$(PRODUCT_MODULE_NAME).SceneDelegate');
    expect(SCENE_MANIFEST.UISceneConfigurations.UIWindowSceneSessionRoleApplication).toEqual([
      { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: SCENE_DELEGATE_CLASS },
    ]);
  });

  it('keeps the links working: the URL and user-activity handlers stay on the app delegate, where the scene delegate forwards them', () => {
    expect(adopted).toContain('RCTLinkingManager.application(app, open: url, options: options)');
    expect(adopted).toContain('RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)');
  });

  it('asks for one window: one connection and one store, never a second copy fighting the first', () => {
    expect(SCENE_MANIFEST.UIApplicationSupportsMultipleScenes).toBe(false);
  });

  it('is idempotent, so a second prebuild over the same tree changes nothing', () => {
    expect(adoptSceneLifecycle(adopted)).toBe(adopted);
  });

  it('refuses a template it does not recognise rather than patching it blind', () => {
    expect(() => adoptSceneLifecycle(TEMPLATE_APP_DELEGATE.replace('class AppDelegate: ExpoAppDelegate {', 'class AppDelegate: Other {'))).toThrow(
      /template has changed/,
    );
    expect(() => adoptSceneLifecycle(TEMPLATE_APP_DELEGATE.replace('in: window,', 'in: someWindow,'))).toThrow(/template has changed/);
  });

  it('is one of the config plugins prebuild runs', () => {
    expect(config.plugins).toContain('./plugins/withSceneLifecycle');
  });
});
