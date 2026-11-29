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

    // Load settings
    let settings = await StorageHelper.getSettings();
    populateForm(settings);

    // Load vocabulary stats
    await loadVocabStats(settings);

    // Provider radio buttons
    document.querySelectorAll('input[name="aiProvider"]').forEach(radio => {
        radio.addEventListener('change', () => {
            const provider = radio.value;
            document.getElementById('cloudSettings').style.display =
                (provider === 'openai' || provider === 'custom') ? 'block' : 'none';
            document.getElementById('localSettings').style.display =
                provider === 'local' ? 'block' : 'none';
        });
    });

    // Font size slider
    els.fontSize.addEventListener('input', () => {
        els.fontSizeValue.textContent = els.fontSize.value;
        updatePreview();
    });
    els.subtitleScale.addEventListener('input', () => {
        els.subtitleScaleValue.textContent = els.subtitleScale.value;
        updatePreview();
    });
    els.backgroundOpacity.addEventListener('input', () => {
        els.backgroundOpacityValue.textContent = els.backgroundOpacity.value;
        updatePreview();
    });
    [
        els.fontSize, els.subtitleScale, els.subtitleDragEnabled, els.backgroundOpacity, els.subtitlePosition,
        els.knownColor, els.unknownColor,
        ...document.querySelectorAll('input[name="subtitleDisplayMode"]')
    ].forEach(control => {
        control.addEventListener('input', scheduleDisplaySave);
        control.addEventListener('change', scheduleDisplaySave);
    });

    // Toggle API key visibility
    document.getElementById('toggleApiKey').addEventListener('click', () => {
        els.apiKey.type = els.apiKey.type === 'password' ? 'text' : 'password';
    });

    // Test connection — routed via Background Service Worker to avoid mixed-content blocks
    document.getElementById('testConnection').addEventListener('click', async () => {
        const testResult = els.testResult;
        testResult.style.display = 'block';
        testResult.className = 'test-result';
        testResult.textContent = '⏳ Testing connection...';

        const testSettings = collectSettings();
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'testConnection',
                settings: testSettings
            });
            if (response?.success) {
                // A connection test uses the values currently in the form. Persist
                // those exact values on success so the player does not continue
                // using an older provider, key, endpoint, or model configuration.
                settings = await StorageHelper.saveSettings(testSettings);
                testResult.className = 'test-result success';
                testResult.textContent = `✓ Connection successful and settings saved! Translation: "${response.result}"`;
            } else {
                testResult.className = 'test-result error';
                testResult.textContent = `✗ Connection failed: ${response?.error || 'Unknown error'}`;
            }
        } catch (err) {
            testResult.className = 'test-result error';
            testResult.textContent = `✗ Connection failed: ${err.message}`;
        }
    });

    // Save settings
    document.getElementById('saveSettings').addEventListener('click', async () => {
        try {
            settings = await StorageHelper.saveSettings(collectSettings());
            showSaveMessage('? Settings saved successfully.');
        } catch (error) {
            populateForm(settings);
            showSaveMessage(`Could not save settings: ${error.message}`, true);
        }
    });

    // Reset custom subtitle position
    els.resetSubtitlePosition.addEventListener('click', async () => {
        try {
            settings = await StorageHelper.updateSettings({ subtitlePositionCustom: false });
            showSaveMessage('Subtitle position reset.', false, 1400);
        } catch (error) {
            populateForm(settings);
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

    /**
     * Populate form with settings
     */
    function populateForm(s) {
        els.targetLang.value = s.targetLanguage;
        els.nativeLang.value = s.nativeLanguage;
        els.profLevel.value = s.proficiencyLevel;
        if (els.useAITranslation) els.useAITranslation.checked = s.useAITranslation;

        // AI settings
        document.querySelector(`input[name="aiProvider"][value="${s.aiProvider}"]`).checked = true;
        els.apiKey.value = s.apiKey;
        els.apiEndpoint.value = s.apiEndpoint;
        els.apiModel.value = s.apiModel;
        els.localEndpoint.value = s.localEndpoint;
        els.localModel.value = s.localModel;

        // Show correct provider settings
        document.getElementById('cloudSettings').style.display =
            (s.aiProvider === 'openai' || s.aiProvider === 'custom') ? 'block' : 'none';
        document.getElementById('localSettings').style.display =
            s.aiProvider === 'local' ? 'block' : 'none';

        // Display settings
        els.fontSize.value = s.fontSize;
        els.fontSizeValue.textContent = s.fontSize;
        els.subtitleScale.value = s.subtitleScalePercent;
        els.subtitleScaleValue.textContent = s.subtitleScalePercent;
        els.subtitleDragEnabled.checked = s.subtitleDragEnabled;
        els.subtitlePosition.value = s.subtitlePosition;
        els.backgroundOpacity.value = Math.round(s.subtitleBackgroundOpacity * 100);
        els.backgroundOpacityValue.textContent = Math.round(s.subtitleBackgroundOpacity * 100);
        els.knownColor.value = s.knownWordColor;
        els.unknownColor.value = s.unknownWordColor;
        const mode = document.querySelector(`input[name="subtitleDisplayMode"][value="${s.subtitleDisplayMode}"]`);
        if (mode) mode.checked = true;
        els.autoTranslate.checked = s.autoTranslate;
        els.enableLogging.checked = s.enableLogging;
        els.showPanel.checked = s.showPanel;
        updatePreview();
    }

    /**
     * Collect settings from form
     */
    function collectSettings() {
        const displayMode = document.querySelector('input[name="subtitleDisplayMode"]:checked')?.value || 'bilingual';
        return {
            ...settings,
            targetLanguage: els.targetLang.value,
            nativeLanguage: els.nativeLang.value,
            proficiencyLevel: els.profLevel.value,
            useAITranslation: els.useAITranslation ? els.useAITranslation.checked : true,
            aiProvider: document.querySelector('input[name="aiProvider"]:checked').value,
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

    function collectDisplaySettings() {
        const displayMode = document.querySelector('input[name="subtitleDisplayMode"]:checked')?.value || 'bilingual';
        return {
            subtitleDisplayMode: displayMode,
            showOriginalSubtitle: displayMode !== 'translated',
            showTranslatedSubtitle: displayMode !== 'original',
            fontSize: parseInt(els.fontSize.value),
            subtitleScalePercent: parseInt(els.subtitleScale.value),
            subtitleDragEnabled: els.subtitleDragEnabled.checked,
            subtitlePosition: els.subtitlePosition.value,
            subtitleBackgroundOpacity: parseInt(els.backgroundOpacity.value) / 100,
            knownWordColor: els.knownColor.value,
            unknownWordColor: els.unknownColor.value
        };
    }

    let displaySaveTimer = null;
    let saveMessageTimer = null;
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
        updatePreview();
        clearTimeout(displaySaveTimer);
        displaySaveTimer = setTimeout(async () => {
            try {
                settings = await StorageHelper.updateSettings(collectDisplaySettings());
                showSaveMessage('Display changes applied live.', false, 1400);
            } catch (error) {
                populateForm(settings);
                showSaveMessage(`Could not apply display changes: ${error.message}`, true);
            }
        }, 150);
    }

    let previewDrag = null;
    function initializePreviewDragging() {
        if (!els.preview) return;
        const video = els.preview.querySelector('.preview-video');
        const captions = els.preview.querySelector('.preview-captions');
        if (!video || !captions) return;

        video.addEventListener('mousedown', event => {
            if (!els.subtitleDragEnabled.checked || !captions.contains(event.target)) return;

            const videoRect = video.getBoundingClientRect();
            const scale = Number(els.subtitleScale.value) / 100 || 1;
            const width = captions.offsetWidth * scale;
            const height = captions.offsetHeight * scale;
            captions.classList.add('is-positioned');
            captions.style.left = `${Math.max(0, (video.clientWidth - width) / 2)}px`;
            captions.style.top = `${els.preview.dataset.position === 'top' ? 40 : Math.max(0, video.clientHeight - height - 28)}px`;
            captions.style.right = 'auto';
            captions.style.bottom = 'auto';
            const captionRect = captions.getBoundingClientRect();
            previewDrag = {
                offsetX: (event.clientX - captionRect.left) / scale,
                offsetY: (event.clientY - captionRect.top) / scale
            };
            captions.classList.add('is-dragging');
            event.preventDefault();
        });

        document.addEventListener('mousemove', event => {
            if (!previewDrag) return;
            if (!els.subtitleDragEnabled.checked) {
                previewDrag = null;
                captions.classList.remove('is-dragging');
                return;
            }
            const videoRect = video.getBoundingClientRect();
            const scale = Number(els.subtitleScale.value) / 100 || 1;
            const width = captions.offsetWidth;
            const height = captions.offsetHeight;
            const maxLeft = Math.max(0, video.clientWidth / scale - width);
            const maxTop = Math.max(0, video.clientHeight / scale - height);
            const left = Math.min(maxLeft, Math.max(0, (event.clientX - videoRect.left) / scale - previewDrag.offsetX));
            const top = Math.min(maxTop, Math.max(0, (event.clientY - videoRect.top) / scale - previewDrag.offsetY));
            captions.style.left = `${left}px`;
            captions.style.top = `${top}px`;
        });

        document.addEventListener('mouseup', () => {
            if (!previewDrag) return;
            previewDrag = null;
            captions.classList.remove('is-dragging');
        });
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
    }

    initializePreviewDragging();

    /**
     * Load vocabulary statistics
     */
    async function loadVocabStats(s) {
        const learning = await StorageHelper.getVocabularyByLanguage(s.targetLanguage, 'learning');
        const mastered = await StorageHelper.getVocabularyByLanguage(s.targetLanguage, 'known');
        els.learningCount.textContent = learning.length;
        els.masteredCount.textContent = mastered.length;
        els.totalWords.textContent = learning.length + mastered.length;
    }
});
