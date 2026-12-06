# Subtitle Drag and Percentage Scaling Design

## Goal

Allow viewers to reposition YouTube bilingual subtitles by dragging and resize the complete subtitle component by percentage, with global settings shared across videos.

## Confirmed Behavior

- Position, scale, and drag-enabled state are global settings shared across YouTube videos.
- Subtitle position is stored as X/Y percentages of the subtitle container's available travel range within the YouTube player. A value of 0% anchors the container at the left/top edge, and 100% anchors it at the right/bottom edge. Position is restored after player resizing and subtitle-container recreation.
- When the scaled subtitle co
- ntainer fits within the player, its full rectangle is constrained to the player bounds. If it is larger than the player in either dimension, preserve the selected scale and anchor it at the start edge for that dimension; allow overflow rather than clipping or reducing the scale. That dimension's available travel range is zero.
- Default position is controlled by the existing `top`/`bottom` selector until the user drags. This preserves the existing layout, including its size-dependent bottom offset.
- A setting-page toggle enables direct mouse dragging. When disabled, subtitle dragging is not active; subtitle word clicks and playback interactions remain available. When enabled, movement beyond a 5 CSS pixel drag threshold starts dragging; pointer gestures below the threshold remain clicks so word interactions continue to work.
- Scale range is 1%–300%, with a default of 100%.
- Scale applies to the complete subtitle component: original line, translated line, backgrounds, padding, and spacing. Existing base font size remains the 100% baseline.
- The settings-page range control provides 1% precision and updates the stored value.
- During playback, `Ctrl+Alt+ArrowUp` and `Ctrl+Alt+ArrowDown` change scale by 10 percentage points, clamped to 1%–300%. The settings slider can set any integer percentage for 1% precision.
- Keyboard shortcuts do not fire while an editable control is focused.

## Architecture

`StorageHelper` owns defaults and validation for global scale, drag toggle, and normalized player coordinates. The existing `subtitlePosition` selector remains authoritative while `subtitlePositionCustom` is false; the normalized coordinates are used only for a custom position. The options page exposes scale, drag, and reset-position controls and saves display changes through the existing storage synchronization path. `content.js` applies these settings after initialization, storage changes, YouTube SPA navigation, and player/container recreation. The subtitle container uses CSS variables for scale and coordinates; Pointer Events update its position during a drag and persist the final normalized coordinates. The existing content-script keydown handler implements the scale shortcuts.

Use a nested visual wrapper or equivalent CSS scaling boundary so visual scaling does not corrupt the container's positioning transform or drag-coordinate calculations. Preserve existing top/bottom placement for users without saved custom coordinates, and convert the default bottom placement into a normalized position when a drag establishes a custom position.

Keep pointer drag handling on the positioning container and scale only its nested visual content. Distinguish a drag from a click using a 5 CSS pixel movement threshold: below the threshold, leave the pointer gesture available to existing word and playback interactions; after the threshold, capture movement for dragging. Calculate the normalized coordinates against the available travel range (`player size - scaled container size`) independently for each axis. Recalculate dimensions and clamp the saved position after player/container resize, scale changes, and subtitle content changes. If a scaled container exceeds the player on an axis, keep the selected scale, anchor it at the start edge on that axis, and allow overflow without clipping.

## Data and Validation

- `subtitleScalePercent`: integer, clamped to 1–300, default 100.
- `subtitleDragEnabled`: boolean, default false.
- `subtitlePositionX`: normalized percentage from 0 to 100, default 50 (centered) and used only when custom position is active.
- `subtitlePositionY`: normalized percentage from 0 to 100, default 100 (end of available travel range) and used only when custom position is active.
- `subtitlePositionCustom`: boolean, default false; becomes true after a user drag and returns to false through the reset-position action.
- Invalid or missing values normalize to safe defaults without dropping unrelated settings.

Coordinates describe the subtitle container's top-left anchor within the player's available travel range on each axis; 0% is the start edge and 100% is the end edge. Drag calculations account for the scaled container dimensions. If the container is larger than the player on an axis, its travel range is zero and it is anchored at the start edge while overflowing. When the scaled subtitle rectangle fits in the player, constrain the full rectangle to player bounds; otherwise preserve the selected scale and allow overflow without clipping or auto-scaling down. A pointer gesture starts as a potential click. Movement beyond the 5 CSS pixel threshold turns it into a drag; gestures below threshold remain uncaptured as drags, preserving word clicks and playback interactions. Resize observation reapplies and reclamps the saved location after player resizing or changes to scale or rendered subtitle dimensions.

## Error Handling and Compatibility

- Disabling dragging changes pointer behavior only; it does not reset the saved location.
- Resetting custom position clears `subtitlePositionCustom` and resumes the existing `top`/`bottom` selector layout; stored coordinate values may remain but are ignored until the next drag.
- Existing position selector (`top`/`bottom`) determines the initial placement while `subtitlePositionCustom` is false. Once a custom position has been saved by dragging, the custom coordinate takes precedence across videos; changing `top`/`bottom` does not discard it. Provide a reset-position action in display settings to clear the custom-position state and resume using the selector.
- Existing base font size, display mode, word interaction, playback click behavior, panel positioning, and translation behavior remain unchanged.
- Storage updates use the existing partial-settings merge so unrelated settings are preserved.
- On videos without a ready player or subtitle container, settings remain saved and are applied when the DOM becomes available.

## Verification

- Unit-test normalization defaults and clamping for scale and coordinates, including partial settings preservation.
- Test the settings page collects and persists scale and drag-enabled state through its existing display-save behavior.
- Test drag coordinate conversion and bounds clamping for multiple player/container sizes.
- Test subtitle rendering applies scale without changing the base font-size values, and applies position after initialization/recreation.
- Test `Ctrl+Alt+ArrowUp/ArrowDown` step by 10 percentage points, clamp at both bounds, and do nothing for editable targets or unrelated modifier combinations.
- Run JavaScript syntax validation and the full Node test suite; manually verify drag, resize, fullscreen, settings persistence, SPA video navigation, word clicks, and keyboard scale adjustment on YouTube.

## Out of Scope

- Per-video positions or scale values.
- Pinch gestures, wheel-based scaling, or changing YouTube's native captions.
- A settings-page visual drag canvas; dragging occurs on the player when enabled.
- Changes to translation requests or subtitle content generation.
