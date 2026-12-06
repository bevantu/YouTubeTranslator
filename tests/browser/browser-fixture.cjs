const { resolve, join } = require('node:path');
const { readFileSync } = require('node:fs');
const { chromium } = require('playwright');

const repo = resolve(__dirname, '../..');

async function launchBrowser() {
  return chromium.launch({
    headless: true,
    ...(process.env.BROWSER_EXECUTABLE_PATH
      ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
}

async function settle(page) {
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function createPlayer(browser, settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(`<!DOCTYPE html><html><head></head><body>
    <button id="fullscreen">Fullscreen</button>
    <div id="movie_player"><video></video></div>
    <input id="editable" aria-label="Editable test control">
    </body></html>`);
  await page.addStyleTag({ path: join(repo, 'content/content.css') });
  await page.addStyleTag({ content: `
    body { margin: 0; }
    #movie_player { position: relative; margin: 70px 0 0 120px; width: 1000px; height: 600px; background: #202020; overflow: hidden; }
    #movie_player:fullscreen { width: 100vw; height: 100vh; margin: 0; }
    video { width: 100%; height: 100%; }
    *, *::before, *::after { animation: none !important; transition: none !important; }
  ` });
  await page.evaluate(settings => {
    window.__stored = { ...settings };
    window.__writes = [];
    window.__calls = { play: 0, pause: 0, popup: 0, playerClick: 0 };
    window.__events = [];
    window.__rejectWrite = false;
    const changed = [];
    window.__externalSettings = patch => {
      const oldValue = structuredClone(window.__stored);
      window.__stored = { ...window.__stored, ...patch };
      changed.forEach(fn => fn({ settings: { oldValue, newValue: structuredClone(window.__stored) } }, 'sync'));
    };
    const sync = {
      get(key, callback) { callback({ settings: structuredClone(window.__stored) }); },
      set(value, callback) {
        const oldValue = structuredClone(window.__stored);
        window.__stored = structuredClone(value.settings);
        callback?.();
        changed.forEach(fn => fn({ settings: { oldValue, newValue: value.settings } }, 'sync'));
      }
    };
    window.chrome = {
      runtime: {},
      storage: {
        sync,
        local: { get(key, callback) { callback({ vocabulary: {} }); } },
        onChanged: { addListener(fn) { changed.push(fn); } }
      }
    };
    window.WordPopup = { show() { window.__calls.popup++; }, init() {}, hide() {} };
    const video = document.querySelector('video');
    let paused = true;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.play = () => { paused = false; window.__calls.play++; return Promise.resolve(); };
    video.pause = () => { paused = true; window.__calls.pause++; };
    document.querySelector('#movie_player').addEventListener('click', () => window.__calls.playerClick++);
    const enterFullscreen = () => document.querySelector('#movie_player').requestFullscreen();
    document.querySelector('#fullscreen').onclick = enterFullscreen;
    document.addEventListener('keydown', event => {
      if (event.code === 'KeyF') enterFullscreen().catch(error => { window.__fullscreenError = error.message; });
    });
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragstart', 'click', 'gotpointercapture', 'lostpointercapture']) {
      document.addEventListener(type, event => window.__events.push({
        type, target: event.target.id || event.target.className,
        buttons: event.buttons, x: event.clientX, y: event.clientY,
        pointerId: event.pointerId
      }), true);
    }
  }, settings);
  for (const file of ['lib/languages.js', 'lib/storage.js', 'content/subtitle.js', 'content/subtitleOptimizer.js']) {
    await page.addScriptTag({ path: join(repo, file) });
  }
  await page.evaluate(async () => {
    window.__manager = SubtitleManager;
    window.__storage = StorageHelper;
    const realUpdate = StorageHelper.updateSettings.bind(StorageHelper);
    StorageHelper.updateSettings = async patch => {
      window.__writes.push(structuredClone(patch));
      if (window.__rejectWrite) throw new Error('Fixture storage write failed');
      return realUpdate(patch);
    };
    // Use real geometry, renderer, handlers, observers and StorageHelper.
    // Captions/translation/network are outside this component fixture's scope.
    SubtitleManager.settings = await StorageHelper.getSettings();
    window.__stored = structuredClone(SubtitleManager.settings);
    SubtitleManager.createSubtitleContainer();
    SubtitleManager.installDragHandlers();
    SubtitleManager.observeSubtitleGeometry();
    SubtitleManager.renderSubtitle('Reviewable subtitle', 'Translated subtitle', false);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.settings) {
        SubtitleManager.updateDisplayTransform(StorageHelper.normalizeSettings(changes.settings.newValue));
      }
    });
    window.__geometry = () => {
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
      };
      return {
        player: rect(document.querySelector('#movie_player')),
        container: rect(SubtitleManager.subtitleContainer),
        visual: rect(SubtitleManager.subtitleVisual),
        line: rect(document.querySelector('.yb-subtitle-original')),
        word: rect(document.querySelector('.yb-word')),
        settings: structuredClone(SubtitleManager.settings),
        dragging: SubtitleManager.dragState?.dragging ?? null,
        dragStatePresent: Boolean(SubtitleManager.dragState),
        stored: structuredClone(window.__stored),
        writes: structuredClone(window.__writes),
        calls: structuredClone(window.__calls),
        fullscreen: Boolean(document.fullscreenElement)
      };
    };
  });
  await settle(page);
  return { page, context, errors, close: () => context.close() };
}

async function geometry(page) { return page.evaluate(() => window.__geometry()); }

async function createOptions(browser, settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(readFileSync(join(repo, 'options/options.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, ''));
  await page.addStyleTag({ path: join(repo, 'options/options.css') });
  await page.addStyleTag({ content: '* { animation: none !important; transition: none !important; }' });
  await page.evaluate(settings => {
    window.__stored = { ...settings };
    window.__writes = [];
    window.__holdWrites = false;
    window.__pendingWrites = [];
    const changed = [];
    const notify = oldValue => changed.forEach(fn => fn({
      settings: { oldValue, newValue: structuredClone(window.__stored) }
    }, 'sync'));
    window.__externalSettings = patch => {
      const oldValue = structuredClone(window.__stored);
      window.__stored = { ...window.__stored, ...patch };
      notify(oldValue);
    };
    window.chrome = {
      runtime: {
        sendMessage: async message => {
          if (message.action === 'testConnection') return { success: true, result: 'OK' };
          if (message.action !== 'updateSettings') return { success: true };
          window.__writes.push(structuredClone(message.patch));
          if (window.__holdWrites) await new Promise(resolve => window.__pendingWrites.push(resolve));
          const oldValue = structuredClone(window.__stored);
          window.__stored = { ...window.__stored, ...message.patch };
          notify(oldValue);
          return { success: true, settings: structuredClone(window.__stored) };
        }
      },
      storage: {
        sync: { get(key, callback) { callback({ settings: structuredClone(window.__stored) }); } },
        local: { get(key, callback) { callback({ vocabulary: {} }); } },
        onChanged: { addListener(fn) { changed.push(fn); } }
      }
    };
  }, settings);
  for (const file of ['lib/languages.js', 'lib/storage.js', 'options/options.js']) {
    await page.addScriptTag({ path: join(repo, file) });
  }
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => document.querySelector('#subtitleScaleValue').textContent !== '');
  await settle(page);
  return { page, context, errors, close: () => context.close() };
}

module.exports = { launchBrowser, settle, createPlayer, createOptions, geometry, repo };
