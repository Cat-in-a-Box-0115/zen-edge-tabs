# Zen Edge Tabs

Makes [Zen Browser](https://zen-browser.app) on Windows look and behave like Chrome and Microsoft Edge: horizontal tabs along the top instead of the vertical sidebar.

**Download:** grab the zip from the [latest release](https://github.com/Cat-in-a-Box-0115/zen-edge-tabs/releases/latest) and follow [Install](#install).

![Zen with Edge-style tabs: the current tab joins the address bar row with curved feet](images/overview.png)

**Split view** (two pages side by side) shows as one tab with a split icon and a thin divider. While you're in the split, the whole pair is the current tab; from another tab it's plain like any other tab, and hovering it shows one pill over both pages.

![Split view pair, from another tab and from inside the split](images/split-view.png)

**The library** (Downloads, Media, Spaces, History…) opens over the page from the right, under its button:

![Library panel open on Downloads, on the right side](images/library.png)

- Chrome/Edge tab shapes, taken from Chromium's own code: 208px tabs with 10px corners and a 6px gap, a short rounded separator between them, the current tab joining the address bar row with 12px curved feet, and Chrome's rounded hover pill (stopping 6px above the address bar row). Tab icons and titles sit in the middle of that pill, and the buttons at both ends of the strip, including the Windows minimise/maximise/close, line up with them.
- The address bar is a little darker than its row, like Chrome's.
- A start page on Zen's empty tab and new tab pages, laid out like Chrome's new tab page: greeting and date, a search box that goes to the address bar, and buttons for Downloads, History, Spaces and Settings (needs the script).
- Drag tabs left and right to reorder them: neighbours slide aside smoothly like Chrome/Edge, and dragging a tab out of the window shows a preview card.
- Split view (two tabs in one window) is drawn as a single tab with a split icon and a divider.
- Folders, essentials and pinned tabs fit the horizontal strip.
- The library panel (Downloads, Media, Spaces, History…) is restyled and opens from the right side.
- Chrome-style toolbar row: a pill address bar, round button hovers, and bookmark chips. The page keeps Zen's own corners.
- When Zen shows its download box in the bottom-left corner (no library button on screen), clicking it opens Downloads (needs the script). The box only shows for about 2 seconds. If the library button is missing (it was on one PC after the Zen 1.25 update), open **Customize Toolbar…** and drag **Library** next to the Spaces buttons at the bottom of the sidebar; in this layout that spot is the right end of the tab strip.
- Little Zen (Zen 1.25's pop-up window for links from other apps) is left in Zen's own layout, so its buttons don't collide.
- No hard-coded colours. Everything follows your Zen theme.

Tested on Zen 1.26b on Windows 11 (125% scaling, maximized and in Little Zen) and on macOS. Zen updates can change its internals, so a future version may need fixes.

## Install

1. In Zen, open `about:support` and click **Open Folder** next to *Profile Folder*.
2. Copy everything in this repo's `chrome\` folder into the profile's `chrome\` folder (create it if it isn't there). If you already have a `userChrome.css`, merge the two files.
3. Copy `profile\user.js` into the profile folder itself (next to `prefs.js`, not into `chrome\`). It turns on `userChrome.css` and sets the Zen options this layout needs (multi-toolbar, address bar results in place, a real New Tab page, the bookmarks bar on the start page, and a slightly bigger thin page scrollbar). If you already have a `user.js`, add its lines to yours.
4. For drag-to-reorder and the tear-off preview, install the loader: right-click `loader\install-loader.ps1` and choose **Run with PowerShell**. It asks for admin rights because it copies two small files into `C:\Program Files\Zen Browser`.
5. Restart Zen.

Without step 4 you still get the full look; only the horizontal dragging is missing (Zen's own drag still moves tabs, but it thinks in up/down).

A Zen update or reinstall can remove the loader. Run `install-loader.ps1` again if dragging stops working.

## Uninstall

- Delete `userChrome.css`, `edge-tabs-dnd.uc.js` and `edge-tabs.manifest` from the profile's `chrome\` folder.
- Delete `user.js` from the profile folder (or the lines it added to yours).
- Remove the loader: run `loader\install-loader.ps1 -Uninstall` in PowerShell.
- Restart Zen.

## How it works

- `chrome/userChrome.css` does all the styling. The main block only applies in Zen's normal multi-toolbar layout. It switches off in single-toolbar mode, compact mode, fullscreen and while customising the toolbar, so those keep Zen's own look.
- `chrome/edge-tabs-dnd.uc.js` handles horizontal drag and drop, the drop marker and the tear-off preview.
- `loader/config.js` (Firefox "autoconfig") loads that script into each browser window, but only for profiles whose `chrome\` folder has `edge-tabs.manifest`. Other profiles are untouched.

## Files

| Path | Goes to |
| --- | --- |
| `chrome/userChrome.css` | profile `chrome\` |
| `chrome/edge-tabs-dnd.uc.js` | profile `chrome\` |
| `chrome/edge-tabs.manifest` | profile `chrome\` |
| `profile/user.js` | profile folder |
| `loader/config.js` | `C:\Program Files\Zen Browser\` (copied by the installer) |
| `loader/defaults/pref/config-prefs.js` | `C:\Program Files\Zen Browser\defaults\pref\` (copied by the installer) |
