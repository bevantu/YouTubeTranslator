'use strict';

// Run with npm test. Layout and pointer lifecycle coverage lives in tests/browser/.
// Executes the real service worker, StorageHelper, options event handlers and
// SubtitleManager. The DOM doubles model controls/events, not browser layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const source = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

class EventHub {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }
    removeEventListener(type, listener) {
        this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item !== listener));
    }
    dispatchEvent(event) {
        for (const handler of this.listeners.get(event.type) || []) handler(event);
        return true;
    }
    async emit(type, properties = {}) {
        const event = { type, target: this, preventDefault() {}, stopPropagation() {}, ...properties };
        for (const handler of this.listeners.get(type) || []) await handler(event);
    }
}

class Element extends EventHub {
    constructor() {
        super();
        this.dataset = {};
        this.value = '';
        this.checked = false;
        this.tagName = 'DIV';
        const values = new Map();
        this.style = {
            setProperty(key, value) { values.set(key, value); },
            getPropertyValue(key) { return values.get(key) || ''; },
            removeProperty(key) { values.delete(key); }
        };
        const classes = new Set();
        this.classList = {
            add: value => classes.add(value),
            remove: value => classes.delete(value),
            contains: value => classes.has(value),
            toggle(value, on) { if (on) classes.add(value); else classes.delete(value); }
        };
        this.querySelector = () => null;
        this.querySelectorAll = () => [];
        this.setAttribute = () => {};
    }
}

function makeBackend(initial = {}, { deferChanges = false } = {}) {
    let settings = clone(initial);
    const changeListeners = [];
    const queuedChanges = [];
    let workerMessage;
    const noOpEvent = { addListener() {} };
    const chrome = {
        runtime: {
            lastError: null,
            onInstalled: noOpEvent,
            onMessage: { addListener(fn) { workerMessage = fn; } },
            openOptionsPage() {}
        },
        storage: {
            sync: {
                get(_key, callback) { queueMicrotask(() => callback({ settings: clone(settings) })); },
                set(values, callback = () => {}) {
                    const oldValue = clone(settings);
                    settings = clone(values.settings);
                    const newValue = clone(settings);
                    queueMicrotask(() => {
                        callback();
                        const event = { settings: { oldValue, newValue } };
                        if (deferChanges) queuedChanges.push(event);
                        else for (const fn of changeListeners) fn(event, 'sync');
                    });
                }
            },
            local: {
                get(_key, callback) { queueMicrotask(() => callback({ vocabulary: {} })); },
                set(_value, callback = () => {}) { queueMicrotask(callback); }
            },
            onChanged: { addListener(fn) { changeListeners.push(fn); } }
        },
        action: { setBadgeText() {}, setBadgeBackgroundColor() {} }
    };
    vm.runInNewContext(source('background/background.js'), {
        chrome, console, URL, AbortController, TextEncoder, setTimeout, clearTimeout,
        fetch() { throw new Error('Unexpected network request in settings regression'); }
    });
    const messages = [];
    function makeClient(globals = {}) {
        const clientChrome = {
            storage: chrome.storage,
            runtime: {
                lastError: null,
                onMessage: noOpEvent,
                sendMessage(message) {
                    messages.push(clone(message));
                    return new Promise(resolve => workerMessage(clone(message), { tab: { id: 1 }, frameId: 0 }, resolve));
                }
            }
        };
        const context = vm.createContext({ chrome: clientChrome, console, ...globals });
        vm.runInContext(source('lib/storage.js') + '\nglobalThis.storage = StorageHelper;', context);
        return { context, storage: context.storage, chrome: clientChrome };
    }
    return {
        makeClient, messages, snapshot: () => clone(settings),
        flushNextChange() {
            const event = queuedChanges.shift();
            if (!event) return false;
            for (const fn of changeListeners) fn(event, 'sync');
            return true;
        }
    };
}

function makeContent(backend) {
    const document = new EventHub();
    document.documentElement = new Element();
    document.getElementById = () => null;
    document.querySelector = () => null;
    const window = new EventHub();
    window.location = new URL('https://www.youtube.com/');
    let displayed;
    const client = backend.makeClient({
        document, window, URL,
        HTMLElement: Element,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
        MutationObserver: class { observe() {} disconnect() {} },
        SubtitlePanel: {},
        SubtitleManager: { updateDisplayTransform(settings) { displayed = settings; } },
        setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {}
    });
    vm.runInContext(source('content/content.js'), client.context);
    return {
        ...client,
        displayed: () => displayed,
        pressScale(code = 'ArrowUp', extra = {}) {
            document.dispatchEvent({
                type: 'keydown', code, ctrlKey: true, altKey: true, shiftKey: false, metaKey: false,
                target: new Element(), preventDefault() {}, ...extra
            });
        }
    };
}

async function makeOptions(backend) {
    const ids = new Map();
    for (const match of source('options/options.html').matchAll(/\bid="([^"]+)"/g)) ids.set(match[1], new Element());
    // Preview geometry is tested by the separate browser suite.
    ids.delete('subtitlePreview');
    const radios = new Map([
        ['aiProvider', ['openai', 'custom', 'local']],
        ['subtitleDisplayMode', ['original', 'bilingual', 'translated']]
    ].map(([name, values]) => [name, values.map(value => Object.assign(new Element(), { value }))]));
    const document = new EventHub();
    document.getElementById = id => ids.get(id) || null;
    document.querySelectorAll = selector => {
        const name = /name="([^"]+)"/.exec(selector)?.[1];
        return radios.get(name) || [];
    };
    document.querySelector = selector => {
        const list = document.querySelectorAll(selector);
        const value = /value="([^"]+)"/.exec(selector)?.[1];
        return list.find(el => value === undefined ? el.checked : el.value === value) || null;
    };
    const timers = new Map();
    let sequence = 0;
    const client = backend.makeClient({
        document,
        window: new EventHub(),
        setTimeout(fn, delay) { timers.set(++sequence, { fn, delay }); return sequence; },
        clearTimeout(id) { timers.delete(id); }
    });
    vm.runInContext(source('options/options.js'), client.context);
    await document.emit('DOMContentLoaded');
    return {
        ...client,
        get: id => ids.get(id),
        async flushAutosave() {
            for (const [id, timer] of [...timers]) if (timer.delay === 150) {
                timers.delete(id);
                await timer.fn();
            }
        }
    };
}

test('S01 runtime message path merges concurrent position and display patches', async () => {
    const backend = makeBackend({ targetLanguage: 'ja', fontSize: 18 });
    const a = backend.makeClient();
    const b = backend.makeClient();
    await Promise.all([
        a.storage.updateSettings({ subtitlePositionCustom: true, subtitlePositionX: 24, subtitlePositionY: 76 }),
        b.storage.updateSettings({ subtitleScalePercent: 175 })
    ]);
    assert.deepEqual(backend.snapshot(), {
        targetLanguage: 'ja', fontSize: 18,
        subtitlePositionCustom: true, subtitlePositionX: 24, subtitlePositionY: 76,
        subtitleScalePercent: 175
    });
});

test('S02 options Save preserves a newer position saved by the player', async () => {
    const backend = makeBackend({ subtitleDragEnabled: true });
    const options = await makeOptions(backend);
    await backend.makeClient().storage.updateSettings({
        subtitlePositionCustom: true, subtitlePositionX: 24, subtitlePositionY: 76
    });
    options.get('apiModel').value = 'new-model';
    await options.get('apiModel').emit('input');
    await options.get('saveSettings').emit('click');
    const saved = backend.snapshot();
    assert.equal(saved.apiModel, 'new-model');
    assert.deepEqual(
        [saved.subtitlePositionCustom, saved.subtitlePositionX, saved.subtitlePositionY],
        [true, 24, 76],
        'Saving unrelated options must not overwrite the newer player position with the page-load snapshot'
    );
});

test('S03 an unrelated options display change preserves newer keyboard scale', async () => {
    const backend = makeBackend({ subtitleScalePercent: 100 });
    const options = await makeOptions(backend);
    await backend.makeClient().storage.updateSettings({ subtitleScalePercent: 150 });
    options.get('subtitleBackgroundOpacity').value = '50';
    await options.get('subtitleBackgroundOpacity').emit('input');
    await options.flushAutosave();
    assert.equal(backend.snapshot().subtitleBackgroundOpacity, 0.5);
    assert.equal(backend.snapshot().subtitleScalePercent, 150,
        'Changing opacity must not silently resend the stale scale slider value');
});

test('S04 reset action clears only the custom flag and preserves scale and coordinates', async () => {
    const backend = makeBackend({
        subtitleDragEnabled: true, subtitleScalePercent: 175,
        subtitlePositionCustom: true, subtitlePositionX: 24, subtitlePositionY: 76,
        targetLanguage: 'ja'
    });
    const options = await makeOptions(backend);
    await options.get('resetSubtitlePosition').emit('click');
    const saved = backend.snapshot();
    assert.deepEqual([
        saved.subtitlePositionCustom, saved.subtitleScalePercent, saved.subtitleDragEnabled,
        saved.subtitlePositionX, saved.subtitlePositionY, saved.targetLanguage
    ], [false, 175, true, 24, 76, 'ja']);
});

// Pointerup/cancel settings preservation is exercised with a real DOM in the browser suite.

test('S06 delayed storage echoes do not lose repeated scale increments', async () => {
    const backend = makeBackend({ subtitleScalePercent: 100 }, { deferChanges: true });
    const content = makeContent(backend);
    await content.storage.updateSettings({ subtitleScalePercent: 100 });
    backend.flushNextChange();
    content.pressScale(); // optimistic 110; write/echo is asynchronous
    await new Promise(resolve => setImmediate(resolve));
    content.pressScale(); // optimistic 120 before echo 110 arrives
    await new Promise(resolve => setImmediate(resolve));
    backend.flushNextChange(); // earlier 110 echo arrives after the second key press
    content.pressScale(); // desired 130, but stale currentSettings yields 120
    await new Promise(resolve => setImmediate(resolve));
    while (backend.flushNextChange()) { /* drain ordered storage events */ }
    assert.equal(backend.snapshot().subtitleScalePercent, 130,
        'Three +10 gestures from 100 must persist 130 even with delayed onChanged events');
    assert.equal(content.displayed().subtitleScalePercent, 130);
});

test('S07 shortcut is ignored on input and for unrelated modifiers', async () => {
    const backend = makeBackend({ subtitleScalePercent: 100 }, { deferChanges: true });
    const content = makeContent(backend);
    await content.storage.updateSettings({ subtitleScalePercent: 100 });
    backend.flushNextChange();
    const before = backend.messages.length;
    content.pressScale('ArrowUp', { target: Object.assign(new Element(), { tagName: 'INPUT' }) });
    content.pressScale('ArrowUp', { ctrlKey: false });
    content.pressScale('ArrowDown', { shiftKey: true });
    assert.equal(backend.messages.length, before);
    assert.equal(content.displayed().subtitleScalePercent, 100);
});
