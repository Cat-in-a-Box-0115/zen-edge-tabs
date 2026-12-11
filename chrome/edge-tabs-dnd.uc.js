// Edge-style tabs: the parts of the Edge layout that need a script.
// Dragging tabs left to right (1-3 below), keeping tab widths while
// closing tabs (4), and placing Zen's theme picker (5).
//
// Zen's drag code assumes its tab list is vertical: it decides "drop
// before or after this tab" from the mouse's up/down position and draws a
// horizontal line as the drop marker. With the horizontal tab strip from
// userChrome.css, that makes dragging tabs unpredictable. This patches
// only the drag code, and only while that layout is on screen: before or
// after comes from the left/right half of the tab, the marker becomes a
// vertical line at the tab's edge, and Zen's drag animation runs on the
// left/right axis. Anything else, or any other layout, is left to Zen.
//
// Loaded into each browser window by the loader in Zen's install folder
// (see config.js); lives in the profile's chrome folder.

(function () {
  "use strict";

  if (window.location.href !== "chrome://browser/content/browser.xhtml") {
    return;
  }

  // The horizontal layout is on screen when userChrome.css has turned the
  // window into a column (tabs above the page). Match the exact :root
  // selector from userChrome.css directly — avoids getComputedStyle, which
  // would force a synchronous style flush ~10x per dragover event.
  const HORIZONTAL_SELECTOR =
    ':not([zen-single-toolbar="true"], [zen-compact-mode="true"], [inDOMFullscreen="true"], [customizing], [zen-little-window])';
  const horizontal = () => document.documentElement.matches(HORIZONTAL_SELECTOR);

  function patch() {
    const tabs = gBrowser.tabContainer;
    const dnd = tabs.tabDragAndDrop;
    if (!dnd || dnd.__edgeTabsPatched) {
      return;
    }
    dnd.__edgeTabsPatched = true;

    // 1) Zen's drag animation reads tabs.verticalMode to pick its axis.
    //    Report "not vertical" while a drag event is being handled.
    let inDrag = 0;
    let proto = Object.getPrototypeOf(tabs);
    let desc = null;
    while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, "verticalMode"))) {
      proto = Object.getPrototypeOf(proto);
    }
    if (desc?.get) {
      const originalGet = desc.get;
      Object.defineProperty(tabs, "verticalMode", {
        configurable: true,
        get() {
          return inDrag > 0 && horizontal() ? false : originalGet.call(this);
        },
      });
    }
    // (handle_dragend too: it decides whether a dropped tab tears off into
    // a new window. On the vertical axis, a drop anywhere in the window
    // didn't count; on the horizontal one, dropping a little below the
    // strip does, like Edge.)
    for (const name of ["handle_dragover", "handle_drop", "_animateTabMove", "handle_dragend"]) {
      const original = dnd[name];
      if (typeof original !== "function") {
        continue;
      }
      dnd[name] = function (event, ...rest) {
        inDrag++;
        const rawScreenX = name === "_animateTabMove" ? event.screenX : 0;
        try {
          if (name === "_animateTabMove") {
            event = pastTheEnd(event);
          }
          return original.call(this, event, ...rest);
        } finally {
          inDrag--;
          if (name === "_animateTabMove") {
            slideDraggedTabs(event, rawScreenX);
          }
        }
      };
    }

    // Zen's drop transition animates tabs vertically (translateY) and its
    // drop-landing helper hides dropped tabs until dragend (intended for
    // macOS drag-image landing). Skip both in horizontal mode.
    for (const name of ["handle_drop_transition", "_landDragImageOnElements"]) {
      const original = dnd[name];
      if (typeof original === "function") {
        dnd[name] = function (...args) {
          if (!horizontal()) {
            return original.apply(this, args);
          }
        };
      }
    }

    // 1b) Like Edge, a dragged tab slides along the strip under the mouse
    //     (left/right only) instead of a free-floating picture of it. The
    //     picture is made invisible at drag start; the real tab moves.
    let blankImage = null;
    const originalStart = dnd.startTabDrag;
    if (typeof originalStart === "function") {
      dnd.startTabDrag = function (event, tab, ...rest) {
        const result = originalStart.call(this, event, tab, ...rest);
        if (horizontal() && !tab.hasAttribute("zen-essential") && !tab.pinned) {
          if (!blankImage) {
            blankImage = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
            blankImage.width = blankImage.height = 1;
          }
          try {
            event.dataTransfer.setDragImage(blankImage, 0, 0);
            // Zen puts its own picture back when the drag re-enters the window
            this.originalDragImageArgs = [blankImage, 0, 0];
          } catch (e) {
            console.error(e);
          }
          // where in the tab it was grabbed: the card is held at that spot
          const r = window.windowUtils.getBoundsWithoutFlushing(tab);
          preview.prepare(tab, event.clientX - r.left);
        }
        return result;
      };
    }

    // 1c) During the drag Zen swaps the picture: out of the window for a
    //     page snapshot (which Windows fades into a grey smudge), and over
    //     the page's edges for its split-view card (which then stays when
    //     the pointer leaves the window). For these drags, out of the window
    //     shows our tear-off card instead (below) and every other swap stays
    //     blank. (Zen's handlers do other work too, so only the picture
    //     changes.)
    const preview = tearOffPreview();
    const originalUpdate = DataTransfer.prototype.updateDragImage;
    if (typeof originalUpdate === "function") {
      DataTransfer.prototype.updateDragImage = function (image, ...rest) {
        if (!preview.active) {
          return originalUpdate.call(this, image, ...rest);
        }
        if (image && image === dnd._browserDragImageWrapper) {
          return originalUpdate.call(this, preview.picture, preview.grab.x, preview.grab.y);
        }
        return originalUpdate.call(this, blankImage, 0, 0);
      };
    }
    // 1b+) Smooth Edge/Chrome-style tab dragging:
    //      - Slide the dragged tab(s) on the GPU with translate3d, glued to
    //        the exact grab point (event.screenX - dragData.screenX, no jump
    //        to center) and coalesced to one update per animation frame.
    //      - Slide neighbour tabs aside to open a gap (pure GPU transform
    //        with a 150ms CSS transition, updated only when the target slot
    //        changes), so no tab ever sits underneath the dragged tab.
    //      - If Tab contrast > 0, move a tiny 3-div leaf overlay
    //        (#edge-drag-shade) on the GPU instead of mutating :root.
    const toolbox = document.getElementById("navigator-toolbox");
    const itemVisual = el =>
      el.hasAttribute("split-view-group")
        ? el.querySelector(":scope > .tab-group-container")
        : el.querySelector(".tab-stack");
    const stripElement = el =>
      el?.group?.hasAttribute("split-view-group") ? el.group : el;
    const getStripItems = () => {
      const section = toolbox.querySelector(
        "#tabbrowser-tabs zen-workspace[active] .zen-workspace-normal-tabs-section"
      );
      if (!section) {
        return { section: null, items: [] };
      }
      const items = [...section.children].filter(
        el =>
          !el.hidden &&
          (el.classList.contains("tabbrowser-tab") || el.hasAttribute("split-view-group")) &&
          !el.hasAttribute("zen-empty-tab")
      );
      return { section, items };
    };

    let dragShade = null;
    function ensureDragShade() {
      if (dragShade) {
        return dragShade;
      }
      const HTML = "http://www.w3.org/1999/xhtml";
      const wrap = document.createElementNS(HTML, "div");
      wrap.id = "edge-drag-shade";
      const left = document.createElementNS(HTML, "div");
      left.className = "edge-shade-left";
      const right = document.createElementNS(HTML, "div");
      right.className = "edge-shade-right";
      const top = document.createElementNS(HTML, "div");
      top.className = "edge-shade-top";
      wrap.append(left, right, top);
      toolbox.appendChild(wrap);
      dragShade = { wrap, left, right, top };
      return dragShade;
    }

    let dragState = null;
    let rafId = 0;
    let pendingShift = 0;
    let pendingDropEl = null;
    let pendingDropBefore = false;

    function initDragState(tab, data) {
      const { section, items } = getStripItems();
      if (!section || !items.length) {
        return null;
      }
      const movingEls = [];
      const movingSet = new Set();
      for (const m of data.movingTabs || [tab]) {
        const el = stripElement(m);
        if (el && !movingSet.has(el) && items.includes(el)) {
          movingSet.add(el);
          movingEls.push(el);
        }
      }
      if (!movingEls.length) {
        return null;
      }
      const bounds = el => window.windowUtils.getBoundsWithoutFlushing(el);
      const origIndices = movingEls.map(el => items.indexOf(el));
      const origFirst = Math.min(...origIndices);
      const origLast = Math.max(...origIndices);
      const firstRect = bounds(items[0]);
      const lastRect = bounds(items.at(-1));
      const firstMovingRect = bounds(items[origFirst]);
      const lastMovingRect = bounds(items[origLast]);
      const minShift = firstRect.left - firstMovingRect.left;
      const maxShift = lastRect.right - lastMovingRect.right;
      // Width of the moving block plus one tab gap (6px) so neighbours open
      // the exact slot width.
      const movingSpan = lastMovingRect.right - firstMovingRect.left;
      const gap = items.length > 1
        ? Math.max(0, bounds(items[1]).left - bounds(items[0]).right)
        : 6;
      const slotWidth = movingSpan + gap;

      const movingVisuals = movingEls.map(el => {
        el.setAttribute("edge-sliding", "");
        return itemVisual(el);
      }).filter(Boolean);
      const itemVisuals = items.map(itemVisual);

      if (gZenPinnedTabManager._dragIndicator) {
        gZenPinnedTabManager._dragIndicator.hidden = true;
      }

      // Set up GPU strip-shade overlay only if Tab contrast slider is > 0
      let shadeMode = null;
      let selectedItem = stripElement(gBrowser.selectedTab);
      if (Services.prefs.getIntPref("edgetabs.contrast", 0) > 0 && selectedItem && items.includes(selectedItem)) {
        const boxRect = bounds(section);
        const curRect = bounds(selectedItem);
        const shade = ensureDragShade();
        shade.wrap.style.top = `${boxRect.top}px`;
        shade.wrap.style.height = `${boxRect.height}px`;
        shade.wrap.style.transform = "translate3d(0px, 0, 0)";
        shade.left.style.width = `calc(100vw + ${curRect.left}px)`;
        shade.right.style.left = `${curRect.right}px`;
        shade.right.style.width = `calc(200vw - ${curRect.right}px)`;
        shade.top.style.left = `${curRect.left}px`;
        shade.top.style.width = `${curRect.width}px`;
        shade.top.style.height = `calc(${curRect.top - boxRect.top}px + var(--edge-tab-radius))`;
        shadeMode = movingSet.has(selectedItem) ? "moving" : "neighbour";
        toolbox.setAttribute("edge-drag-shade", shadeMode);
      }

      toolbox.setAttribute("edge-dragging", "");
      return {
        items,
        itemVisuals,
        movingEls,
        movingSet,
        movingVisuals,
        origFirst,
        origLast,
        minShift,
        maxShift,
        slotWidth,
        lastTargetIndex: origFirst,
        shadeMode,
        selectedIndex: selectedItem ? items.indexOf(selectedItem) : -1,
      };
    }

    function computeTargetIndex(state, dropEl, dropBefore) {
      const targetEl = stripElement(dropEl);
      if (!targetEl || state.movingSet.has(targetEl)) {
        return state.origFirst;
      }
      const idx = state.items.indexOf(targetEl);
      if (idx < 0) {
        return state.origFirst;
      }
      // Slot index in the strip where the moving block will land
      if (idx < state.origFirst) {
        return dropBefore ? idx : idx + 1;
      }
      if (idx > state.origLast) {
        return dropBefore ? idx - 1 : idx;
      }
      return state.origFirst;
    }

    function applyDragFrame() {
      rafId = 0;
      const state = dragState;
      if (!state) {
        return;
      }
      const tx = `translate3d(${pendingShift}px, 0, 0)`;
      for (const vis of state.movingVisuals) {
        vis.style.transform = tx;
      }
      if (state.shadeMode === "moving" && dragShade) {
        dragShade.wrap.style.transform = tx;
      }

      const targetIndex = computeTargetIndex(state, pendingDropEl, pendingDropBefore);
      if (targetIndex !== state.lastTargetIndex) {
        state.lastTargetIndex = targetIndex;
        const { items, itemVisuals, movingSet, origFirst, origLast, slotWidth } = state;
        let selectedShift = 0;
        for (let i = 0; i < items.length; i++) {
          if (movingSet.has(items[i])) {
            continue;
          }
          let dx = 0;
          if (targetIndex < origFirst && i >= targetIndex && i < origFirst) {
            dx = slotWidth;
          } else if (targetIndex > origLast && i > origLast && i <= targetIndex) {
            dx = -slotWidth;
          }
          const vis = itemVisuals[i];
          if (vis) {
            vis.style.transform = dx ? `translate3d(${dx}px, 0, 0)` : "";
          }
          if (i === state.selectedIndex) {
            selectedShift = dx;
          }
        }
        if (state.shadeMode === "neighbour" && dragShade) {
          dragShade.wrap.style.transform = `translate3d(${selectedShift}px, 0, 0)`;
        }
      }
    }

    function slideDraggedTabs(event, rawScreenX) {
      const tab = event.dataTransfer?.mozGetDataAt?.(TAB_DROP_TYPE, 0);
      const data = tab?._dragData;
      if (!horizontal() || !data || tab.pinned || tab.hasAttribute("zen-essential")) {
        return;
      }
      if (!dragState) {
        dragState = initDragState(tab, data);
        if (!dragState) {
          return;
        }
      }
      // Glue to the exact grab point (event.screenX - data.screenX), clamped
      // to the strip's normal-tabs range.
      const rawShift = (Number.isFinite(rawScreenX) ? rawScreenX : event.screenX) - data.screenX;
      pendingShift = Math.min(Math.max(rawShift, dragState.minShift), dragState.maxShift);
      pendingDropEl = data.dropElement;
      pendingDropBefore = !!data.dropBefore;
      if (!rafId) {
        rafId = requestAnimationFrame(applyDragFrame);
      }
    }

    const stopSliding = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      // Remove dragging attributes FIRST so transitions turn off before
      // transforms are cleared (no bounce-back animation on drop).
      toolbox.removeAttribute("edge-dragging");
      toolbox.removeAttribute("edge-drag-shade");
      if (dragShade) {
        dragShade.wrap.style.transform = "";
      }
      if (dragState) {
        for (const el of dragState.movingEls) {
          el.removeAttribute("edge-sliding");
        }
        for (const vis of dragState.itemVisuals) {
          if (vis) {
            vis.style.transform = "";
          }
        }
        dragState = null;
      }
    };
    for (const name of ["handle_drop", "handle_dragend", "handle_dragleave"]) {
      const original = dnd[name];
      if (typeof original !== "function") {
        continue;
      }
      dnd[name] = function (event, ...rest) {
        // dragleave fires when moving between tabs too; only stop once the
        // pointer has really left the tab strip
        if (name !== "handle_dragleave" || !document.getElementById("navigator-toolbox").contains(event.relatedTarget)) {
          if (name !== "handle_dragleave" || !event.relatedTarget) {
            stopSliding();
          }
        }
        return original.call(this, event, ...rest);
      };
    }
    window.addEventListener("dragend", stopSliding, true);
    // A drag cancelled with Esc can leave the dragged tab "pressed" (the
    // button release never reaches it): Zen shrinks pressed tabs, and a
    // shrunk tab drops out of the area Windows treats as "not for dragging
    // the window", so pressing it next moved the whole window. Un-press it.
    window.addEventListener("dragend", event => {
      const tab = event.target?.closest?.(".tabbrowser-tab");
      if (tab) {
        setTimeout(() => {
          if (tab.matches(":active")) {
            InspectorUtils.removeContentState(tab, 1 /* active */, true);
          }
        }, 0);
      }
    }, true);

    // Past the last tab (over the + button or the empty strip after it)
    // means "after the last tab", like Edge. Zen would treat the + as the
    // top of its list, so hand it the last tab instead.
    const lastTab = () =>
      gBrowser.visibleTabs.filter(t => !t.pinned && !t.hasAttribute("zen-empty-tab")).at(-1);
    function pastTheEnd(event) {
      if (!horizontal()) {
        return event;
      }
      const tab = lastTab();
      if (!tab) {
        return event;
      }
      const r = window.windowUtils.getBoundsWithoutFlushing(tab);
      if (event.clientX <= r.right) {
        return event;
      }
      const x = r.right - 1;
      return new Proxy(event, {
        get(target, prop) {
          if (prop === "target" || prop === "originalTarget") {
            return tab;
          }
          if (prop === "clientX") {
            return x;
          }
          if (prop === "screenX") {
            return Math.round(x + window.mozInnerScreenX);
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    // 1d) Zen offers a split view when a dragged tab stays over the middle of
    //     another tab's height for half a second. In a vertical list you only
    //     pass through there; along a horizontal strip the mouse is there all
    //     the time, so the offer kept interrupting the move. Not in this
    //     layout (dragging a tab onto the page still makes a split).
    const originalSplit = dnd._handle_tabDragOverToSplit;
    if (typeof originalSplit === "function") {
      dnd._handle_tabDragOverToSplit = function (event, ...rest) {
        if (!horizontal()) {
          return originalSplit.call(this, event, ...rest);
        }
      };
    }

    // 2) Before/after the tab under the mouse: its left or right half.
    let lastRect = null;
    let lastBefore = false;
    let lastOverPinned = false;
    const originalDropsBefore = dnd._dropsBefore;
    if (typeof originalDropsBefore === "function") {
      dnd._dropsBefore = function (event, rect) {
        if (!horizontal()) {
          lastRect = null;
          return originalDropsBefore.call(this, event, rect);
        }
        lastRect = rect;
        lastBefore = (event.clientX - rect.left) / rect.width <= 0.5;
        lastOverPinned = !!event.target?.closest?.(".zen-workspace-pinned-tabs-section");
        return lastBefore;
      };
    }

    // 3) The drop marker: hidden while normal tabs are sliding aside in the
    //    same window (the open gap shows the landing spot, like Edge/Chrome);
    //    for pinned tabs / folders / cross-window drags, show a vertical line.
    const originalPlace = dnd._placeDropIndicator;
    if (typeof originalPlace === "function") {
      dnd._placeDropIndicator = function (options) {
        const rect = lastRect;
        lastRect = null;
        if (!rect || !horizontal()) {
          return originalPlace.call(this, options);
        }
        const indicator = gZenPinnedTabManager.dragIndicator;
        if (dragState && !lastOverPinned) {
          indicator.hidden = true;
          return indicator;
        }
        indicator.hidden = false;
        if (options?.parent && indicator.parentNode !== options.parent) {
          options.parent.appendChild(indicator);
        }
        indicator.setAttribute("orientation", "vertical");
        const style = indicator.style;
        style.removeProperty("--indicator-left");
        style.removeProperty("--indicator-width");
        style.removeProperty("top");
        style.setProperty("--indicator-top", `${Math.round(rect.top)}px`);
        style.setProperty("--indicator-height", `${Math.round(rect.height)}px`);
        style.left = `${Math.round((lastBefore ? rect.left : rect.right) - 1)}px`;
        return indicator;
      };
    }
  }

  // 1d) The tear-off card: the tab's icon and title over a snapshot of the
  //     page, with a border, shown as the drag picture once the pointer
  //     leaves the window (where dropping opens the tab in a new window).
  //     Windows draws the drag picture itself, so it stays glued to the
  //     pointer, held by its title row where the tab was grabbed. Kept off
  //     screen otherwise; userChrome.css styles it.
  //     Windows fades a drag picture out towards its edges, away from the
  //     pointer, which left only half the card visible. So the card sits in
  //     a wide margin, painted at 1% so Firefox keeps it in the picture
  //     (it drops fully transparent edges) yet invisible: the fade happens
  //     in the margin and the whole card shows. (Windows still draws drag
  //     pictures at about 70% opacity; that part can't be changed.)
  function tearOffPreview() {
    const HTML = "http://www.w3.org/1999/xhtml";
    const WIDTH = 260, HEIGHT = 146, TITLE = 32, BORDER = 2, MARGIN = 300;
    let picture = null, card = null, canvas = null, icon = null, title = null, tab = null;
    let grab = { x: 0, y: 0 };
    const build = () => {
      const holder = document.createElementNS(HTML, "div");
      holder.id = "edge-tearoff-holder";
      picture = document.createElementNS(HTML, "div");
      picture.className = "edge-tearoff-picture";
      picture.style.padding = `${MARGIN}px`;
      card = document.createElementNS(HTML, "div");
      card.className = "edge-tearoff-card";
      const header = document.createElementNS(HTML, "div");
      header.className = "edge-tearoff-header";
      icon = document.createElementNS(HTML, "img");
      title = document.createElementNS(HTML, "span");
      header.append(icon, title);
      canvas = document.createElementNS(HTML, "canvas");
      card.append(header, canvas);
      picture.append(card);
      holder.append(picture);
      document.documentElement.append(holder);
    };
    const end = () => {
      tab = null;
    };
    window.addEventListener("dragend", end, true);
    window.addEventListener("drop", end, true);
    return {
      get active() {
        return !!tab;
      },
      get picture() {
        return picture;
      },
      get grab() {
        return grab;
      },
      prepare(draggedTab, grabX) {
        if (!card) {
          build();
        }
        tab = draggedTab;
        // the pointer's spot in the picture: on the title row, as far in as
        // it was on the tab
        const inX = Math.round(Math.min(Math.max(grabX || 24, 24), WIDTH - 24));
        grab = { x: MARGIN + BORDER + inX, y: MARGIN + BORDER + TITLE / 2 };
        icon.src = tab.getAttribute("image") || "chrome://global/skin/icons/defaultFavicon.svg";
        title.textContent = tab.label;
        const scale = window.devicePixelRatio;
        canvas.width = WIDTH * scale;
        canvas.height = HEIGHT * scale;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (tab.linkedBrowser && !tab.hasAttribute("pending")) {
          PageThumbs.captureToCanvas(tab.linkedBrowser, canvas).catch(() => {});
        }
      },
    };
  }

  // 4) Closing tabs with the mouse keeps the other tabs the same width, so
  //    the next tab's close button slides under the pointer, like Edge.
  //    They resize once the mouse leaves the tab strip, or 2.5 seconds
  //    after the last close. (Sets the width; userChrome.css applies it.)
  function lockTabWidthsWhileClosing() {
    const tabs = gBrowser.tabContainer;
    const toolbox = document.getElementById("navigator-toolbox");
    let timer = null;
    const unlock = () => {
      clearTimeout(timer);
      timer = null;
      tabs.removeAttribute("edge-locked");
      tabs.style.removeProperty("--edge-locked-tab-width");
    };
    tabs.addEventListener("TabClose", event => {
      const tab = event.target;
      if (!horizontal() || tab.pinned || !toolbox.matches(":hover")) {
        return;
      }
      if (!tabs.hasAttribute("edge-locked")) {
        const width = window.windowUtils.getBoundsWithoutFlushing(tab).width;
        if (!(width > 0)) {
          return;
        }
        tabs.style.setProperty("--edge-locked-tab-width", `${width}px`);
        tabs.setAttribute("edge-locked", "");
      }
      clearTimeout(timer);
      timer = setTimeout(unlock, 2500);
    });
    toolbox.addEventListener("mouseleave", () => {
      if (tabs.hasAttribute("edge-locked")) {
        unlock();
      }
    });
  }

  // 5) Zen opens its theme picker to the right of its sidebar; here the
  //    "sidebar" is the full-width tab strip, so it opened squashed against
  //    the screen edge. Open it below the address bar on the right instead.
  function placeThemePicker() {
    const picker = window.gZenThemePicker;
    if (!picker || picker.__edgeTabsPatched || typeof picker.openThemePicker !== "function") {
      return !!picker?.__edgeTabsPatched;
    }
    picker.__edgeTabsPatched = true;
    const original = picker.openThemePicker;
    picker.openThemePicker = function (event) {
      if (!horizontal()) {
        return original.call(this, event);
      }
      return PanelMultiView.openPopup(this.panel, document.getElementById("nav-bar"), {
        position: "bottomright topright",
        triggerEvent: event,
        x: -8,
        y: 2,
      });
    };
    return true;
  }

  // 6) Sliders in Zen's theme picker (each stored in a pref and applied
  //    as a CSS variable that userChrome.css uses):
  //    - Darkness: a darker theme (like Edge's near-black) than Zen's
  //      colour picker goes. edgetabs.darkness, 0-90 -> --edge-darkness
  //    - Tab contrast: how much darker the tab strip is than the current
  //      tab and the address bar row (those stay as they are).
  //      edgetabs.contrast, 0-60 -> --edge-strip-shade
  const SLIDERS = [
    { pref: "edgetabs.darkness", label: "Darkness", title: "Darken the theme colour", min: 0, max: 90, fallback: 0, cssVar: "--edge-darkness", toCss: v => v / 100 },
    { pref: "edgetabs.contrast", label: "Tab contrast", title: "Darken the tab strip so the current tab stands out", min: 0, max: 60, fallback: 0, cssVar: "--edge-strip-shade", toCss: v => v / 100 },
  ];
  function watchSliderPrefs() {
    for (const s of SLIDERS) {
      const apply = () => {
        const value = Math.min(s.max, Math.max(s.min, Services.prefs.getIntPref(s.pref, s.fallback)));
        document.documentElement.style.setProperty(s.cssVar, String(s.toCss(value)));
        const input = document.querySelector(`.edge-slider-row[data-pref="${s.pref}"] > input`);
        if (input && +input.value !== value) {
          input.value = value;
        }
      };
      apply();
      Services.prefs.addObserver(s.pref, apply);
      window.addEventListener("unload", () => Services.prefs.removeObserver(s.pref, apply), { once: true });
    }
  }
  // (the rows go into the theme picker, which Zen may create later; this
  // part can be retried until it's there)
  function sliders() {
    const addSliders = () => {
      const view = document.getElementById("PanelUI-zen-gradient-generator-view");
      if (!view) {
        return;
      }
      for (const s of SLIDERS) {
        if (view.querySelector(`.edge-slider-row[data-pref="${s.pref}"]`)) {
          continue;
        }
        const row = document.createXULElement("hbox");
        row.className = "edge-slider-row";
        row.dataset.pref = s.pref;
        const label = document.createXULElement("label");
        label.setAttribute("value", s.label);
        const input = document.createElementNS("http://www.w3.org/1999/xhtml", "input");
        input.type = "range";
        input.min = String(s.min);
        input.max = String(s.max);
        input.step = "1";
        input.value = String(Services.prefs.getIntPref(s.pref, s.fallback));
        input.title = s.title;
        input.addEventListener("input", () => Services.prefs.setIntPref(s.pref, +input.value));
        row.append(label, input);
        view.appendChild(row);
      }
    };
    const panel = window.gZenThemePicker?.panel;
    if (panel) {
      panel.addEventListener("popupshowing", addSliders);
      addSliders();
    }
    return !!panel;
  }

  // 8) A tab dragged in from another window: Zen shows no marker for it
  //    (its marker is for moves within a window), so show the same vertical
  //    line at the left or right edge of the tab under the mouse.
  function markDropsFromOtherWindows() {
    const tabs = gBrowser.tabContainer;
    const dnd = tabs.tabDragAndDrop;
    const indicator = () => gZenPinnedTabManager.dragIndicator;
    let shown = false;
    let watch = null;
    const hide = () => {
      clearInterval(watch);
      watch = null;
      if (shown) {
        shown = false;
        dnd.clearDragOverVisuals?.();
        // Take the marker out; Zen makes a fresh one when it next needs it
        const ind = gZenPinnedTabManager._dragIndicator;
        if (ind) {
          ind.remove();
          gZenPinnedTabManager._dragIndicator = null;
        }
      }
    };
    // A window that a tab was just torn off into gets dragovers but never
    // the drop or dragend, so also hide once no drag is going on.
    const dragService = Cc["@mozilla.org/widget/dragservice;1"].getService(Ci.nsIDragService);
    const watchForEnd = () => {
      if (!watch) {
        watch = setInterval(() => {
          if (!dragService.getCurrentSession(window)) {
            hide();
          }
        }, 250);
      }
    };
    tabs.addEventListener("dragover", event => {
      const dragged = event.dataTransfer?.mozGetDataAt?.(TAB_DROP_TYPE, 0);
      if (!horizontal() || !dragged || dragged.documentGlobal === window) {
        return;
      }
      const normal = gBrowser.visibleTabs.filter(t => !t.pinned && !t.hasAttribute("zen-empty-tab"));
      let target = event.target.closest?.(".tabbrowser-tab");
      let before;
      if (target && normal.includes(target)) {
        const r = window.windowUtils.getBoundsWithoutFlushing(target);
        before = event.clientX < r.left + r.width / 2;
      } else {
        target = normal.at(-1);
        before = false;
        if (!target) {
          return;
        }
      }
      const r = window.windowUtils.getBoundsWithoutFlushing(target);
      const ind = indicator();
      if (!ind) {
        return;
      }
      if (!ind.isConnected) {
        document.getElementById("navigator-toolbox").appendChild(ind);
      }
      ind.setAttribute("orientation", "vertical");
      ind.style.removeProperty("top");
      ind.style.setProperty("--indicator-top", `${Math.round(r.top)}px`);
      ind.style.setProperty("--indicator-height", `${Math.round(r.height)}px`);
      ind.style.left = `${Math.round((before ? r.left : r.right) - 1)}px`;
      ind.hidden = false;
      shown = true;
      watchForEnd();
    });
    tabs.addEventListener("dragleave", event => {
      if (!tabs.contains(event.relatedTarget)) {
        hide();
      }
    });
    tabs.addEventListener("drop", () => setTimeout(hide, 0));
    window.addEventListener("dragend", hide, true);
  }

  // 7) The pinned area (pinned tabs and folders) can be any width; tell
  //    userChrome.css how wide it is so the normal tabs get the rest.
  function measurePinnedArea() {
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const workspace = entry.target.closest("zen-workspace");
        workspace?.style.setProperty("--edge-pinned-width", `${Math.ceil(entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width)}px`);
      }
    });
    const watch = () => {
      for (const section of document.querySelectorAll("zen-workspace .zen-workspace-pinned-tabs-section")) {
        if (!section.__edgeTabsWatched) {
          section.__edgeTabsWatched = true;
          observer.observe(section);
        }
      }
    };
    watch();
    // new spaces get their own pinned area
    new MutationObserver(watch).observe(document.getElementById("tabbrowser-arrowscrollbox") || document.documentElement, { childList: true });
  }

  // 9) A tab torn off into its own window lands in an "unsynced" window,
  //    which Zen tints navy. Give it the theme colours of your other
  //    windows instead: copied here as --edge-copied-* variables, which
  //    userChrome.css applies (Zen keeps rewriting its own ones). Copied
  //    again whenever the window is focused, to follow theme changes.
  function matchThemeInTornOffWindow() {
    const root = document.documentElement;
    const copy = () => {
      if (root.getAttribute("zen-unsynced-window") !== "true") {
        return;
      }
      const source = [...Services.wm.getEnumerator("navigator:browser")].find(
        w => w !== window && !w.closed && w.document.documentElement.getAttribute("zen-unsynced-window") !== "true"
      );
      if (!source) {
        return;
      }
      const d = source.document;
      const read = (selector, name) => {
        const el = d.querySelector(selector);
        return el ? source.getComputedStyle(el).getPropertyValue(name).trim() : "";
      };
      const values = {
        "--edge-copied-bg": read("#zen-browser-background", "--zen-main-browser-background"),
        "--edge-copied-toolbar-bg": read("#zen-toolbar-background", "--zen-main-browser-background-toolbar") || read("#zen-browser-background", "--zen-main-browser-background-toolbar"),
        "--edge-copied-primary": read(":root", "--zen-primary-color"),
      };
      for (const [name, value] of Object.entries(values)) {
        if (value) {
          root.style.setProperty(name, value);
        }
      }
      // userChrome.css only uses the copies once all three are there
      if (Object.values(values).every(Boolean)) {
        root.setAttribute("edge-theme-copied", "");
      }
    };
    copy();
    // Zen marks the window a moment after it opens
    new MutationObserver(copy).observe(root, { attributeFilter: ["zen-unsynced-window"] });
    window.addEventListener("activate", copy);
  }

  // 10) Home screen picture: a "Home image" row in the theme picker. The
  //     chosen picture is copied into the profile's chrome folder (so it
  //     stays even if the original moves) and shown on Zen's empty screen
  //     by userChrome.css, through --edge-home-image. The pref
  //     edgetabs.homeImage holds the copy's file name.
  const HOME_PREF = "edgetabs.homeImage";
  // Only names this script makes are used (the file is deleted on
  // replace/remove, so a hand-edited pref must not point anywhere else)
  const homeName = () => {
    const name = Services.prefs.getStringPref(HOME_PREF, "");
    return /^edge-home-image-\d+\.\w+$/.test(name) ? name : "";
  };
  // The copy can go missing (the chrome folder replaced or cleaned out).
  // Then use no picture at all: with one set, the start page is see-through
  // and Zen's own new tab page would show through it.
  const homeFileExists = name => {
    try {
      const f = Services.dirsvc.get("UChrm", Ci.nsIFile);
      f.append(name);
      return f.exists();
    } catch (e) {
      return false;
    }
  };
  function watchHomeImage() {
    const root = document.documentElement;
    const apply = () => {
      let name = homeName();
      if (name && !homeFileExists(name)) {
        console.warn(`Edge tabs: home picture ${name} is missing from the chrome folder; showing none`);
        name = "";
      }
      if (name) {
        root.style.setProperty("--edge-home-image", `url("chrome://edgetabs/content/${encodeURIComponent(name)}")`);
      } else {
        root.style.removeProperty("--edge-home-image");
      }
      const status = document.querySelector('.edge-slider-row[data-pref="edgetabs.homeImage"] .edge-home-status');
      if (status) {
        status.setAttribute("value", name ? "set" : "none");
      }
    };
    apply();
    Services.prefs.addObserver(HOME_PREF, apply);
    window.addEventListener("unload", () => Services.prefs.removeObserver(HOME_PREF, apply), { once: true });
  }
  function homeImage() {
    const chromeDir = () => Services.dirsvc.get("UChrm", Ci.nsIFile);
    const removeCopy = () => {
      const old = homeName();
      if (old) {
        const f = chromeDir();
        f.append(old);
        try {
          if (f.exists()) {
            f.remove(false);
          }
        } catch (e) {
          console.error(e);
        }
      }
    };
    const choose = () => {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext, "Choose a home screen picture", Ci.nsIFilePicker.modeOpen);
      fp.appendFilters(Ci.nsIFilePicker.filterImages);
      fp.open(result => {
        if (result !== Ci.nsIFilePicker.returnOK || !fp.file) {
          return;
        }
        const ext = (fp.file.leafName.match(/\.\w+$/) || [".png"])[0].toLowerCase();
        // a new name each time, so the browser doesn't show a cached old one
        const name = `edge-home-image-${Date.now()}${ext}`;
        try {
          fp.file.copyTo(chromeDir(), name);
        } catch (e) {
          console.error(e);
          return;
        }
        removeCopy();
        Services.prefs.setStringPref(HOME_PREF, name);
      });
    };
    const clear = () => {
      removeCopy();
      Services.prefs.clearUserPref(HOME_PREF);
    };

    const addRow = () => {
      const view = document.getElementById("PanelUI-zen-gradient-generator-view");
      if (!view || view.querySelector('.edge-slider-row[data-pref="edgetabs.homeImage"]')) {
        return;
      }
      const row = document.createXULElement("hbox");
      row.className = "edge-slider-row";
      row.dataset.pref = HOME_PREF;
      const label = document.createXULElement("label");
      label.setAttribute("value", "Home image");
      const status = document.createXULElement("label");
      status.className = "edge-home-status";
      const existing = homeName();
      status.setAttribute("value", existing && homeFileExists(existing) ? "set" : "none");
      const pick = document.createXULElement("button");
      pick.setAttribute("label", "Choose…");
      pick.addEventListener("command", choose);
      const remove = document.createXULElement("button");
      remove.setAttribute("label", "Remove");
      remove.addEventListener("command", clear);
      row.append(label, status, pick, remove);
      view.appendChild(row);
    };
    const panel = window.gZenThemePicker?.panel;
    if (panel) {
      panel.addEventListener("popupshowing", addRow);
      addRow();
    }
    return !!panel;
  }

  // 11) New tab page = home screen. With "+" opening a real new tab
  //     (zen.urlbar.replace-newtab off), mark the window while a new tab
  //     page is showing, so userChrome.css can show the home picture on it,
  //     the same as the startup screen.
  function markHomePage() {
    const root = document.documentElement;
    const HOME = new Set(["about:newtab", "about:home"]);
    const update = () => {
      const spec = gBrowser.selectedBrowser?.currentURI?.spec || "";
      root.toggleAttribute("edge-home-page", HOME.has(spec.split("#")[0]));
    };
    gBrowser.tabContainer.addEventListener("TabSelect", update);
    // userChrome.css shows the bookmarks bar on Zen's start screen only
    // when it's set to "Only show on New Tab" (not "Never")
    const BM_PREF = "browser.toolbars.bookmarks.visibility";
    const bookmarks = () =>
      root.toggleAttribute("edge-bookmarks-newtab", Services.prefs.getCharPref(BM_PREF, "newtab") === "newtab");
    bookmarks();
    Services.prefs.addObserver(BM_PREF, bookmarks);
    window.addEventListener("unload", () => Services.prefs.removeObserver(BM_PREF, bookmarks), { once: true });
    // Zen's + button opens its floating search over the current page even
    // when new tabs are real tabs; send it the way Ctrl+T goes instead.
    window.addEventListener("command", event => {
      if (event.target?.id === "tabs-newtab-button" && horizontal() &&
          !Services.prefs.getBoolPref("zen.urlbar.replace-newtab", true)) {
        event.stopPropagation();
        event.preventDefault();
        BrowserCommands.openTab();
      }
    }, true);
    gBrowser.addProgressListener({
      onLocationChange: update,
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    });
    update();
  }

  // Opens Zen's library (the panel with Downloads, History, Spaces, ...)
  // on one of its sections
  function openLibrary(section) {
    const pick = () => {
      const tab = document.querySelector(`.zen-library-tab[data-section="${section}"]`);
      tab?.click();
      return !!tab;
    };
    if (document.querySelector("zen-library")?.hasAttribute("open")) {
      pick();
      return;
    }
    document.getElementById("cmd_zenToggleLibrary")?.doCommand();
    // the library fills itself in as it opens: try for up to ~20 frames
    let frames = 0;
    const tryPick = () => {
      if (!pick() && ++frames < 20) {
        requestAnimationFrame(tryPick);
      }
    };
    requestAnimationFrame(tryPick);
  }

  // 11) Zen's download box: when Zen can't see a library or downloads
  //     button, a new download flies to a small library icon in the
  //     bottom-left corner instead, which does nothing when clicked. Make
  //     it open the library on Downloads (userChrome.css makes it clickable
  //     once edge-download-box is set).
  function openDownloadsFromBox() {
    document.documentElement.setAttribute("edge-download-box", "");
    document.addEventListener("click", event => {
      if (event.button !== 0 || !event.target.closest?.(".zen-download-box-animation")) {
        return;
      }
      event.stopPropagation();
      openLibrary("downloads");
    }, true);
  }

  // 12) Start page, laid out like Chrome's account page (no picture): a
  //     greeting and the date, a search box (clicking it goes to the
  //     address bar, like Chrome's new tab page) and buttons for the
  //     library's sections. Shown over Zen's empty start screen and new tab
  //     pages; userChrome.css decides when (#edge-home).
  function startPage() {
    const wrapper = document.getElementById("zen-tabbox-wrapper");
    if (!wrapper || document.getElementById("edge-home")) {
      return;
    }
    const html = (tag, cls, text) => {
      const el = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
      if (cls) {
        el.className = cls;
      }
      if (text) {
        el.textContent = text;
      }
      return el;
    };
    const home = html("div");
    home.id = "edge-home";

    const title = html("div", "edge-home-title");
    const sub = html("div", "edge-home-sub");

    const search = html("button", "edge-home-search");
    search.append(html("span", "edge-home-icon edge-icon-search"), html("span", "edge-home-placeholder", "Search or enter address"));
    search.addEventListener("click", () => {
      gURLBar.focus();
      gURLBar.select();
    });

    const chips = html("div", "edge-home-chips");
    const chip = (label, icon, action) => {
      const b = html("button", "edge-home-chip");
      b.append(html("span", `edge-home-icon edge-icon-${icon}`), html("span", "", label));
      b.addEventListener("click", action);
      chips.append(b);
    };
    chip("Downloads", "downloads", () => openLibrary("downloads"));
    chip("History", "history", () => openLibrary("history"));
    chip("Spaces", "spaces", () => openLibrary("spaces"));
    chip("Settings", "settings", () => openPreferences());

    home.append(title, sub, search, chips);
    wrapper.append(home);

    // greeting for the time of day (with first name if signed in to sync)
    // and today's date
    const refresh = () => {
      const account = window.UIState?.get?.() || {};
      const signedIn = account.status === "signed_in";
      const hour = new Date().getHours();
      const greeting = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
      const name = signedIn ? (account.displayName || "").split(" ")[0] : "";
      title.textContent = name ? `${greeting}, ${name}` : greeting;
      sub.textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    };
    refresh();
    gBrowser.tabContainer.addEventListener("TabSelect", refresh);
    Services.obs.addObserver(refresh, "sync-ui-state:update");
    const timer = setInterval(refresh, 60 * 1000);
    window.addEventListener("unload", () => {
      clearInterval(timer);
      gBrowser.tabContainer.removeEventListener("TabSelect", refresh);
      Services.obs.removeObserver(refresh, "sync-ui-state:update");
    }, { once: true });
  }

  // Zen may create its theme picker a little later: try every second for
  // up to 30 seconds
  function whenThemePickerReady(hook) {
    if (hook()) {
      return;
    }
    let tries = 0;
    const retry = setInterval(() => {
      if (hook() || ++tries > 30) {
        clearInterval(retry);
      }
    }, 1000);
  }

  function start() {
    matchThemeInTornOffWindow();
    markHomePage();
    watchHomeImage();
    watchSliderPrefs();
    patch();
    lockTabWidthsWhileClosing();
    measurePinnedArea();
    markDropsFromOtherWindows();
    openDownloadsFromBox();
    startPage();
    whenThemePickerReady(homeImage);
    whenThemePickerReady(sliders);
    whenThemePickerReady(placeThemePicker);
  }

  if (window.gBrowser?.tabContainer?.tabDragAndDrop) {
    start();
  } else {
    window.addEventListener("MozAfterPaint", function onPaint() {
      if (window.gBrowser?.tabContainer?.tabDragAndDrop) {
        window.removeEventListener("MozAfterPaint", onPaint);
        start();
      }
    });
  }
})();
