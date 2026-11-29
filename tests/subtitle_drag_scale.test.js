const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');

function loadSubtitleManager() {
  const context = vm.createContext({
    StorageHelper: { getVocabulary: async () => ({}) },
    document: {},
    window: {},
    console
  });
  const source = readFileSync(join(root, 'content/subtitle.js'), 'utf8');
  vm.runInContext(`${source}\nglobalThis.__manager = SubtitleManager;`, context);
  return context.__manager;
}

test('subtitle rendering uses a reusable nested visual layer', () => {
  const source = readFileSync(join(root, 'content/subtitle.js'), 'utf8');
  assert.match(source, /ensureSubtitleVisual\(\)/);
  assert.match(source, /visual\.innerHTML = ''/);
  assert.match(source, /visual\.appendChild\(line\)/);
  assert.match(source, /visual\.appendChild\(tLine\)/);
  assert.doesNotMatch(source, /container\.innerHTML = ''/);
  const css = readFileSync(join(root, 'content/content.css'), 'utf8');
  assert.match(css, /\.yb-subtitle-visual\s*\{[^}]*transform-origin:\s*center top;/);
  assert.match(css, /\.yb-subtitle-container\[data-position-custom="true"\] \.yb-subtitle-visual\s*\{[^}]*transform-origin:\s*top left;/);
  assert.match(css, /\.yb-subtitle-container\[data-position-custom="true"\]\[data-position\]\s*\{[^}]*top:\s*var\(--yb-position-y/);
  assert.match(css, /\.yb-subtitle-container\[data-position-custom="true"\]\[data-position\]\s*\{[^}]*width:\s*max-content/);
});

test('drag handling uses the configured threshold and persists only completed gestures', () => {
  const source = readFileSync(join(root, 'content/subtitle.js'), 'utf8');
  assert.match(source, /Math\.hypot\(dx, dy\) > 5/);
  assert.match(source, /!this\.settings\?\.subtitleDragEnabled/);
  assert.match(source, /pointercancel/);
  assert.match(source, /suppressNextClick = true/);
  assert.match(source, /subtitlePositionCustom: true/);
  assert.match(source, /StorageHelper\.updateSettings\(patch\)/);
  assert.match(source, /new ResizeObserver\(\(\) => this\.updateDisplayTransform\(\)\)/);
  assert.match(source, /new MutationObserver\(\(\) => this\.updateDisplayTransform\(\)\)/);
});

test('subtitle geometry maps percentages to available travel ranges', () => {
  const manager = loadSubtitleManager();
  assert.equal(manager.getTravelRange(1000, 300), 700);
  assert.equal(manager.getTravelRange(500, 500), 0);
  assert.equal(manager.getTravelRange(400, 500), 0);
  assert.equal(manager.positionToPixels(0, 700), 0);
  assert.equal(manager.positionToPixels(50, 700), 350);
  assert.equal(manager.positionToPixels(100, 700), 700);
  assert.equal(manager.positionToPixels(120, 700), 700);
  assert.equal(manager.positionToPixels(50, 0), 0);
  assert.equal(manager.pixelsToPosition(0, 700), 0);
  assert.equal(manager.pixelsToPosition(350, 700), 50);
  assert.equal(manager.pixelsToPosition(700, 700), 100);
  assert.equal(manager.pixelsToPosition(900, 700), 100);
  assert.equal(manager.pixelsToPosition(20, 0), 0);
});
