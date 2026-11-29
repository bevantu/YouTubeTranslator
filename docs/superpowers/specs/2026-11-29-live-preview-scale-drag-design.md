# LIVE PREVIEW Scale and Drag Design

## Goal

Make the settings-page LIVE PREVIEW immediately reflect subtitle scale and subtitle dragging controls, including interactive dragging within the preview.

## Confirmed Behavior

- Changing Subtitle Scale updates the preview immediately and scales the complete caption group (both lines, padding, and spacing) without changing the configured base font size.
- Enabling subtitle dragging immediately indicates that dragging is enabled and allows the preview caption group to be dragged with the mouse.
- Disabling dragging immediately removes the enabled indication and prevents further preview dragging.
- Preview dragging uses coordinates local to the preview and does not update the persisted YouTube player position or any global subtitle position settings.
- Existing debounced persistence of display settings remains unchanged.
- Dragging is confined to the available area inside the preview. Pointer gestures that do not move the caption are not persisted as player positions.

## Implementation Scope

Use the existing settings-page `updatePreview()` path to apply scale and drag-enabled state. Add preview-only state and pointer handling in the options page; do not route preview pointer movement through `SubtitleManager` or `StorageHelper.updateSettings` for position. Keep the current preview markup and make narrowly scoped CSS changes to scale the caption group and communicate its enabled/disabled interaction state.

## Verification

- Regression tests verify that scale and drag toggle values are reflected by `updatePreview()` and that live input/change events update the preview.
- Tests verify that preview drag state is local and does not persist player-position settings.
- Run JavaScript syntax validation and the full Node test suite.
- Manually verify scale changes, drag affordance, drag boundaries, and toggle-off behavior in the options page when browser interaction tooling is available.

## Out of Scope

- Changing player subtitle positioning, global position persistence, or `SubtitleManager` drag behavior.
- Adding touch or keyboard dragging to the settings preview.
- Changing display-setting save timing or error handling.
