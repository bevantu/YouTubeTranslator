# Subtitle Drag and Percentage Scaling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add globally persisted subtitle scaling and optional drag positioning on YouTube, with resize-aware placement, preserved word clicks, and reset to the existing top/bottom layout.

**Architecture:** `StorageHelper` normalizes global scale, drag state, and position. The options page saves display changes through its existing partial-settings path. `SubtitleManager` owns a separate positioning container and scaled visual wrapper, pointer gesture handling, geometry/clamping, and persistence; `content.js` applies settings and owns the scale keyboard shortcut. Keep all features in the existing scripts and CSS; use DOM-level regression tests in the existing Node test suite without adding dependencies.

**Tech Stack:** Chrome Extension Manifest V3, vanilla JavaScript, CSS custom properties and Pointer Events, Node.js built-in test runner.

## Global Constraints

- `subtitleScalePercent` is an integer clamped to 1–300 and defaults to 100.
- `subtitleDragEnabled` defaults to false; disabling it must not reset a saved location.
- X/Y percentages describe the available travel range of the scaled subtitle container inside the player; 0% is the start edge and 100% is the end edge.
- If scaled content is larger than the player on an axis, preserve the selected scale, anchor at that axis's start edge, and allow overflow without clipping or automatic downscaling.
- Until `subtitlePositionCustom` is true, the existing top/bottom selector controls layout. Resetting custom position returns to that selector; stale normalized coordinates are ignored.
- A drag starts only after movement exceeds 5 CSS pixels; smaller gestures preserve existing word and playback click behavior.
- Scaling applies to the complete subtitle visual component without changing base font-size settings.
- Scale shortcuts are Ctrl+Alt+ArrowUp and Ctrl+Alt+ArrowDown, changing by 10 percentage points and ignoring editable controls and unrelated modifier combinations.
- Preserve unrelated settings through existing partial-settings merge behavior and do not add runtime dependencies.

---

## File Map

- `lib/storage.js`: defaults and normalization/clamping for scale, drag toggle, normalized coordinates, and custom-position state.
- `options/options.html`: slider, scale value, drag toggle, and reset-position action in Display Settings.
- `options/options.js`: load, collect, validate, live-save, and reset newly added display settings through the existing save path.
- `options/options.css`: compact styles consistent with existing form controls and responsive layout.
- `content/subtitle.js`: create/retain the nested visual wrapper; apply scale/position; pointer drag threshold and capture; geometry calculations; resize/content reflow handling; persist final position.
- `content/content.js`: reflect settings changes to the subtitle manager/container, handle scale shortcuts, and avoid treating scale/drag settings as restart-required.
- `content/content.css`: position the outer container independently from the scaled visual wrapper; preserve existing default placement and content styling.
- `tests/settings_and_capture.test.js`: storage migration/default/clamp and settings synchronization assertions.
- `tests/manifest.test.js`: static assertions for markup/script/style behavior where useful.
- `tests/subtitle_drag_scale.test.js` (new): focused pure-geometry and DOM interaction tests if the current VM harness can provide minimal DOM fakes; keep helpers local to the test unless another test has a genuine need for reuse.

## Task 1: Normalize and persist global display settings

**Files:**
- Modify: `lib/storage.js`
- Test: `tests/settings_and_capture.test.js`

**Interfaces:**
- Produces normalized settings fields: `subtitleScalePercent`, `subtitleDragEnabled`, `subtitlePositionX`, `subtitlePositionY`, and `subtitlePositionCustom`.
- Reuse existing `StorageHelper.normalizeSettings`, `saveSettings`, and `updateSettings`; do not introduce a parallel settings API.

- [ ] **Step 1: Add failing normalization tests**

Add tests asserting defaults are 100, false, 50, 100, false respectively; scale is converted to an integer and clamped to 1–300; coordinates are finite integers clamped to 0–100; invalid booleans fall back safely; legacy partial settings retain new defaults and unrelated fields.

- [ ] **Step 2: Run the focused test and confirm failure**

Run: `node --test tests/settings_and_capture.test.js`
Expected: the new assertions fail because the five fields are not yet normalized.

- [ ] **Step 3: Implement defaults and normalization**

Add the five defaults to `DEFAULT_SETTINGS`. In `normalizeSettings`, convert scale and coordinates from numeric inputs, reject non-finite values, clamp to the specified ranges, normalize integer precision, and accept the custom/drag flags only as booleans. Preserve all existing normalization and unknown fields.

- [ ] **Step 4: Verify normalization and partial saves**

Run: `node --test tests/settings_and_capture.test.js`
Expected: PASS, including the existing partial-settings preservation test.

- [ ] **Step 5: Commit the storage contract**

```bash
git add lib/storage.js tests/settings_and_capture.test.js
git commit -m "feat: normalize subtitle drag and scale settings"
```

## Task 2: Add settings page controls and reset behavior

**Files:**
- Modify: `options/options.html`
- Modify: `options/options.js`
- Modify: `options/options.css`
- Test: `tests/settings_and_capture.test.js`

**Interfaces:**
- Settings IDs: `subtitleScale`, `subtitleScaleValue`, `subtitleDragEnabled`, `resetSubtitlePosition`.
- The options page persists scale and drag state with `StorageHelper.updateSettings(collectDisplaySettings())`.
- Reset action persists `{ subtitlePositionCustom: false }` and leaves coordinates untouched; selector layout resumes in content script.

- [ ] **Step 1: Add failing static and options-save tests**

Assert the Display Settings markup contains a 1–300 range with step 1, a drag toggle, and a reset-position button. Extend the options-page harness (or current static assertions if it does not execute options.js) to verify these fields are included in display-save patches and reset clears only custom-position state.

- [ ] **Step 2: Run focused tests and confirm failure**

Run: `node --test tests/settings_and_capture.test.js tests/manifest.test.js`
Expected: new control and save assertions fail.

- [ ] **Step 3: Add accessible controls and styles**

Add the range input with `min="1"`, `max="300"`, `step="1"`, default 100, a live textual percentage value, an enabled-by-user checkbox defaulting false, and a reset-position button. Add visible labels/accessible names and style them using existing `.form-group`, `.form-range`, toggle, and button patterns. Preserve mobile single-column behavior.

- [ ] **Step 4: Wire load, live display save, and reset**

Add controls to `els`; populate the range, value, and checkbox from normalized settings. Update the value on `input`, include scale and drag state in `collectDisplaySettings`, and register their input/change events with `scheduleDisplaySave`. The reset button calls `StorageHelper.updateSettings({ subtitlePositionCustom: false })`, updates local `settings`, shows existing save feedback, and handles save failure by restoring values from current settings.

- [ ] **Step 5: Run focused tests**

Run: `node --test tests/settings_and_capture.test.js tests/manifest.test.js`
Expected: PASS.

- [ ] **Step 6: Commit settings controls**

```bash
git add options/options.html options/options.js options/options.css tests/settings_and_capture.test.js tests/manifest.test.js
git commit -m "feat: add subtitle scale and drag controls"
```

## Task 3: Separate visual scaling from positioning and implement geometry

**Files:**
- Modify: `content/subtitle.js`
- Modify: `content/content.css`
- Test: `tests/subtitle_drag_scale.test.js` (new)

**Interfaces:**
- `SubtitleManager.updateDisplayTransform(settings)` applies CSS scale and selected/custom position settings to the current subtitle container.
- Pure helpers exposed on `SubtitleManager` for deterministic testing: `getTravelRange(playerSize, containerSize)`, `positionToPixels(percent, travelRange)`, and `pixelsToPosition(offset, travelRange)`; zero/negative travel range maps to zero.
- The existing outer `#yt-bilingual-subtitles.yb-subtitle-container` remains the positioning layer. A single child `.yb-subtitle-visual` wraps rendered original/translation lines and receives `transform: scale(...)` with top-left origin.

- [ ] **Step 1: Write failing geometry and wrapper tests**

Cover available travel range for fitting/equal/oversize dimensions, 0%/50%/100% conversion, rounding to integer percentages, clamped offsets, zero travel range, and wrapper creation that does not duplicate on repeated initialization.

- [ ] **Step 2: Run new tests and confirm failure**

Run: `node --test tests/subtitle_drag_scale.test.js`
Expected: FAIL because helpers and wrapper are not implemented.

- [ ] **Step 3: Implement geometry helpers and visual wrapper**

Create the nested visual child once and ensure all rendered subtitle lines are children of it. Do not alter line font sizes or the existing subtitle content generation path. Measure rendered scaled dimensions using the visual wrapper's bounding rectangle (or unscaled dimensions multiplied by scale, consistently) and use the player rectangle for available ranges.

- [ ] **Step 4: Apply position and scale without transform conflicts**

Keep the outer positioning transform independent of scaling. Apply scale only to `.yb-subtitle-visual`. In non-custom mode retain existing `data-position` top/bottom CSS rules. In custom mode position the outer layer using calculated left/top offsets. If a measured dimension exceeds player bounds, use start offset zero and do not clamp scale or clip overflow.

- [ ] **Step 5: Add focused geometry and wrapper tests**

Verify calculations with multiple player/container sizes and 1%, 100%, 300% scale dimensions. Confirm repeated wrapper initialization is idempotent and default top/bottom layout remains selected while custom is false.

- [ ] **Step 6: Run tests and commit**

Run: `node --test tests/subtitle_drag_scale.test.js tests/manifest.test.js`
Expected: PASS.

```bash
git add content/subtitle.js content/content.css tests/subtitle_drag_scale.test.js tests/manifest.test.js
git commit -m "feat: add scalable subtitle positioning layer"
```

## Task 4: Implement drag gestures, persistence, and reflow handling

**Files:**
- Modify: `content/subtitle.js`
- Modify: `content/content.js`
- Test: `tests/subtitle_drag_scale.test.js`

**Interfaces:**
- `SubtitleManager.updateDisplayTransform(settings)` is called whenever display settings are applied.
- `SubtitleManager.installDragHandlers()` installs one set of handlers and reads current normalized settings.
- On completed drag, the manager calls `StorageHelper.updateSettings({ subtitlePositionX, subtitlePositionY, subtitlePositionCustom: true })` once, after pointer release; it does not write storage on each pointer move.

- [ ] **Step 1: Add failing drag and lifecycle tests**

Test that drag-disabled gestures are not intercepted; enabled gestures under or equal to 5 CSS pixels do not enter drag mode; movement greater than 5 pixels starts drag; words remain clickable for non-drag gestures; dragging clamps both axes when content fits; oversized axes stay anchored at zero; pointer cancel releases capture without persisting an incomplete gesture; only completed drag persists normalized coordinates/custom true.

- [ ] **Step 2: Run tests and confirm failure**

Run: `node --test tests/subtitle_drag_scale.test.js`
Expected: FAIL for missing handlers and reflow behavior.

- [ ] **Step 3: Implement thresholded Pointer Events**

On pointerdown record pointer ID, start coordinates, original rectangle, and target; do not prevent default or capture yet. Once Euclidean movement exceeds 5 CSS pixels, switch to drag, capture that pointer, prevent selection/playback pointer behavior for the active drag, and update the outer container's position. On pointerup persist once only if a drag started; on pointercancel/lost capture clear transient state without saving. Avoid starting from non-primary mouse buttons and ignore a second simultaneous pointer.

- [ ] **Step 4: Clamp coordinates and persist final normalized values**

Calculate travel range independently for X/Y from player size minus scaled visual size. Clamp pixel offsets to `[0, travelRange]` when positive; use zero for zero travel. Convert final offsets to rounded percentages and save them together with custom true. When a custom position is loaded, reconstruct pixel offsets from saved percentages against current travel ranges.

- [ ] **Step 5: Reapply after size and content changes**

Observe player size with `ResizeObserver`; observe only the subtitle container's content subtree for child/text/attribute changes without watching style mutations that the manager itself writes. Recalculate and reapply position after scale updates, subtitle rerenders, player resize, and fullscreen-driven size changes. Disconnect observers and remove listeners in manager teardown if such lifecycle exists; otherwise guard installation against duplicates and ensure stale player nodes are not retained through SPA navigation.

- [ ] **Step 6: Integrate settings application and verify tests**

Call `updateDisplayTransform` from initialization, `applyCssSettings`/`applySettings`, and storage-change application paths. Ensure changes to scale and drag state do not enter `RESTART_SETTING_KEYS`; update existing settings-change tests if needed.

Run: `node --test tests/subtitle_drag_scale.test.js tests/settings_and_capture.test.js`
Expected: PASS.

- [ ] **Step 7: Commit drag and responsive positioning**

```bash
git add content/subtitle.js content/content.js tests/subtitle_drag_scale.test.js tests/settings_and_capture.test.js
git commit -m "feat: drag and persist subtitle position"
```

## Task 5: Add and test scale keyboard shortcuts

**Files:**
- Modify: `content/content.js`
- Test: `tests/subtitle_drag_scale.test.js` or `tests/settings_and_capture.test.js` (place alongside current content-script VM tests)

**Interfaces:**
- `Ctrl+Alt+ArrowUp` and `Ctrl+Alt+ArrowDown` modify `subtitleScalePercent` through `StorageHelper.updateSettings` by ±10.
- Use existing `isEditableTarget(event.target)` and ensure current extension enabled state is honored.

- [ ] **Step 1: Add failing keydown tests**

Test +10 and -10; clamp at 300 and 1; no-op without exactly Ctrl+Alt; no-op on editable inputs/contenteditable; prevent default only when the shortcut is accepted; persist via the existing settings update path.

- [ ] **Step 2: Run focused test and confirm failure**

Run: `node --test tests/settings_and_capture.test.js`
Expected: scale shortcut assertions fail.

- [ ] **Step 3: Implement shortcut in existing keydown listener**

Add handling for `event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey` and ArrowUp/ArrowDown. Clamp against 1–300, prevent default, and update only scale. Leave existing Alt+Shift+B/P behavior intact. Ignore editable target and disabled extension.

- [ ] **Step 4: Verify shortcuts and commit**

Run: `node --test tests/settings_and_capture.test.js tests/subtitle_drag_scale.test.js`
Expected: PASS.

```bash
git add content/content.js tests/settings_and_capture.test.js tests/subtitle_drag_scale.test.js
git commit -m "feat: add subtitle scale keyboard shortcuts"
```

## Task 6: Full verification and manual browser acceptance

**Files:**
- Modify only if verification finds a feature-specific defect; otherwise no additional files.

- [ ] **Step 1: Run complete automated verification**

Run: `npm run check`
Expected: JavaScript syntax validation and all Node tests PASS.

- [ ] **Step 2: Manually verify on YouTube**

Verify drag toggle defaults off; off-state word clicks and playback continue; on-state under-threshold gestures still click words; dragging moves subtitles and preserves the final position across reload/navigation; changing top/bottom does not override custom position; reset restores selected top/bottom placement; slider selects every integer 1–300 and persists; keyboard changes scale by 10 and clamps at both ends; scaled background/padding/gaps move together; resize, fullscreen, content changes, and SPA navigation recalculate bounds; an oversized subtitle remains at 1–300% scale and overflows from the start edge rather than clipping or shrinking; panel positioning and translations remain unchanged.

- [ ] **Step 3: Review final diff and commit verified fixes**

Run: `git diff --check` and `git status --short`.
Expected: no whitespace errors; only feature files changed. Commit any verification-driven fixes with focused tests.

---

## Spec Coverage Self-Review

- Global settings, defaults, validation, and partial-save preservation: Task 1.
- Settings slider, toggle, reset, and live persistence: Task 2.
- Full-component scale and separation of position/scale transforms: Task 3.
- Normalized position, drag threshold, click preservation, storage, clamping, resize/content/fullscreen changes, and oversize overflow behavior: Tasks 3–4.
- Keyboard shortcuts and editable-target/modifier guards: Task 5.
- Initialization, storage changes, SPA navigation, subtitle recreation, automated suite, and manual verification: Tasks 4 and 6.
- Scope and no additional dependency constraints: all tasks; the plan adds no runtime dependencies or translation changes.
