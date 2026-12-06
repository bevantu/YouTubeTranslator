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

// Rendering and gesture assertions live in tests/browser/subtitle_interactions.test.cjs.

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
