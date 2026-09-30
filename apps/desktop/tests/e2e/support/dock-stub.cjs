// E2E: the Dock belongs to whoever is at the Mac (ARCHITECTURE §5.8b, §5.10). Preloaded into the app under test's main process
// (`electron -r dock-stub.cjs out/main/index.js`, harness.ts launch), so it runs before any of MuxCode's own code: main sets the Dock
// icon's menu once, at `ready`, which a stub put in after launch (app.evaluate) could miss. The menu main asks for (every window by title,
// then Main Window) is kept here instead, for a journey to read and click (harness dockMenu / clickDockMenu); the badge and the bounce do
// nothing. Only ever loaded by the harness: nothing of the app refers to it.
'use strict';

const { app } = require('electron');

const record = { menus: [], badges: [], bounces: 0 };
globalThis.__e2eDock = record;
if (app.dock) {
  app.dock.setMenu = (menu) => {
    record.menus.push(menu);
  };
  app.dock.setBadge = (text) => {
    record.badges.push(String(text));
  };
  app.dock.bounce = () => {
    record.bounces++;
    return -1;
  };
  // The harness checks these marks after launch: a stub that did not take would leave the test instance's own Dock icon to main.
  for (const name of ['setMenu', 'setBadge', 'bounce']) app.dock[name].e2eStub = true;
}
