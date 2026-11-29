// Edge-style tabs loader for Zen. (Firefox skips this first line.)
//
// Zen runs this file at startup because defaults\pref\config-prefs.js
// points to it. It looks in the Zen profile's chrome folder for
// edge-tabs.manifest; if that is there, it loads edge-tabs-dnd.uc.js from
// the same folder into every browser window. Profiles without that file
// are not affected.
//
// To remove: delete this file and defaults\pref\config-prefs.js from
// Zen's install folder.

try {
  const chromeDir = Cc["@mozilla.org/file/directory_service;1"]
    .getService(Ci.nsIProperties)
    .get("UChrm", Ci.nsIFile);
  const manifest = chromeDir.clone();
  manifest.append("edge-tabs.manifest");
  if (manifest.exists()) {
    Components.manager
      .QueryInterface(Ci.nsIComponentRegistrar)
      .autoRegister(manifest);
    const loader = Cc["@mozilla.org/moz/jssubscript-loader;1"].getService(
      Ci.mozIJSSubScriptLoader
    );
    const observer = {
      observe(win) {
        if (win.location.href !== "chrome://browser/content/browser.xhtml") {
          return;
        }
        try {
          loader.loadSubScript(
            "chrome://edgetabs/content/edge-tabs-dnd.uc.js",
            win
          );
        } catch (e) {
          Components.utils.reportError(e);
        }
      },
    };
    Cc["@mozilla.org/observer-service;1"]
      .getService(Ci.nsIObserverService)
      .addObserver(observer, "browser-delayed-startup-finished");
  }
} catch (e) {
  Components.utils.reportError(e);
}
