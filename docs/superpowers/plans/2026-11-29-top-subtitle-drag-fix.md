# Top Subtitle Drag Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let subtitles initially positioned at either `top` or `bottom` move freely on both axes after dragging, while preserving reset-to-default behavior.

**Architecture:** The bug is caused by a later `data-position="top"` CSS selector overriding the custom-position `top` coordinate. Strengthen only the custom-position selector in `content/content.css` so it wins over the existing default placement rules, and add a CSS regression assertion to the current subtitle drag tests. JavaScript coordinate calculation and persistence stay unchanged.

**Tech Stack:** CSS, Node.js built-in test runner (`node:test`)

## Global Constraints

- Preserve the current drag bounds, saved custom coordinates, and reset behavior.
- Do not change drag threshold, pointer capture, coordinate conversion, persistence, scaling, or settings UI.
- Keep the existing `top`/`bottom` selector authoritative whenever custom positioning is reset.

---

### Task 1: Add CSS precedence regression coverage

**Files:**
- Modify: `tests/subtitle_drag_scale.test.js`

**Interfaces:**
- Consumes: Existing stylesheet text loaded from `content/content.css` by the current rendering test.
- Produces: A regression assertion that custom-position declarations are more specific than default top/bottom selectors.

- [ ] **Step 1: Add the failing assertion**

In the existing `subtitle rendering uses a reusable nested visual layer` test, after loading `css`, add an assertion for the custom-position selector and its top coordinate declaration:

```js
assert.match(css, /\.yb-subtitle-container\[data-position-custom="true"\]\[data-position\]\s*\{[^}]*top:\s*var\(--yb-position-y/);
```

This test should specifically match a custom selector with greater specificity than `.yb-subtitle-container[data-position="top"]`, rather than matching the original equal-specificity selector.

- [ ] **Step 2: Run the focused test and confirm the regression assertion fails**

Run: `node --test tests/subtitle_drag_scale.test.js`
Expected: FAIL on the new selector-specificity assertion because the existing custom selector has the same specificity as the later top-position selector.

- [ ] **Step 3: Strengthen the custom-position selector**

In `content/content.css`, change the selector beginning at the custom position block from:

```css
.yb-subtitle-container[data-position-custom="true"] {
```

to:

```css
.yb-subtitle-container[data-position-custom="true"][data-position] {
```

Keep all declarations in the block unchanged. The additional attribute selector raises specificity above both default top/bottom placement rules, so the saved custom `top` coordinate remains effective regardless of the selected default position.

- [ ] **Step 4: Run focused and full verification**

Run: `node --test tests/subtitle_drag_scale.test.js`
Expected: PASS.

Run: `npm run check`
Expected: Syntax check passes and all Node tests pass.

- [ ] **Step 5: Review the final diff**

Run: `git diff --check` and inspect `git diff -- content/content.css tests/subtitle_drag_scale.test.js`.
Expected: Only the custom-position selector specificity and its regression assertion are changed; no JavaScript drag behavior is modified.

## Spec Coverage Review

- Both initial positions support two-axis custom movement: covered by selector precedence fix.
- Reset returns to existing top/bottom default layout: preserved by requiring `data-position-custom="true"` for the stronger selector.
- Drag calculations and persistence remain unchanged: enforced by task scope and diff review.
- Automated regression coverage and full verification: covered by Task 1 Steps 1–4.
- Manual YouTube validation: optional as the approved design specifies, and requires an available authenticated browser session.
