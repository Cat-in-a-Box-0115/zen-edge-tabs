# Handoff: tab dragging is slow and jittery

For Neon. Windows 11, Zen 1.26b (it updated from 1.25.1b on Dec 10).

## The problem
Dragging a tab along the strip should feel like Edge: the tab slides smoothly over its neighbours. On `main` it slides and looks right, but Cat reports it is **very slow and jittery**. Not fixed. Keep any fix small and the mod as light as possible.

## Versions
| Version | Page corners, gap | Scrollbar | Dragging |
|---|---|---|---|
| `2690f19` (Nov 28) | Zen's own (5px), 8px | default | old drag code |
| `v1.0.0` / `4a69ee2` (Dec 9) | 10px set (draws as 4.35px), 8px | default | same drag code; adds Chrome tab shapes, hover pill, start page |
| `c218812` (Dec 9, late) | 20px squircle, 6px | size 22 | same drag code; adds taller tabs (36px), 16px before the first tab, start page fixes |
| This commit (Dec 10) | Zen's own (5px), 8px | size 22 | changed, see below |

The drag part of `edge-tabs-dnd.uc.js` is identical from Nov 28 to `c218812`. Cat remembers dragging being fine in an earlier version; which change or Zen update made it worse was not found.

## Seen in a real mouse drag on v1.0.0
1. The current tab's bright shape stayed in its old spot. It is a gap in the strip's darkening, placed with CSS `anchor()` from the tab, and only `.tab-stack` moves.
2. The moving tab is see-through, so its title printed over the tab underneath.
3. Zen's split view offer (pointer over the middle of a tab's height for 0.5s) kept popping up grey blocks.

## What this commit does
- `slideDraggedTabs` sets `--edge-drag-shift` on `:root`, and the three darkening pieces in `userChrome.css` add it to their `anchor()` positions (fixes 1).
- `coverTabsUnder` clips whatever is under the moving tab with `clip-path` (fixes 2).
- `_handle_tabDragOverToSplit` is skipped in this layout (fixes 3). Holding a tab over another no longer makes a split.
- Page corners, shadow and gap are back to Zen's own.

## Where to look for the slowness
- **`--edge-drag-shift` on `:root`**: the main suspect. Changing it restyles the whole window: about 4ms per mouse step in a quick test, against 0.1ms for moving the tab alone and 6ms per frame at 165Hz. On `#navigator-toolbox` it was still 2.4ms. Moving the shape with a transform, or giving the dragged tab its own solid background, would avoid it.
- The tab only moves when a `dragover` event arrives; nothing smooths between them.
- Zen centres the tab on the pointer, so it jumps when grabbed (`translate = screen - draggedTab - tabSize / 2` in `ZenDragAndDrop.js`).
- Neighbours don't move aside as they do in Edge; a drop marker shows the landing spot.

None of these is confirmed as the cause of the jitter.

## Testing
Use a real mouse. Simulated drag events missed the split problem completely and made a broken version look fixed.
