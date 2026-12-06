/**
 * Options Page Script
 */
document.addEventListener('DOMContentLoaded', async () => {
    // Elements
    const els = {
        targetLang: document.getElementById('targetLanguage'),
        nativeLang: document.getElementById('nativeLanguage'),
        profLevel: document.getElementById('proficiencyLevel'),
        useAITranslation: document.getElementById('useAITranslation'),
        apiKey: document.getElementById('apiKey'),
        apiEndpoint: document.getElementById('apiEndpoint'),
        apiModel: document.getElementById('apiModel'),
        localEndpoint: document.getElementById('localEndpoint'),
        localModel: document.getElementById('localModel'),
        fontSize: document.getElementById('fontSize'),
        fontSizeValue: document.getElementById('fontSizeValue'),
        subtitleScale: document.getElementById('subtitleScale'),
        subtitleScaleValue: document.getElementById('subtitleScaleValue'),
        subtitleDragEnabled: document.getElementById('subtitleDragEnabled'),
        resetSubtitlePosition: document.getElementById('resetSubtitlePosition'),
        subtitlePosition: document.getElementById('subtitlePosition'),
        backgroundOpacity: document.getElementById('subtitleBackgroundOpacity'),
        backgroundOpacityValue: document.getElementById('backgroundOpacityValue'),
        preview: document.getElementById('subtitlePreview'),
        knownColor: document.getElementById('knownWordColor'),
        unknownColor: document.getElementById('unknownWordColor'),
        autoTranslate: document.getElementById('autoTranslate'),
        enableLogging: document.getElementById('enableLogging'),
        showPanel: document.getElementById('showPanel'),
        totalWords: document.getElementById('totalWords'),
        learningCount: document.getElementById('learningCount'),
        masteredCount: document.getElementById('masteredCount'),
        testResult: document.getElementById('testResult'),
        saveMessage: document.getElementById('saveMessage')
    };

    // The form owns only these fields. Player coordinates never enter a form save.
    const fieldControls = {
        targetLanguage: [els.targetLang], nativeLanguage: [els.nativeLang],
        proficiencyLevel: [els.profLevel], useAITranslation: [els.useAITranslation],
        aiProvider: [...document.querySelectorAll('input[name="aiProvider"]')],
        apiKey: [els.apiKey], apiEndpoint: [els.apiEndpoint], apiModel: [els.apiModel],
        localEndpoint: [els.localEndpoint], localModel: [els.localModel],
        fontSize: [els.fontSize], subtitleScalePercent: [els.subtitleScale],
        subtitleDragEnabled: [els.subtitleDragEnabled], subtitlePosition: [els.subtitlePosition],
        subtitleBackgroundOpacity: [els.backgroundOpacity],
        knownWordColor: [els.knownColor], unknownWordColor: [els.unknownColor],
        subtitleDisplayMode: [...document.querySelectorAll('input[name="subtitleDisplayMode"]')],
        autoTranslate: [els.autoTranslate], enableLogging: [els.enableLogging], showPanel: [els.showPanel]
    };
    const displayFields = new Set([
        'fontSize', 'subtitleScalePercent', 'subtitleDragEnabled', 'subtitlePosition',
        'subtitleBackgroundOpacity', 'knownWordColor', 'unknownWordColor', 'subtitleDisplayMode'
    ]);
    const dirtyFields = new Map();
    const renderedValues = {};
    let editRevision = 0;
    let storageRevision = 0;
    let formReady = false;
    let settings = StorageHelper.normalizeSettings();
    let saveQueue = Promise.resolve();
    let displaySaveTimer = null;
    let saveMessageTimer = null;
    let previewController = null;

    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'sync' || !changes.settings) return;
        if (formReady) detectFormEdits();
        storageRevision++;
        const previousLanguage = settings.targetLanguage;
        settings = StorageHelper.normalizeSettings(changes.settings.newValue || {});
        populateForm(settings);
        if (previousLanguage !== settings.targetLanguage) {
            loadVocabStats(settings).catch(error => console.warn('[YT Bilingual] Could not refresh vocabulary:', error));
        }
    });

    // A newer storage event wins over a slower initial read.
    const initialRevision = storageRevision;
    const loaded = await StorageHelper.getSettings();
    if (storageRevision === initialRevision) settings = loaded;
    populateForm(settings);
    loadVocabStats(settings).catch(error => console.warn('[YT Bilingual] Could not load vocabulary:', error));

    for (const [field, controls] of Object.entries(fieldControls)) {
        for (const control of controls) {
            if (!control) continue;
            const onEdit = () => {
                markFieldEdited(field);
                refreshFormPresentation();
                if (displayFields.has(field)) scheduleDisplaySave();
            };
            control.addEventListener('input', onEdit);
            control.addEventListener('change', onEdit);
        }
    }

    // Toggle API key visibility
    document.getElementById('toggleApiKey').addEventListener('click', () => {
        els.apiKey.type = els.apiKey.type === 'password' ? 'text' : 'password';
    });

    // Test the current form, then save only the still-current edits that were tested.
    document.getElementById('testConnection').addEventListener('click', async () => {
        const button = document.getElementById('testConnection');
        const testResult = els.testResult;
        const request = captureEdits();
        const testedValues = collectSettings();
        const testSettings = { ...settings, ...testedValues };
        button.disabled = true;
        testResult.style.display = 'block';
        testResult.className = 'test-result';
        testResult.textContent = '⏳ Testing connection...';
        try {
            const response = await chrome.runtime.sendMessage({ action: 'testConnection', settings: testSettings });
            if (response?.success) {
                await saveEdits(request);
                const currentValues = collectSettings();
                const changedDuringTest = Object.keys(testedValues).some(key => currentValues[key] !== testedValues[key]);
                testResult.className = 'test-result success';
                testResult.textContent = changedDuringTest
                    ? '✓ Connection succeeded for the tested values. Newer edits have not been tested.'
                    : `✓ Connection successful and settings saved! Translation: "${response.result}"`;
            } else {
                testResult.className = 'test-result error';
                testResult.textContent = `✗ Connection failed: ${response?.error || 'Unknown error'}`;
            }
        } catch (err) {
            testResult.className = 'test-result error';
            testResult.textContent = `✗ Connection failed: ${err.message}`;
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById('saveSettings').addEventListener('click', async () => {
        clearTimeout(displaySaveTimer);
        try {
            await saveEdits(captureEdits());
            showSaveMessage(dirtyFields.size ? 'Settings saved. Newer edits are still unsaved.' : '✓ Settings saved successfully.');
        } catch (error) {
            // Keep the user's edits available for retry; a failed save is not a reset.
            showSaveMessage(`Could not save settings: ${error.message}`, true);
        }
    });

    els.resetSubtitlePosition.addEventListener('click', async () => {
        try {
            await enqueueSave(async () => {
                const revision = storageRevision;
                const saved = await StorageHelper.updateSettings({ subtitlePositionCustom: false });
                if (storageRevision === revision) settings = saved;
                populateForm(settings);
            });
            previewController?.reset();
            showSaveMessage('Subtitle position reset.', false, 1400);
        } catch (error) {
            showSaveMessage(`Could not reset subtitle position: ${error.message}`, true);
        }
    });

    // Export vocabulary
    document.getElementById('exportVocab').addEventListener('click', async () => {
        const data = await StorageHelper.exportVocabulary();
        const blob = new Blob([data], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `vocabulary_${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
    });

    // Import vocabulary
    document.getElementById('importVocab').addEventListener('click', () => {
        document.getElementById('importFile').click();
    });

    document.getElementById('importFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (event) => {
            const success = await StorageHelper.importVocabulary(event.target.result);
            if (success) {
                await loadVocabStats(settings);
                alert('Vocabulary imported successfully!');
            } else {
                alert('Failed to import vocabulary. Please check the file format.');
            }
        };
        reader.readAsText(file);
    });

    // Clear vocabulary
    document.getElementById('clearVocab').addEventListener('click', async () => {
        if (confirm('Are you sure you want to clear all vocabulary data? This action cannot be undone.')) {
            await new Promise(r => chrome.storage.local.set({ vocabulary: {} }, r));
            await loadVocabStats(settings);
        }
    });

    // Clear translation cache
    document.getElementById('clearCache').addEventListener('click', async () => {
        if (confirm('Clear all cached translations and dictionary lookups?')) {
            try {
                const response = await chrome.runtime.sendMessage({ action: 'clearCache' });
                if (response?.success) {
                    alert(`✓ Cache cleared! Removed ${response.count} cached entries.`);
                }
            } catch (err) {
                alert('Failed to clear cache: ' + err.message);
            }
        }
    });

    /** Apply confirmed values only to controls without newer local edits. */
    function populateForm(s) {
        const assign = (field, control, value, property = 'value') => {
            if (!dirtyFields.has(field) && control) control[property] = value;
        };
        assign('targetLanguage', els.targetLang, s.targetLanguage);
        assign('nativeLanguage', els.nativeLang, s.nativeLanguage);
        assign('proficiencyLevel', els.profLevel, s.proficiencyLevel);
        assign('useAITranslation', els.useAITranslation, s.useAITranslation, 'checked');
        for (const field of ['aiProvider', 'subtitleDisplayMode']) {
            if (!dirtyFields.has(field)) {
                fieldControls[field].forEach(radio => { radio.checked = radio.value === s[field]; });
            }
        }
        assign('apiKey', els.apiKey, s.apiKey);
        assign('apiEndpoint', els.apiEndpoint, s.apiEndpoint);
        assign('apiModel', els.apiModel, s.apiModel);
        assign('localEndpoint', els.localEndpoint, s.localEndpoint);
        assign('localModel', els.localModel, s.localModel);
        assign('fontSize', els.fontSize, s.fontSize);
        assign('subtitleScalePercent', els.subtitleScale, s.subtitleScalePercent);
        assign('subtitleDragEnabled', els.subtitleDragEnabled, s.subtitleDragEnabled, 'checked');
        assign('subtitlePosition', els.subtitlePosition, s.subtitlePosition);
        assign('subtitleBackgroundOpacity', els.backgroundOpacity, Math.round(s.subtitleBackgroundOpacity * 100));
        assign('knownWordColor', els.knownColor, s.knownWordColor);
        assign('unknownWordColor', els.unknownColor, s.unknownWordColor);
        assign('autoTranslate', els.autoTranslate, s.autoTranslate, 'checked');
        assign('enableLogging', els.enableLogging, s.enableLogging, 'checked');
        assign('showPanel', els.showPanel, s.showPanel, 'checked');
        const values = collectSettings();
        for (const field of Object.keys(fieldControls)) {
            if (!dirtyFields.has(field)) renderedValues[field] = values[field];
        }
        formReady = true;
        refreshFormPresentation();
    }

    function refreshFormPresentation() {
        const provider = document.querySelector('input[name="aiProvider"]:checked')?.value || 'local';
        document.getElementById('cloudSettings').style.display =
            provider === 'openai' || provider === 'custom' ? 'block' : 'none';
        document.getElementById('localSettings').style.display = provider === 'local' ? 'block' : 'none';
        els.fontSizeValue.textContent = els.fontSize.value;
        els.subtitleScaleValue.textContent = els.subtitleScale.value;
        els.backgroundOpacityValue.textContent = els.backgroundOpacity.value;
        updatePreview();
    }

    /**
     * Collect settings from form
     */
    function collectSettings() {
        const displayMode = document.querySelector('input[name="subtitleDisplayMode"]:checked')?.value || 'bilingual';
        return {
            targetLanguage: els.targetLang.value,
            nativeLanguage: els.nativeLang.value,
            proficiencyLevel: els.profLevel.value,
            useAITranslation: els.useAITranslation ? els.useAITranslation.checked : true,
            aiProvider: document.querySelector('input[name="aiProvider"]:checked')?.value || 'local',
            apiKey: els.apiKey.value,
            apiEndpoint: els.apiEndpoint.value,
            apiModel: els.apiModel.value,
            localEndpoint: els.localEndpoint.value,
            localModel: els.localModel.value,
            showPanel: els.showPanel.checked,
            subtitleDisplayMode: displayMode,
            fontSize: parseInt(els.fontSize.value),
            subtitleScalePercent: parseInt(els.subtitleScale.value),
            subtitleDragEnabled: els.subtitleDragEnabled.checked,
            subtitlePosition: els.subtitlePosition.value,
            subtitleBackgroundOpacity: parseInt(els.backgroundOpacity.value) / 100,
            knownWordColor: els.knownColor.value,
            unknownWordColor: els.unknownColor.value,
            autoTranslate: els.autoTranslate.checked,
            enableLogging: els.enableLogging.checked,
            showOriginalSubtitle: displayMode !== 'translated',
            showTranslatedSubtitle: displayMode !== 'original'
        };
    }

    function markFieldEdited(field, values = collectSettings()) {
        const previous = dirtyFields.get(field);
        const value = values[field];
        if (previous ? previous.value === value : renderedValues[field] === value) return;
        dirtyFields.set(field, { revision: ++editRevision, value });
    }

    function detectFormEdits() {
        const values = collectSettings();
        Object.keys(fieldControls).forEach(field => markFieldEdited(field, values));
    }

    function captureEdits(allowedFields = null) {
        detectFormEdits();
        return new Map([...dirtyFields].filter(([field]) => !allowedFields || allowedFields.has(field)));
    }

    function enqueueSave(operation) {
        const result = saveQueue.then(operation);
        saveQueue = result.catch(() => undefined);
        return result;
    }

    function saveEdits(request) {
        return enqueueSave(async () => {
            // A queued request must not write values superseded while it waited.
            const patch = {};
            const submitted = new Map();
            for (const [field, edit] of request) {
                if (dirtyFields.get(field)?.revision !== edit.revision) continue;
                patch[field] = edit.value;
                submitted.set(field, edit);
            }
            if (!submitted.size) return;
            if ('subtitleDisplayMode' in patch) {
                patch.showOriginalSubtitle = patch.subtitleDisplayMode !== 'translated';
                patch.showTranslatedSubtitle = patch.subtitleDisplayMode !== 'original';
            }
            const revision = storageRevision;
            const saved = await StorageHelper.updateSettings(patch);
            // A response is a snapshot taken at write time, not necessarily the latest state.
            if (storageRevision === revision) settings = saved;
            const values = collectSettings();
            for (const [field, edit] of submitted) {
                if (dirtyFields.get(field)?.revision === edit.revision && values[field] === edit.value) {
                    dirtyFields.delete(field);
                }
            }
            populateForm(settings);
        });
    }

    function showSaveMessage(message, isError = false, timeout = 3000) {
        clearTimeout(saveMessageTimer);
        els.saveMessage.textContent = message;
        els.saveMessage.classList.toggle('error', isError);
        els.saveMessage.style.display = 'block';
        saveMessageTimer = setTimeout(() => {
            els.saveMessage.style.display = 'none';
            els.saveMessage.classList.remove('error');
        }, timeout);
    }

    function scheduleDisplaySave() {
        clearTimeout(displaySaveTimer);
        displaySaveTimer = setTimeout(async () => {
            try {
                await saveEdits(captureEdits(displayFields));
                showSaveMessage('Display changes applied live.', false, 1400);
            } catch (error) {
                showSaveMessage(`Could not apply display changes: ${error.message}`, true);
            }
        }, 150);
    }

    function initializePreviewDragging() {
        if (!els.preview) return;
        const video = els.preview.querySelector('.preview-video');
        const captions = els.preview.querySelector('.preview-captions');
        if (!video || !captions) return;
        let position = null;
        let drag = null;
        let lastGeometry = '';

        const measure = () => {
            const rect = video.getBoundingClientRect();
            const scale = Number(els.subtitleScale.value) / 100;
            return {
                left: rect.left + video.clientLeft,
                top: rect.top + video.clientTop,
                rangeX: Math.max(0, video.clientWidth - captions.offsetWidth * scale),
                rangeY: Math.max(0, video.clientHeight - captions.offsetHeight * scale)
            };
        };
        const applyPosition = () => {
            const bounds = measure();
            const x = position ? position.x * bounds.rangeX : bounds.rangeX / 2;
            const y = position ? position.y * bounds.rangeY
                : els.preview.dataset.position === 'top' ? Math.min(40, bounds.rangeY)
                    : Math.max(0, bounds.rangeY - 28);
            captions.style.left = `${x}px`;
            captions.style.top = `${y}px`;
        };
        const finish = (cancel = false) => {
            if (!drag) return;
            if (cancel) position = drag.originalPosition;
            drag = null;
            captions.classList.remove('is-dragging');
            captions.classList.toggle('is-positioned', Boolean(position));
            applyPosition();
        };
        const refresh = () => {
            const geometry = [video.clientWidth, video.clientHeight, captions.offsetWidth,
                captions.offsetHeight, els.subtitleScale.value, els.preview.dataset.mode,
                els.preview.dataset.position].join('|');
            // Unrelated storage updates must not interrupt a preview gesture.
            if (drag && (!els.subtitleDragEnabled.checked || geometry !== lastGeometry)) finish(true);
            lastGeometry = geometry;
            if (!drag) applyPosition();
        };
        previewController = {
            refresh,
            reset() {
                finish(true);
                position = null;
                captions.classList.remove('is-positioned');
                applyPosition();
            }
        };

        video.addEventListener('mousedown', event => {
            if (!els.subtitleDragEnabled.checked || event.button !== 0 || !captions.contains(event.target)) return;
            const rect = captions.getBoundingClientRect();
            drag = {
                startX: event.clientX, startY: event.clientY,
                offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top,
                originalPosition: position, dragging: false
            };
            event.preventDefault();
        });
        document.addEventListener('mousemove', event => {
            if (!drag) return;
            if (!els.subtitleDragEnabled.checked || !(event.buttons & 1)) {
                finish(true);
                return;
            }
            if (!drag.dragging && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 5) return;
            drag.dragging = true;
            captions.classList.add('is-dragging');
            captions.classList.add('is-positioned');
            const bounds = measure();
            const x = Math.min(bounds.rangeX, Math.max(0, event.clientX - bounds.left - drag.offsetX));
            const y = Math.min(bounds.rangeY, Math.max(0, event.clientY - bounds.top - drag.offsetY));
            position = {
                x: bounds.rangeX ? x / bounds.rangeX : 0,
                y: bounds.rangeY ? y / bounds.rangeY : 0
            };
            captions.style.left = `${x}px`;
            captions.style.top = `${y}px`;
            event.preventDefault();
        });
        document.addEventListener('mouseup', () => finish());
        window.addEventListener('blur', () => finish(true));
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) finish(true);
        });
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(refresh);
            observer.observe(video);
            observer.observe(captions);
            window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
        }
        refresh();
    }

    function updatePreview() {
        if (!els.preview) return;
        const mode = document.querySelector('input[name="subtitleDisplayMode"]:checked')?.value || 'bilingual';
        els.preview.dataset.mode = mode;
        els.preview.dataset.position = els.subtitlePosition.value;
        els.preview.dataset.dragEnabled = String(els.subtitleDragEnabled.checked);
        els.preview.style.setProperty('--preview-scale', String(Number(els.subtitleScale.value) / 100));
        els.preview.style.setProperty('--preview-font-size', `${els.fontSize.value}px`);
        els.preview.style.setProperty('--preview-bg-opacity', String(parseInt(els.backgroundOpacity.value) / 100));
        els.preview.style.setProperty('--preview-known-color', els.knownColor.value);
        els.preview.style.setProperty('--preview-unknown-color', els.unknownColor.value);
        previewController?.refresh();
    }

    initializePreviewDragging();

    /**
     * Load vocabulary statistics
     */
    async function loadVocabStats(s) {
        const learning = await StorageHelper.getVocabularyByLanguage(s.targetLanguage, 'learning');
        const mastered = await StorageHelper.getVocabularyByLanguage(s.targetLanguage, 'known');
        if (s.targetLanguage !== settings.targetLanguage) return;
        els.learningCount.textContent = learning.length;
        els.masteredCount.textContent = mastered.length;
        els.totalWords.textContent = learning.length + mastered.length;
    }
});
