# LIVE PREVIEW Scale and Drag Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the settings-page LIVE PREVIEW immediately apply subtitle scale and support visibly enabled, local mouse dragging.

**Architecture:** Extend the existing options-page `updatePreview()` to set preview-only scale and drag state from the form. Keep mouse dragging isolated to the preview caption element, storing coordinates only in local DOM/state and constraining movement to the preview video bounds. Add regression coverage in the existing Node VM-based settings test file; make focused CSS changes in the options stylesheet.

**Tech Stack:** Vanilla JavaScript, CSS, Node.js built-in test runner, VM-based DOM stubs.

## Global Constraints

- Scale applies to the complete caption group without changing its base font-size setting.
- Dragging is confined to the preview area and does not persist player-position settings.
- Existing debounced display-settings persistence remains unchanged.
- Disabling dragging immediately removes the enabled indication and prevents preview dragging.
- No changes to player subtitle positioning or `SubtitleManager` behavior.

---

## File Structure

- `options/options.js`: Form-driven preview state, immediate updates, and preview-only mouse dragging.
- `options/options.css`: Caption scaling, drag-enabled affordance, and local positioning styles.
- `tests/settings_and_capture.test.js`: Regression tests for preview synchronization and no player-position persistence.

## Task 1: Add Preview State Regression Tests

**Files:**
- Modify: `tests/settings_and_capture.test.js`
- Modify: `options/options.js`

**Interfaces:**
- The options page continues to initialize on `DOMContentLoaded`.
- `updatePreview()` synchronizes `data-scale`/`data-drag-enabled` (or equivalent CSS state) and scale CSS variable from the current form values.
- Preview mouse movement mutates preview caption positioning only; it must not call storage update for position fields.

- [ ] **Step 1: Write failing source-level tests**

Add a test asserting `updatePreview()` reads `els.subtitleScale.value` and `els.subtitleDragEnabled.checked`, updates preview style/state, and the scale input handler calls `updatePreview()`. Add a test asserting preview drag handling exists but does not call `StorageHelper.updateSettings` with `subtitlePositionX`, `subtitlePositionY`, or `subtitlePositionCustom`.

```js
test('live preview applies scale and drag state immediately', () => {
  const options = readFileSync(join(root, 'options/options.js'), 'utf8');
  assert.match(options, /els\.subtitleScale\.addEventListener\('input',[\s\S]*?updatePreview\(\)/);
  assert.match(options, /--preview-scale/);
  assert.match(options, /subtitleDragEnabled\.checked/);
  assert.match(options, /data-drag-enabled/);
});

test('live preview dragging stays local and respects toggle state', () => {
  const options = readFileSync(join(root, 'options/options.js'), 'utf8');
  assert.match(options, /pointerdown|mousedown/);
  assert.match(options, /pointermove|mousemove/);
  assert.match(options, /data-drag-enabled/);
  assert.doesNotMatch(options, /updateSettings\(\{[^}]*subtitlePosition[XYCustom]/);
});
```

- [ ] **Step 2: Run only the new tests and confirm failure**

Run: `node --test --test-isolation=none tests/settings_and_capture.test.js`
Expected: New tests fail because `updatePreview()` does not currently use scale/drag state and preview drag handlers are absent.

- [ ] **Step 3: Keep tests scoped to current code conventions**

Use source assertions consistent with this test file's existing checks. Confirm the no-persistence assertion specifically targets preview drag code, without rejecting the existing reset action or standard debounced display save.

- [ ] **Step 4: Commit the failing regression tests**

```bash
git add tests/settings_and_capture.test.js
git commit -m "test: cover live preview scale and dragging"
```

## Task 2: Implement Immediate Preview Scale and Drag State

**Files:**
- Modify: `options/options.js`
- Modify: `options/options.css`

**Interfaces:**
- `updatePreview()` remains the single function synchronizing preview appearance from form state.
- `initializePreviewDragging()` (or equivalent local initializer) binds mouse/pointer handlers once to the existing preview elements.
- Preview state is represented locally by caption inline `left`/`top` coordinates or CSS custom properties; no settings-storage API persists these coordinates.

- [ ] **Step 1: Update the scale input handler to refresh preview immediately**

In the existing `els.subtitleScale` `input` listener, keep the percentage label update and invoke `updatePreview()` before the debounced persistence listener runs.

- [ ] **Step 2: Add preview-only scale and drag state to `updatePreview()`**

Set a CSS variable such as `--preview-scale` to `Number(els.subtitleScale.value) / 100`, and set `els.preview.dataset.dragEnabled` from `els.subtitleDragEnabled.checked`. `updatePreview()` already runs from `scheduleDisplaySave()` synchronously on input/change, so toggle state changes immediately without changing save timing.

- [ ] **Step 3: Add mouse dragging local to preview**

Bind handlers to `.preview-video` and `.preview-captions`. On mousedown, begin only if dragging is enabled and the target is within `.preview-captions`; track pointer offset from the caption box. During mousemove, compute new coordinates relative to `.preview-video`, clamp left/top to `[0, previewSize - captionSize]`, set caption `left`/`top`, and switch off bottom/top anchoring by setting `bottom: auto`. On mouseup, clear the active drag state. When disabled, mouse down must not start a drag. Do not call `StorageHelper` from these handlers.

- [ ] **Step 4: Style scale and enabled affordance**

Apply `transform: scale(var(--preview-scale, 1))` to `.preview-captions` with `transform-origin: center` and stable positioning. Add a visible cursor/outline or restrained state marker under `.subtitle-preview[data-drag-enabled="true"] .preview-captions`; use `cursor: grab` and `cursor: grabbing` while active. When disabled, retain the normal cursor and do not show the enabled indicator. Preserve current top/bottom selector behavior until the user locally drags.

- [ ] **Step 5: Run the focused settings tests**

Run: `node --test --test-isolation=none tests/settings_and_capture.test.js`
Expected: PASS, including both new live-preview regression tests.

- [ ] **Step 6: Commit the implementation**

```bash
git add options/options.js options/options.css
git commit -m "fix: apply scale and dragging in live preview"
```

## Task 3: Verify Complete Change

**Files:**
- Verify: `options/options.js`
- Verify: `options/options.css`
- Verify: `tests/settings_and_capture.test.js`

- [ ] **Step 1: Run syntax validation**

Run: `npm run check:syntax`
Expected: PASS with no JavaScript syntax errors.

- [ ] **Step 2: Run the full test suite**

Run: `npm test`
Expected: All tests PASS.

- [ ] **Step 3: Inspect final diff for scope and persistence safety**

Run: `git diff HEAD~2..HEAD --check` and `git diff HEAD~2..HEAD -- options/options.js options/options.css tests/settings_and_capture.test.js`
Expected: No whitespace errors; changes remain limited to options preview behavior and its tests; preview drag does not store global position.

- [ ] **Step 4: Commit verification-only changes if required**

Only if verification exposes a needed correction, add a regression assertion, implement the minimal fix, rerun the affected test and full suite, then commit with `fix: correct live preview interaction bounds`.
