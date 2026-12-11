// Edge-style tabs (chrome\userChrome.css) needs these. Delete this file
// and userChrome.css to go back to Zen's normal layout.
user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);
user_pref("zen.view.use-single-toolbar", false);
user_pref("zen.view.compact.enable-at-startup", false);
// The address bar's results always open in place under it (like Edge),
// never as Zen's floating search box.
user_pref("zen.urlbar.behavior", "default");
// Each window keeps its own tabs (like Edge): turn off Zen's window sync.
user_pref("zen.window-sync.enabled", false);
// "+" and Ctrl+T open a real New Tab page (the start page with your home
// picture) instead of Zen's floating search over the current page.
user_pref("zen.urlbar.replace-newtab", false);
// Bookmarks bar only on that start page.
user_pref("browser.toolbars.bookmarks.visibility", "newtab");
// Page scrollbar: a little bigger than the default thin one
user_pref("widget.non-native-theme.scrollbar.size.override", 22);
