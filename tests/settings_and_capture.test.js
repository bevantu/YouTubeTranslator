const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');

function loadStorage(initialSettings = {}) {
  const state = { settings: initialSettings };
  const chrome = {
    storage: {
      sync: {
        get(key, callback) {
          callback({ settings: state.settings });
        },
        set(value, callback) {
          state.settings = value.settings;
          callback?.();
        }
      },
      local: {
        get(key, callback) { callback({}); },
        set(value, callback) { callback?.(); }
      }
    }
  };
  const context = vm.createContext({ chrome, console });
  const source = readFileSync(join(root, 'lib/storage.js'), 'utf8');
  vm.runInContext(`${source}\nglobalThis.__storage = StorageHelper;`, context);
  return { storage: context.__storage, state };
}

test('settings migration produces one valid display mode and safe visual values', () => {
  const { storage } = loadStorage();
  const migrated = storage.normalizeSettings({
    proficiencyLevel: 'intermediate',
    showOriginalSubtitle: false,
    showTranslatedSubtitle: true,
    fontSize: 99,
    subtitleBackgroundOpacity: -2,
    knownWordColor: 'not-a-color'
  });

  assert.equal(migrated.proficiencyLevel, 'middle');
  assert.equal(migrated.subtitleDisplayMode, 'translated');
  assert.equal(migrated.showOriginalSubtitle, false);
  assert.equal(migrated.showTranslatedSubtitle, true);
  assert.equal(migrated.fontSize, 32);
  assert.equal(migrated.subtitleBackgroundOpacity, 0);
  assert.equal(migrated.knownWordColor, storage.DEFAULT_SETTINGS.knownWordColor);
});

test('subtitle drag and scale settings normalize defaults, ranges, and invalid values', () => {
  const { storage } = loadStorage();
  const defaults = storage.normalizeSettings();
  assert.equal(defaults.subtitleScalePercent, 100);
  assert.equal(defaults.subtitleDragEnabled, false);
  assert.equal(defaults.subtitlePositionX, 50);
  assert.equal(defaults.subtitlePositionY, 100);
  assert.equal(defaults.subtitlePositionCustom, false);

  const normalized = storage.normalizeSettings({
    subtitleScalePercent: 301.9,
    subtitleDragEnabled: true,
    subtitlePositionX: -12.4,
    subtitlePositionY: 67.8,
    subtitlePositionCustom: true
  });
  assert.equal(normalized.subtitleScalePercent, 300);
  assert.equal(normalized.subtitleDragEnabled, true);
  assert.equal(normalized.subtitlePositionX, 0);
  assert.equal(normalized.subtitlePositionY, 68);
  assert.equal(normalized.subtitlePositionCustom, true);

  const invalid = storage.normalizeSettings({
    subtitleScalePercent: 'invalid',
    subtitleDragEnabled: 'true',
    subtitlePositionX: Infinity,
    subtitlePositionY: 101,
    subtitlePositionCustom: 1
  });
  assert.equal(invalid.subtitleScalePercent, 100);
  assert.equal(invalid.subtitleDragEnabled, false);
  assert.equal(invalid.subtitlePositionX, 50);
  assert.equal(invalid.subtitlePositionY, 100);
  assert.equal(invalid.subtitlePositionCustom, false);
});

test('display settings page exposes and saves scale, drag, and position reset controls', () => {
  const html = readFileSync(join(root, 'options/options.html'), 'utf8');
  const options = readFileSync(join(root, 'options/options.js'), 'utf8');

  assert.match(html, /<input type="range" id="subtitleScale"[^>]*min="1"[^>]*max="300"[^>]*step="1"/);
  assert.match(html, /id="subtitleDragEnabled"/);
  assert.match(html, /id="resetSubtitlePosition"/);
  assert.match(options, /subtitleScalePercent:\s*parseInt\(els\.subtitleScale\.value\)/);
  assert.match(options, /subtitleDragEnabled:\s*els\.subtitleDragEnabled\.checked/);
  assert.match(options, /updateSettings\(\{\s*subtitlePositionCustom:\s*false\s*\}\)/);
});

test('live preview applies scale and drag state immediately', () => {
  const options = readFileSync(join(root, 'options/options.js'), 'utf8');

  assert.match(options, /els\.subtitleScale\.addEventListener\('input',[\s\S]*?updatePreview\(\)/);
  assert.match(options, /--preview-scale/);
  assert.match(options, /subtitleDragEnabled\.checked/);
  assert.match(options, /dataset\.dragEnabled/);
  const css = readFileSync(join(root, 'options/options.css'), 'utf8');
  assert.match(css, /\.preview-captions\s*\{[^}]*transform:\s*scale\(var\(--preview-scale, 1\)\)/);
  assert.match(css, /data-drag-enabled="true"\]\s+\.preview-captions\s*\{[^}]*cursor:\s*grab/);
});

test('live preview dragging stays local and respects the enabled toggle', () => {
  const options = readFileSync(join(root, 'options/options.js'), 'utf8');

  const dragHandler = options.match(/function initializePreviewDragging\(\) \{[\s\S]*?(?=\n    function updatePreview\(\))/)?.[0] || '';
  assert.match(dragHandler, /mousedown/);
  assert.match(dragHandler, /mousemove/);
  assert.match(dragHandler, /mouseup/);
  assert.match(dragHandler, /dataset\.dragEnabled|subtitleDragEnabled\.checked/);
  assert.doesNotMatch(dragHandler, /StorageHelper/);
});

test('scale keyboard shortcut requires Ctrl+Alt, steps by ten, and ignores editable targets', () => {
  const content = readFileSync(join(root, 'content/content.js'), 'utf8');
  assert.match(content, /event\.ctrlKey && event\.altKey && !event\.shiftKey && !event\.metaKey/);
  assert.match(content, /event\.code === 'ArrowUp' \? 10 : -10/);
  assert.match(content, /Math\.min\(300, Math\.max\(1, currentSettings\.subtitleScalePercent \+ delta\)\)/);
  assert.match(content, /StorageHelper\.updateSettings\(\{ subtitleScalePercent \}\)/);
  assert.match(content, /if \(!currentSettings\?\.enabled \|\| isEditableTarget\(event\.target\)\) return/);
});

test('partial settings saves preserve unrelated preferences', async () => {
  const { storage, state } = loadStorage({
    enabled: true,
    targetLanguage: 'ja',
    nativeLanguage: 'zh',
    subtitleDisplayMode: 'original',
    fontSize: 16
  });

  const saved = await storage.saveSettings({ fontSize: 22 });
  assert.equal(saved.targetLanguage, 'ja');
  assert.equal(saved.subtitleDisplayMode, 'original');
  assert.equal(saved.fontSize, 22);
  assert.equal(state.settings.showTranslatedSubtitle, false);
});

test('partial settings saves preserve custom subtitle position and unrelated values', async () => {
  const { storage } = loadStorage({
    targetLanguage: 'ja',
    subtitlePositionCustom: true,
    subtitlePositionX: 24,
    subtitlePositionY: 76
  });

  const saved = await storage.saveSettings({ subtitleScalePercent: 175 });
  assert.equal(saved.targetLanguage, 'ja');
  assert.equal(saved.subtitlePositionCustom, true);
  assert.equal(saved.subtitlePositionX, 24);
  assert.equal(saved.subtitlePositionY, 76);
  assert.equal(saved.subtitleScalePercent, 175);
});

class MiniTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    return true;
  }
}

class MiniCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

class FakeXMLHttpRequest extends MiniTarget {
  open(method, url) {
    this.opened = { method, url };
  }
}

test('timedtext captured before content startup can be replayed without changing responses', async () => {
  const payload = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'hello world' }] }] });
  const calls = [];
  const window = new MiniTarget();
  window.location = {
    origin: 'https://www.youtube.com',
    href: 'https://www.youtube.com/watch?v=video-1'
  };
  const originalResponse = {
    marker: 'original-response',
    clone() {
      return { text: async () => payload };
    }
  };
  window.fetch = async (...args) => {
    calls.push(args);
    return originalResponse;
  };

  const context = vm.createContext({
    window,
    URL,
    Map,
    Date,
    CustomEvent: MiniCustomEvent,
    XMLHttpRequest: FakeXMLHttpRequest,
    Request: class Request {},
    console
  });
  vm.runInContext(readFileSync(join(root, 'content/inject.js'), 'utf8'), context);

  const received = [];
  window.addEventListener('__yb_timedtext__', event => received.push(event.detail));
  const response = await window.fetch('https://www.youtube.com/api/timedtext?v=video-1&lang=en');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(response, originalResponse);
  assert.equal(calls.length, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].replay, false);

  window.dispatchEvent(new MiniCustomEvent('__yb_timedtext_request__', {
    detail: { videoId: 'video-1' }
  }));
  assert.equal(received.length, 2);
  assert.equal(received[1].replay, true);
  assert.equal(received[1].text, payload);

  const xhr = new FakeXMLHttpRequest();
  xhr.open('GET', 'https://www.youtube.com/api/timedtext?v=video-1&lang=ja');
  xhr.responseText = payload;
  xhr.dispatchEvent(new MiniCustomEvent('load'));
  assert.equal(received.length, 3);
  assert.match(received[2].url, /lang=ja/);

  const before = received.length;
  assert.equal(await window.fetch('https://www.youtube.com/youtubei/v1/player'), originalResponse);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.length, before);
});

test('Shorts replay is scoped to the video that made the request', async () => {
  const payload = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 900, segs: [{ utf8: 'short caption' }] }] });
  const window = new MiniTarget();
  window.location = {
    origin: 'https://www.youtube.com',
    href: 'https://www.youtube.com/shorts/short-one'
  };
  window.fetch = async () => ({ clone: () => ({ text: async () => payload }) });
  const context = vm.createContext({
    window, URL, Map, Date, CustomEvent: MiniCustomEvent,
    XMLHttpRequest: FakeXMLHttpRequest, Request: class Request {}, console
  });
  vm.runInContext(readFileSync(join(root, 'content/inject.js'), 'utf8'), context);

  const received = [];
  window.addEventListener('__yb_timedtext__', event => received.push(event.detail));
  await window.fetch('https://www.youtube.com/api/timedtext?lang=en');
  window.location.href = 'https://www.youtube.com/shorts/short-two';
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(received[0].videoId, 'short-one');
  window.dispatchEvent(new MiniCustomEvent('__yb_timedtext_request__', { detail: { videoId: 'short-two' } }));
  assert.equal(received.length, 1);
  window.dispatchEvent(new MiniCustomEvent('__yb_timedtext_request__', { detail: { videoId: 'short-one' } }));
  assert.equal(received.length, 2);
  assert.equal(received[1].replay, true);
});

test('caption-track status distinguishes YouTube captions from captions embedded in the video', () => {
  const window = new MiniTarget();
  window.location = {
    origin: 'https://www.youtube.com',
    href: 'https://www.youtube.com/watch?v=video-with-tracks'
  };
  window.fetch = async () => ({ clone: () => ({ text: async () => '' }) });
  window.ytInitialPlayerResponse = {
    videoDetails: { videoId: 'video-with-tracks' },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?lang=en' }]
      }
    }
  };

  const context = vm.createContext({
    window, URL, Map, Date, CustomEvent: MiniCustomEvent,
    XMLHttpRequest: FakeXMLHttpRequest, Request: class Request {}, console
  });
  vm.runInContext(readFileSync(join(root, 'content/inject.js'), 'utf8'), context);

  const received = [];
  window.addEventListener('__yb_caption_tracks__', event => received.push(event.detail));
  window.dispatchEvent(new MiniCustomEvent('__yb_caption_tracks_request__', {
    detail: { videoId: 'video-with-tracks' }
  }));
  assert.equal(received[0].videoId, 'video-with-tracks');
  assert.equal(received[0].available, true);

  window.ytInitialPlayerResponse = {
    videoDetails: { videoId: 'video-with-burned-in-captions' }
  };
  window.dispatchEvent(new MiniCustomEvent('__yb_caption_tracks_request__', {
    detail: { videoId: 'video-with-burned-in-captions' }
  }));
  assert.equal(received[1].videoId, 'video-with-burned-in-captions');
  assert.equal(received[1].available, false);
});

test('CC prompt is reserved for videos with a verified YouTube caption track', () => {
  const content = readFileSync(join(root, 'content/content.js'), 'utf8');

  assert.match(content, /runtimeStatus\.captionTracksAvailable === true/);
  assert.match(content, /captionTracksAvailable === true\s*\|\|\s*Boolean\(SubtitleManager\.captions\?\.length\)/);
  assert.doesNotMatch(content, /\['error', 'degraded', 'no-captions'\]\.includes\(runtimeStatus\.state\)/);
});

test('downloaded translation logs preserve optimizer timestamps and model metadata', () => {
  const subtitle = readFileSync(join(root, 'content/subtitle.js'), 'utf8');

  assert.match(subtitle, /Number\(val\.time \?\? val\.timeMs \?\? 0\)/);
  assert.match(subtitle, /Translation: \$\{this\.settings\.targetLanguage\} → \$\{this\.settings\.nativeLanguage\}/);
  assert.match(subtitle, /\$\{provider\} \| \$\{model \|\| 'unknown model'\}/);
});
