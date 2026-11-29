# Top Subtitle Drag Fix Design

## Goal

Allow subtitles initially positioned at either `top` or `bottom` to move freely on both axes after dragging is enabled. Preserve the current drag bounds, saved custom coordinates, and reset behavior.

## Root Cause

The custom-position CSS rule sets `top` from the saved Y coordinate. A later rule targeting `.yb-subtitle-container[data-position="top"]` has equal specificity and overwrites `top` with the fixed default top offset, even when `data-position-custom="true"`. The bottom default rule does not set a later fixed `top`, so custom vertical movement works for bottom-positioned subtitles.

## Design

Make the custom-position rule take precedence over both default top and bottom placement rules. Limit the change to the subtitle positioning selectors in `content/content.css`. Keep the JavaScript drag calculations, persistence, and settings model unchanged.

When custom positioning is active, both `top` and `bottom` selections use the same normalized X/Y coordinates and existing player-bound clamping. When custom positioning is reset, the existing top/bottom selector resumes control of the default placement.

## Verification

- Add a regression assertion that checks custom positioning overrides the top/bottom default placement selectors.
- Run `node --test tests/subtitle_drag_scale.test.js`.
- Run the full Node test suite and syntax validation.
- Manually verify that dragging from both top and bottom positions changes X and Y and that reset restores the selected default position, if a YouTube browser session is available.

## Scope

No changes to drag threshold, pointer capture, coordinate conversion, persistence, scaling, or settings UI. No unrelated CSS or layout changes.
