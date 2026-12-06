const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const backgroundSource = fs.readFileSync(path.join(root, 'background/background.js'), 'utf8');
const storageSource = fs.readFileSync(path.join(root, 'lib/storage.js'), 'utf8');

// Execute the real worker/helper while controlling only the Chrome boundary.
// Errors exist only during their callbacks, as chrome.runtime.lastError does.
function createSettingsHost(useRuntime, initial = {}) {
    let settings = structuredClone(initial);
    let writeCount = 0;
    let nextReadFails = false;
    let nextWriteFails = false;
    let onMessage;
    const noEvent = { addListener() {} };
    const runtime = {
        lastError: null,
        onInstalled: noEvent,
        onMessage: { addListener(listener) { onMessage = listener; } }
    };
    const withFailure = (message, callback, value) => {
        runtime.lastError = { message };
        try { callback(value); } finally { runtime.lastError = null; }
    };
    const chrome = {
        runtime,
        storage: {
            sync: {
                get(_key, callback) {
                    queueMicrotask(() => {
                        if (nextReadFails) {
                            nextReadFails = false;
                            withFailure('simulated read failure', callback, {});
                        } else {
                            callback({ settings: structuredClone(settings) });
                        }
                    });
                },
                set(value, callback) {
                    queueMicrotask(() => {
                        if (nextWriteFails) {
                            nextWriteFails = false;
                            withFailure('simulated write failure', callback);
                        } else {
                            settings = structuredClone(value.settings);
                            writeCount++;
                            callback();
                        }
                    });
                }
            },
            local: {},
            onChanged: noEvent
        },
        action: {}
    };
    if (useRuntime) {
        vm.runInNewContext(backgroundSource, {
            chrome, console, URL, AbortController, TextEncoder, setTimeout, clearTimeout,
            fetch() { throw new Error('Scale tests must not make network requests'); }
        });
        runtime.sendMessage = message => new Promise(resolve => {
            onMessage(message, { tab: { id: 1 }, frameId: 0 }, resolve);
        });
    }
    function client() {
        const context = vm.createContext({ chrome, console });
        vm.runInContext(`${storageSource}\nglobalThis.storage = StorageHelper;`, context);
        return context.storage;
    }
    return {
        client,
        send: message => runtime.sendMessage(message),
        snapshot: () => structuredClone(settings),
        writeCount: () => writeCount,
        failRead() { nextReadFails = true; },
        failWrite() { nextWriteFails = true; }
    };
}

for (const useRuntime of [true, false]) {
    const mode = useRuntime ? 'runtime' : 'fallback';

    test(`scale ${mode}: increments and external absolute patches share one ordered queue`, async () => {
        const host = createSettingsHost(useRuntime, {
            subtitleScalePercent: 100,
            subtitlePositionCustom: true,
            subtitlePositionX: 24,
            targetLanguage: 'ja'
        });
        const first = host.client();
        // Different runtime clients still use the same worker queue. Without a
        // worker the helper can only serialize mutations in its own context.
        const second = useRuntime ? host.client() : first;
        await Promise.all([
            first.adjustSubtitleScale(10),
            second.adjustSubtitleScale(10),
            first.adjustSubtitleScale(10)
        ]);
        assert.equal(host.snapshot().subtitleScalePercent, 130);
        await Promise.all([
            second.updateSettings({ subtitleScalePercent: 170 }),
            first.adjustSubtitleScale(10),
            second.adjustSubtitleScale(-10),
            first.adjustSubtitleScale(10)
        ]);
        const saved = host.snapshot();
        assert.equal(saved.subtitleScalePercent, 180);
        assert.equal(saved.subtitlePositionCustom, true);
        assert.equal(saved.subtitlePositionX, 24);
        assert.equal(saved.targetLanguage, 'ja');
    });

    test(`scale ${mode}: bounds skip storage writes and opposite keys still take effect`, async () => {
        const host = createSettingsHost(useRuntime, { subtitleScalePercent: 295 });
        const storage = host.client();
        await storage.adjustSubtitleScale(10);
        assert.equal(host.snapshot().subtitleScalePercent, 300);
        assert.equal(host.writeCount(), 1);
        await storage.adjustSubtitleScale(10);
        assert.equal(host.writeCount(), 1, 'holding increase at the upper bound must not write');
        await storage.adjustSubtitleScale(-10);
        assert.equal(host.snapshot().subtitleScalePercent, 290);
        await storage.updateSettings({ subtitleScalePercent: 6 });
        await storage.adjustSubtitleScale(-10);
        assert.equal(host.snapshot().subtitleScalePercent, 1);
        const writes = host.writeCount();
        await storage.adjustSubtitleScale(-10);
        assert.equal(host.writeCount(), writes, 'holding decrease at the lower bound must not write');
        await storage.adjustSubtitleScale(10);
        assert.equal(host.snapshot().subtitleScalePercent, 11);
        assert.equal(host.writeCount(), writes + 1);
    });

    test(`scale ${mode}: malformed increments cannot change settings`, async () => {
        const host = createSettingsHost(useRuntime, { subtitleScalePercent: 100 });
        const storage = host.client();
        for (const delta of [0, 20, '10', NaN, Infinity, null, undefined]) {
            await assert.rejects(storage.adjustSubtitleScale(delta), /must be \+10 or -10/);
            if (useRuntime) {
                const response = await host.send({ action: 'adjustSubtitleScale', delta });
                assert.equal(response.success, false, 'the worker must validate raw message payloads too');
            }
        }
        assert.equal(host.snapshot().subtitleScalePercent, 100);
        assert.equal(host.writeCount(), 0);
    });

    for (const failure of ['Read', 'Write']) {
        test(`scale ${mode}: ${failure.toLowerCase()} failure leaves confirmed state and does not poison the queue`, async () => {
            const host = createSettingsHost(useRuntime, { subtitleScalePercent: 100 });
            const storage = host.client();
            host[`fail${failure}`]();
            await assert.rejects(storage.adjustSubtitleScale(10), /simulated .* failure/);
            assert.equal(host.snapshot().subtitleScalePercent, 100);
            assert.equal(host.writeCount(), 0);
            await storage.updateSettings({ subtitleScalePercent: 175 });
            await storage.adjustSubtitleScale(10);
            assert.equal(host.snapshot().subtitleScalePercent, 185);
            assert.equal(host.writeCount(), 2);
        });
    }
}
