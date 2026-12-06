/**
 * Subtitle Manager — timedtext-based approach
 *
 * Instead of watching DOM mutations (which causes word-dripping because
 * YouTube reveals auto-generated captions word-by-word via CSS animations),
 * we intercept YouTube's timedtext API response (captured by inject.js in
 * the page context), build a full caption timeline, and show subtitles
 * based on video.currentTime via the timeupdate event.
 *
 * Flow:
 *  inject.js (MAIN world)
 *    ↳ intercepts fetch/XHR for timedtext URL
 *    ↳ fires CustomEvent('__yb_timedtext__') on window
 *  content.js
 *    ↳ listens for __yb_timedtext__ → SubtitleManager.loadTimedText()
 *  SubtitleManager
 *    ↳ parses JSON3 / XML captions into CaptionEntry[]
 *    ↳ hides YouTube's own caption layer
 *    ↳ on video timeupdate → finds current entry → renders bilingual line
 *    ↳ translation request goes to Background SW via TranslatorService
 */
const SubtitleManager = {
    subtitleContainer: null,
    subtitleVisual: null,
    settings: null,
    vocabulary: {},

    /** @type {{ startMs: number, endMs: number, text: string, translation: string|null }[]} */
    captions: [],

    lastRenderedText: '',
    translationAbortKey: 0,
    timeupdateHandler: null,
    contextBuffer: [],   // last 8 translated subtitles for context window
    logBuffer: new Map(), // map of context -> {timeMs, translated}
    translationBlocks: [],
    pendingBlockTranslations: new Map(),
    warmupTimerId: null,
    currentCaptionFingerprint: '',
    currentCaptionMeta: null,
    debugEvents: [],
    preTranslating: false,
    vocabularyUpdateHandler: null,
    resizeObserver: null,
    positionMutationObserver: null,
    dragState: null,
    dragHandlersInstalled: false,
    suppressNextClick: false,
    dragHandlersCleanup: null,
    dragGestureCleanup: null,
    clickSuppressionCleanup: null,
    dragHandlersElement: null,
    observedPlayer: null,
    observedVisual: null,
    insertTimerId: null,
    positionSaveVersion: 0,

    // ── Init ──────────────────────────────────────────────────────────────────

    async init(settings) {
        this.settings = settings;
        this.vocabulary = await StorageHelper.getVocabulary();
        this.createSubtitleContainer();
        this.attachTimeupdateListener();
        this.installDragHandlers();
        this.observeSubtitleGeometry();
        this.updateDisplayTransform(settings);

        if (this.vocabularyUpdateHandler) {
            document.removeEventListener('yb-vocabulary-updated', this.vocabularyUpdateHandler);
        }
        this.vocabularyUpdateHandler = async () => {
            this.vocabulary = await StorageHelper.getVocabulary();
        };
        document.addEventListener('yb-vocabulary-updated', this.vocabularyUpdateHandler);
    },

    // ── Subtitle container ────────────────────────────────────────────────────

    createSubtitleContainer() {
        if (this.insertTimerId) {
            clearInterval(this.insertTimerId);
            this.insertTimerId = null;
        }
        const existing = document.getElementById('yt-bilingual-subtitles');
        this.subtitleContainer = existing || document.createElement('div');
        this.subtitleContainer.id = 'yt-bilingual-subtitles';
        this.subtitleContainer.className = 'yb-subtitle-container';
        this.ensureSubtitleVisual();

        const container = this.subtitleContainer;
        const tryInsert = () => {
            if (this.subtitleContainer !== container) return true;
            const player = document.querySelector('#movie_player');
            if (!player) return false;
            if (container.parentElement !== player) player.appendChild(container);
            this.observeSubtitleGeometry();
            this.updateDisplayTransform();
            return true;
        };
        if (!tryInsert()) {
            this.insertTimerId = setInterval(() => {
                if (!tryInsert()) return;
                clearInterval(this.insertTimerId);
                this.insertTimerId = null;
            }, 300);
        }
    },

    ensureSubtitleVisual() {
        if (!this.subtitleContainer) return null;
        let visual = this.subtitleContainer.querySelector('.yb-subtitle-visual');
        if (!visual) {
            visual = document.createElement('div');
            visual.className = 'yb-subtitle-visual';
            this.subtitleContainer.appendChild(visual);
        }
        if (this.subtitleVisual !== visual) {
            this.subtitleVisual = visual;
            this.observeSubtitleGeometry();
        }
        return visual;
    },

    clearSubtitleVisual() {
        this.cancelDrag();
        if (this.subtitleVisual) this.subtitleVisual.replaceChildren();
    },

    getTravelRange(playerSize, containerSize) {
        return Math.max(0, Number(playerSize) - Number(containerSize));
    },

    positionToPixels(percent, travelRange) {
        const range = Math.max(0, Number(travelRange) || 0);
        const value = Math.min(100, Math.max(0, Number(percent) || 0));
        return range ? Math.round(range * value / 100) : 0;
    },

    pixelsToPosition(offset, travelRange) {
        const range = Math.max(0, Number(travelRange) || 0);
        if (!range) return 0;
        const value = Math.min(range, Math.max(0, Number(offset) || 0));
        return Math.round(value * 100 / range);
    },

    getPlayerGeometry(player) {
        const rect = player.getBoundingClientRect();
        return {
            left: rect.left + (player.clientLeft || 0),
            top: rect.top + (player.clientTop || 0),
            width: player.clientWidth || rect.width,
            height: player.clientHeight || rect.height
        };
    },

    hasPlayerGeometryChanged(state, geometry = this.getPlayerGeometry(state.player)) {
        return ['left', 'top', 'width', 'height'].some(key =>
            Math.abs(geometry[key] - state.playerGeometry[key]) > 0.5);
    },

    updateDisplayTransform(settings = this.settings) {
        this.subtitleContainer = this.subtitleContainer || document.getElementById('yt-bilingual-subtitles');
        if (!settings || !this.subtitleContainer) return;
        this.settings = settings;
        this.installDragHandlers();
        const visual = this.ensureSubtitleVisual();
        const container = this.subtitleContainer;
        const player = container.closest('#movie_player') || document.querySelector('#movie_player');
        const playerGeometry = player ? this.getPlayerGeometry(player) : null;
        const state = this.dragState;
        // Keep drag pixels separate from current settings. A settings change may
        // cancel the gesture, but must never be undone by its eventual pointerup.
        const geometryKeys = ['subtitleScalePercent', 'fontSize', 'subtitlePosition',
            'subtitlePositionCustom', 'subtitlePositionX', 'subtitlePositionY', 'subtitleDisplayMode'];
        if (state && (!settings.subtitleDragEnabled || player !== state.player
            || this.hasPlayerGeometryChanged(state, playerGeometry)
            || geometryKeys.some(key => settings[key] !== state.startSettings[key]))) {
            this.cancelDrag(false);
        }
        const dragging = this.dragState?.dragging;
        container.dataset.position = settings.subtitlePosition;
        container.dataset.positionCustom = String(Boolean(dragging || settings.subtitlePositionCustom));
        container.dataset.dragEnabled = String(Boolean(settings.subtitleDragEnabled));
        container.style.setProperty('--yb-subtitle-scale', String(settings.subtitleScalePercent / 100));
        container.style.setProperty('--yb-default-shift-x', '0px');
        container.style.setProperty('--yb-default-shift-y', '0px');
        if (!playerGeometry) return;

        // Default and custom modes share exactly the same intrinsic text layout.
        // Changing the positioning mode must not change wrapping or the drag range.
        container.style.setProperty('--yb-layout-width', `${Math.max(1, Math.min(1120,
            playerGeometry.width * 0.92, (window.innerWidth || playerGeometry.width) * 0.86))}px`);
        const visualRect = visual.getBoundingClientRect();
        const rangeX = this.getTravelRange(playerGeometry.width, visualRect.width);
        const rangeY = this.getTravelRange(playerGeometry.height, visualRect.height);
        if (dragging) {
            this.dragState.x = Math.min(rangeX, Math.max(0, this.dragState.x));
            this.dragState.y = Math.min(rangeY, Math.max(0, this.dragState.y));
            container.style.setProperty('--yb-position-x', `${this.dragState.x}px`);
            container.style.setProperty('--yb-position-y', `${this.dragState.y}px`);
        } else if (settings.subtitlePositionCustom) {
            container.style.setProperty('--yb-position-x', `${this.positionToPixels(settings.subtitlePositionX, rangeX)}px`);
            container.style.setProperty('--yb-position-y', `${this.positionToPixels(settings.subtitlePositionY, rangeY)}px`);
        } else {
            container.style.removeProperty('--yb-position-x');
            container.style.removeProperty('--yb-position-y');
            const x = visualRect.left - playerGeometry.left;
            const y = visualRect.top - playerGeometry.top;
            container.style.setProperty('--yb-default-shift-x', `${Math.min(rangeX, Math.max(0, x)) - x}px`);
            container.style.setProperty('--yb-default-shift-y', `${Math.min(rangeY, Math.max(0, y)) - y}px`);
        }
    },

    clearClickSuppression() {
        this.clickSuppressionCleanup?.();
        this.clickSuppressionCleanup = null;
        this.suppressNextClick = false;
        this.suppressedPointerId = null;
    },

    suppressDragClick(pointerId, released = false) {
        this.clearClickSuppression();
        this.suppressNextClick = true;
        this.suppressedPointerId = pointerId;
        let timer = null;
        const expire = event => {
            if (event && event.pointerId !== pointerId) return;
            if (timer !== null) clearTimeout(timer);
            // The native click belongs to the same dispatch turn as pointerup.
            timer = setTimeout(() => this.clearClickSuppression(), 0);
        };
        const nextGesture = () => this.clearClickSuppression();
        document.addEventListener('pointerdown', nextGesture, true);
        document.addEventListener('pointerup', expire, true);
        document.addEventListener('pointercancel', expire, true);
        this.clickSuppressionCleanup = () => {
            if (timer !== null) clearTimeout(timer);
            document.removeEventListener('pointerdown', nextGesture, true);
            document.removeEventListener('pointerup', expire, true);
            document.removeEventListener('pointercancel', expire, true);
        };
        if (released) expire();
    },

    cancelDrag(restore = true, released = false) {
        const state = this.dragState;
        if (!state) return;
        this.dragState = null;
        this.dragGestureCleanup?.();
        this.dragGestureCleanup = null;
        this.subtitleContainer?.classList.remove('yb-subtitle-dragging');
        if (this.subtitleContainer?.hasPointerCapture?.(state.pointerId)) {
            this.subtitleContainer.releasePointerCapture(state.pointerId);
        }
        if (state.dragging) this.suppressDragClick(state.pointerId, released);
        if (restore) this.updateDisplayTransform();
    },

    updateDragPosition(event) {
        const state = this.dragState;
        if (!state || !state.dragging) return false;
        const geometry = this.getPlayerGeometry(state.player);
        if (this.hasPlayerGeometryChanged(state, geometry)) {
            this.cancelDrag();
            return false;
        }
        this.subtitleContainer.dataset.positionCustom = 'true';
        const visualRect = this.subtitleVisual.getBoundingClientRect();
        const rangeX = this.getTravelRange(geometry.width, visualRect.width);
        const rangeY = this.getTravelRange(geometry.height, visualRect.height);
        state.x = Math.min(rangeX, Math.max(0, event.clientX - geometry.left - state.grabOffsetX));
        state.y = Math.min(rangeY, Math.max(0, event.clientY - geometry.top - state.grabOffsetY));
        this.subtitleContainer.style.setProperty('--yb-position-x', `${state.x}px`);
        this.subtitleContainer.style.setProperty('--yb-position-y', `${state.y}px`);
        return true;
    },

    finishDrag(event) {
        const state = this.dragState;
        if (!state || event.pointerId !== state.pointerId) return;
        if (!state.dragging) {
            this.cancelDrag(true, true);
            return;
        }
        if (!this.updateDragPosition(event)) return;
        const geometry = this.getPlayerGeometry(state.player);
        const visualRect = this.subtitleVisual.getBoundingClientRect();
        const patch = {
            subtitlePositionX: this.pixelsToPosition(state.x, this.getTravelRange(geometry.width, visualRect.width)),
            subtitlePositionY: this.pixelsToPosition(state.y, this.getTravelRange(geometry.height, visualRect.height)),
            subtitlePositionCustom: true
        };
        const previousPosition = {
            subtitlePositionX: this.settings.subtitlePositionX,
            subtitlePositionY: this.settings.subtitlePositionY,
            subtitlePositionCustom: this.settings.subtitlePositionCustom
        };
        const saveVersion = ++this.positionSaveVersion;
        this.cancelDrag(false, true);
        this.settings = { ...this.settings, ...patch };
        this.updateDisplayTransform();
        StorageHelper.updateSettings(patch).catch(async error => {
            console.warn('[YT Bilingual] Could not save subtitle position:', error);
            if (saveVersion !== this.positionSaveVersion || !this.subtitleContainer) return;
            // Read the last acknowledged position, including another tab's writes.
            // A failed optimistic save must not undo newer gestures or other fields.
            let persisted = previousPosition;
            try { persisted = await StorageHelper.getSettings(); } catch { /* retain the previous position */ }
            const keys = ['subtitlePositionX', 'subtitlePositionY', 'subtitlePositionCustom'];
            if (saveVersion !== this.positionSaveVersion || !this.subtitleContainer
                || keys.some(key => this.settings[key] !== patch[key])) return;
            const position = Object.fromEntries(keys.map(key => [key, persisted[key]]));
            this.settings = { ...this.settings, ...position };
            if (this.dragState) {
                // A subsequent, not-yet-committed gesture still owns its pixels.
                this.dragState.startSettings = { ...this.dragState.startSettings, ...position };
            }
            this.updateDisplayTransform();
        });
    },

    installDragHandlers() {
        const container = this.subtitleContainer;
        if (!container || this.dragHandlersElement === container) return;
        this.cancelDrag(false);
        this.dragHandlersCleanup?.();
        const onClick = event => {
            if (!this.suppressNextClick || (typeof event.pointerId === 'number'
                && event.pointerId !== this.suppressedPointerId)) return;
            event.preventDefault();
            event.stopPropagation();
            this.clearClickSuppression();
        };
        const onPointerDown = event => {
            if (!this.settings?.subtitleDragEnabled || event.button !== 0 || !event.isPrimary || this.dragState) return;
            const player = container.closest('#movie_player');
            if (!player) return;
            this.clearClickSuppression();
            const rect = this.subtitleVisual.getBoundingClientRect();
            const geometry = this.getPlayerGeometry(player);
            this.dragState = {
                pointerId: event.pointerId,
                pointerType: event.pointerType,
                startX: event.clientX,
                startY: event.clientY,
                grabOffsetX: event.clientX - rect.left,
                grabOffsetY: event.clientY - rect.top,
                x: rect.left - geometry.left,
                y: rect.top - geometry.top,
                startSettings: { ...this.settings },
                playerGeometry: geometry,
                dragging: false,
                player
            };
            const onPointerMove = move => {
                const state = this.dragState;
                if (!state || state.pointerId !== move.pointerId) return;
                if (state.pointerType === 'mouse' && (move.buttons & 1) === 0) {
                    this.cancelDrag(true, true);
                    return;
                }
                if (!this.settings?.subtitleDragEnabled) {
                    this.cancelDrag();
                    return;
                }
                const dx = move.clientX - state.startX;
                const dy = move.clientY - state.startY;
                if (!state.dragging && Math.hypot(dx, dy) > 5) {
                    try {
                        container.setPointerCapture(move.pointerId);
                    } catch {
                        this.cancelDrag();
                        return;
                    }
                    state.dragging = true;
                    container.classList.add('yb-subtitle-dragging');
                }
                if (!state.dragging) return;
                move.preventDefault();
                this.updateDragPosition(move);
            };
            const onPointerUp = up => this.finishDrag(up);
            const onPointerCancel = cancel => {
                if (this.dragState?.pointerId === cancel.pointerId) this.cancelDrag(true, true);
            };
            const onLayoutChange = () => this.cancelDrag();
            // Pending clicks are deliberately uncaptured. Global gesture listeners
            // cover the early-exit gap without retargeting a word's native click.
            document.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
            document.addEventListener('pointerup', onPointerUp, true);
            document.addEventListener('pointercancel', onPointerCancel, true);
            document.addEventListener('fullscreenchange', onLayoutChange);
            window.addEventListener('blur', onLayoutChange);
            this.dragGestureCleanup = () => {
                document.removeEventListener('pointermove', onPointerMove, true);
                document.removeEventListener('pointerup', onPointerUp, true);
                document.removeEventListener('pointercancel', onPointerCancel, true);
                document.removeEventListener('fullscreenchange', onLayoutChange);
                window.removeEventListener('blur', onLayoutChange);
            };
        };
        const onLostCapture = event => {
            if (this.dragState?.pointerId === event.pointerId) this.cancelDrag();
        };
        const onViewportResize = () => this.updateDisplayTransform();
        // vh/vw rules can change without resizing a fixed-size player or visual.
        window.addEventListener('resize', onViewportResize);
        document.addEventListener('click', onClick, true);
        container.addEventListener('pointerdown', onPointerDown);
        container.addEventListener('lostpointercapture', onLostCapture);
        this.dragHandlersElement = container;
        this.dragHandlersInstalled = true;
        this.dragHandlersCleanup = () => {
            window.removeEventListener('resize', onViewportResize);
            document.removeEventListener('click', onClick, true);
            container.removeEventListener('pointerdown', onPointerDown);
            container.removeEventListener('lostpointercapture', onLostCapture);
            this.dragHandlersElement = null;
            this.dragHandlersInstalled = false;
        };
    },

    observeSubtitleGeometry() {
        const player = this.subtitleContainer?.closest('#movie_player') || document.querySelector('#movie_player');
        const visual = this.subtitleVisual;
        if (this.observedPlayer === player && this.observedVisual === visual) return;
        this.observedPlayer = player;
        this.observedVisual = visual;
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver?.disconnect();
            this.resizeObserver = new ResizeObserver(() => this.updateDisplayTransform());
            if (player) this.resizeObserver.observe(player);
            if (visual) this.resizeObserver.observe(visual);
        }
        if (typeof MutationObserver !== 'undefined') {
            this.positionMutationObserver?.disconnect();
            this.positionMutationObserver = null;
            if (visual) {
                this.positionMutationObserver = new MutationObserver(() => this.updateDisplayTransform());
                this.positionMutationObserver.observe(visual, { childList: true, subtree: true, characterData: true });
            }
        }
    },

    // ── Timedtext ingestion ───────────────────────────────────────────────────

    /**
     * Called by content.js when inject.js fires the __yb_timedtext__ event.
     * @param {string} rawText  - Raw response body (JSON or XML string)
     * @param {string} url      - Original request URL (used to detect format)
     */
    async loadTimedText(rawText, url) {
        const requestMeta = this.extractTimedTextMeta(url);
        if (this.settings.autoTranslate && this.settings.useAITranslation && requestMeta.tlang) {
            this.logDebug('timedtext-ignore-ai-translated-track', {
                lang: requestMeta.lang,
                tlang: requestMeta.tlang,
                fmt: requestMeta.fmt
            });
            return;
        }

        let isJson3 = (url && url.includes('fmt=json3')) || (rawText.startsWith('{') && rawText.includes('events'));
        if (!isJson3) {
            // Fallback: XML timedtext format
            const entries = this.parseXML(rawText);
            if (entries.length) this._setupCaptions(entries, requestMeta);
            return;
        }

        let json = null;
        try { json = JSON.parse(rawText); } catch { return; }

        let baseJson = json;
        let transJson = null;

        // If AI Translation is disabled, we fetch the native YouTube translation track directly.
        if (this.settings.autoTranslate && !this.settings.useAITranslation && url) {
            try {
                let tlang = this.settings.nativeLanguage;
                if (tlang === 'zh') tlang = 'zh-Hans';

                const parsedUrl = new URL(url.startsWith('/') ? window.location.origin + url : url);
                if (parsedUrl.searchParams.has('tlang')) {
                    // The intercepted one IS the translation. Fetch the original.
                    transJson = json;
                    const origUrl = new URL(parsedUrl);
                    origUrl.searchParams.delete('tlang');
                    const res = await fetch(origUrl.toString());
                    baseJson = await res.json();
                } else {
                    // The intercepted one is the original. Fetch the translation.
                    baseJson = json;
                    const transUrl = new URL(parsedUrl);
                    transUrl.searchParams.set('tlang', tlang);
                    const res = await fetch(transUrl.toString());
                    transJson = await res.json();
                }
            } catch (err) {
                console.warn('[YT Bilingual] Failed to fetch native translation track:', err);
                baseJson = json;
                transJson = null;
            }
        }

        const entries = this.parseJSON3(baseJson, transJson);
        if (entries.length) this._setupCaptions(entries, requestMeta);
    },

    _setupCaptions(entries, requestMeta = null) {
        const fingerprint = this.buildCaptionFingerprint(entries, requestMeta);
        if (fingerprint && fingerprint === this.currentCaptionFingerprint) {
            this.logDebug('caption-setup-skip-duplicate', {
                entries: entries.length,
                lang: requestMeta?.lang || '',
                fmt: requestMeta?.fmt || ''
            });
            return;
        }

        console.log(`[YT Bilingual] Loaded ${entries.length} caption entries`);
        this.logDebug('caption-setup-accepted', {
            entries: entries.length,
            lang: requestMeta?.lang || '',
            fmt: requestMeta?.fmt || '',
            firstStartMs: entries[0]?.startMs ?? null,
            lastStartMs: entries[entries.length - 1]?.startMs ?? null
        });

        // Cancel any previous pre-translation run
        this.preTranslating = false;
        if (this.warmupTimerId) {
            clearTimeout(this.warmupTimerId);
            this.warmupTimerId = null;
        }
        this.captions = entries;
        this.lastRenderedText = '';
        this.translationAbortKey++;
        this.contextBuffer = [];
        this.translationBlocks = this.collectTranslationBlocks(entries);
        this.pendingBlockTranslations.clear();
        this.currentCaptionFingerprint = fingerprint;
        this.currentCaptionMeta = requestMeta;

        // Hide YouTube's own caption layer
        this.hideNativeCaptions(true);

        // Start background AI pre-translation with warmup phase
        if (this.settings.autoTranslate && this.settings.useAITranslation) {
            const runKey = this.translationAbortKey;
            this.warmupTimerId = setTimeout(() => {
                this.warmupTimerId = null;
                this.warmupAndTranslate(runKey);
            }, 500);
        }
    },

    /**
     * Phase 1: Pause video, pre-translate the first WARMUP_COUNT subtitles,
     * show progress overlay, then resume and continue pre-translating the rest.
     * This ensures ALL displayed subtitles are high-quality (TRR).
     */
    async warmupAndTranslate(runKey = this.translationAbortKey) {
        if (runKey !== this.translationAbortKey) return;

        const WARMUP_COUNT = 8;
        const video = document.querySelector('video');
        const wasPlaying = video && !video.paused;
        this.logDebug('warmup-start', {
            runKey,
            captions: this.captions.length,
            blocks: this.translationBlocks.length,
            wasPlaying
        });

        if (video && !video.paused) {
            video.pause();
        }

        this.showWarmupOverlay(0, Math.min(WARMUP_COUNT, this.captions.length));

        this.preTranslating = true;
        const total = Math.min(WARMUP_COUNT, this.captions.length);
        let translated = this.captions
            .slice(0, total)
            .filter(c => c.translation !== null && c.translation !== '__pending__')
            .length;
        const seenBlocks = new Set();

        for (let i = 0; i < total && this.preTranslating; i++) {
            if (runKey !== this.translationAbortKey) {
                this.logDebug('warmup-abort-stale', { runKey, currentRunKey: this.translationAbortKey, index: i });
                return;
            }

            const entry = this.captions[i];
            if (!entry || seenBlocks.has(entry.translateBlockId)) continue;
            seenBlocks.add(entry.translateBlockId);

            if (entry.translation !== null && entry.translation !== '__pending__') {
                continue;
            }

            this.markBlockPending(entry.translateBlockId);

            try {
                await this._translateBlock(entry.translateBlockId);
            } catch (err) {
                console.warn('[YT Bilingual] Warmup translate failed:', err.message);
                this.clearBlockPending(entry.translateBlockId, '');
            }

            translated = this.captions
                .slice(0, total)
                .filter(c => c.translation !== null && c.translation !== '__pending__')
                .length;
            this.showWarmupOverlay(Math.min(translated, total), total);
        }

        if (runKey !== this.translationAbortKey) {
            this.logDebug('warmup-abort-after-loop', { runKey, currentRunKey: this.translationAbortKey });
            return;
        }

        this.hideWarmupOverlay();
        if (wasPlaying && video) {
            video.play();
        }

        console.log(`[YT Bilingual] Warmup complete (${translated}/${total}), resuming playback`);
        this.logDebug('warmup-complete', { runKey, translated, total });
        this.startPreTranslation(total, runKey);
    },

    /**
     * Show a small overlay indicating warmup progress.
     */
    showWarmupOverlay(done, total) {
        let overlay = document.getElementById('yb-warmup-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'yb-warmup-overlay';
            overlay.style.cssText = `
                position: fixed; bottom: 100px; left: 50%; transform: translateX(-50%);
                z-index: 99998; background: rgba(15, 15, 20, 0.95);
                backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
                padding: 12px 24px; border-radius: 12px;
                border: 1px solid rgba(99, 102, 241, 0.3);
                box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(99, 102, 241, 0.1);
                font-family: 'Inter', 'Segoe UI', sans-serif; color: #f0f0f5;
                font-size: 14px; display: flex; align-items: center; gap: 12px;
                animation: yb-fadeIn 0.3s ease;
            `;
            document.body.appendChild(overlay);
        }
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        overlay.innerHTML = `
            <div style="width: 18px; height: 18px; border: 2px solid rgba(255,255,255,0.1);
                border-top-color: #6366f1; border-radius: 50%;
                animation: yb-spin 0.8s linear infinite;"></div>
            <span>Preparing translations... <strong>${done}/${total}</strong></span>
            <div style="width: 80px; height: 4px; background: rgba(255,255,255,0.1); border-radius: 2px; overflow: hidden;">
                <div style="width: ${pct}%; height: 100%; background: linear-gradient(90deg, #6366f1, #818cf8);
                    border-radius: 2px; transition: width 0.3s ease;"></div>
            </div>
        `;
    },

    hideWarmupOverlay() {
        const overlay = document.getElementById('yb-warmup-overlay');
        if (overlay) {
            overlay.style.opacity = '0';
            overlay.style.transition = 'opacity 0.3s ease';
            setTimeout(() => overlay.remove(), 300);
        }
    },

    /**
     * Pre-translate remaining subtitles in the background with CONCURRENCY.
     * Uses 'quality' mode (Translate-Reflect-Refine) since we have time.
     * @param {number} startFrom - Index to start from (after warmup)
     */
    async startPreTranslation(startFrom = 0, runKey = this.translationAbortKey) {
        if (runKey !== this.translationAbortKey) return;
        this.preTranslating = true;
        console.log(`[YT Bilingual] Background pre-translation from index ${startFrom}`);
        this.logDebug('pretranslate-start', { runKey, startFrom });
        const seenBlocks = new Set();

        let i = startFrom;
        while (i < this.captions.length && this.preTranslating) {
            if (runKey !== this.translationAbortKey) {
                this.logDebug('pretranslate-abort-stale', { runKey, currentRunKey: this.translationAbortKey, index: i });
                return;
            }

            const entry = this.captions[i];
            i++;

            if (!entry || seenBlocks.has(entry.translateBlockId)) continue;
            seenBlocks.add(entry.translateBlockId);

            if (entry.translation !== null && entry.translation !== '__pending__') {
                continue;
            }

            this.markBlockPending(entry.translateBlockId);

            try {
                await this._translateBlock(entry.translateBlockId);

                // Re-render current if it was updated
                const current = this.captions.find(c => c.text === this.lastRenderedText && c.translateBlockId === entry.translateBlockId);
                if (current && current.translation && current.translation !== '__pending__') {
                    this.renderSubtitle(current.text, current.translation, false);
                }
            } catch (err) {
                console.warn('[YT Bilingual] Pre-translate failed:', err.message);
                this.clearBlockPending(entry.translateBlockId, '');
            }

            await new Promise(r => setTimeout(r, 10));
        }
        this.preTranslating = false;
        console.log('[YT Bilingual] Pre-translation complete');
        this.logDebug('pretranslate-complete', { runKey });
    },

    /**
     * Parse YouTube JSON3 caption format.
     * Optionally takes the translated Json body and perfectly aligns it.
     */
    parseJSON3(json, transJson = null) {
        // Map translations by startMs
        const transMap = new Map();
        if (transJson && transJson.events) {
            for (const ev of transJson.events) {
                if (ev.tStartMs != null && ev.segs) {
                    const text = ev.segs.map(s => (s.utf8 || '').replace(/\n/g, ' ')).join('').trim();
                    transMap.set(ev.tStartMs, text);
                }
            }
        }

        // Step 1: collect events with exact YouTube timestamps
        const raw = [];
        for (const ev of json.events) {
            if (!ev.segs || !ev.dDurationMs) continue;
            const text = ev.segs
                .map(s => (s.utf8 || '').replace(/\n/g, ' '))
                .join('').trim();
            if (!text) continue;
            raw.push({
                startMs: ev.tStartMs,
                endMs: ev.tStartMs + ev.dDurationMs,
                text,
                translation: transMap.get(ev.tStartMs) || null,
                translateContext: '',
                translateBlockId: '',
                translateBlockIndex: -1
            });
        }
        if (!raw.length) return [];
        raw.sort((a, b) => a.startMs - b.startMs);

        // Step 2: dedup by startMs
        const byStart = new Map();
        for (const e of raw) {
            const ex = byStart.get(e.startMs);
            if (!ex || e.text.length > ex.text.length) byStart.set(e.startMs, e);
        }
        const events = Array.from(byStart.values()).sort((a, b) => a.startMs - b.startMs);

        // Step 3: Strict overlap truncation
        for (let i = 0; i < events.length - 1; i++) {
            if (events[i].endMs > events[i + 1].startMs) {
                events[i].endMs = events[i + 1].startMs;
            }
        }

        // Step 4: Deduplicate rolling window — extract new words and translations
        const atoms = [];
        let prevFullText = '';
        let prevTransText = '';
        for (const ev of events) {
            const evWords = ev.text.split(/\s+/).filter(Boolean);
            const prevWords = prevFullText.split(/\s+/).filter(Boolean);

            let overlapLen = 0;
            for (let len = Math.min(prevWords.length, evWords.length); len > 0; len--) {
                if (prevWords.slice(-len).join(' ').toLowerCase() === evWords.slice(0, len).join(' ').toLowerCase()) {
                    overlapLen = len;
                    break;
                }
            }

            const newWords = overlapLen > 0 ? evWords.slice(overlapLen) : evWords;

            // Trans deduplication (string overlap works better for CJK without spaces)
            let evTrans = ev.translation || '';
            let newTrans = evTrans;
            if (newTrans && prevTransText && newTrans.startsWith(prevTransText)) {
                newTrans = newTrans.slice(prevTransText.length).trim();
            } else if (newTrans) {
                let maxOver = Math.min(prevTransText.length, newTrans.length);
                let over = 0;
                for (let j = maxOver; j > 0; j--) {
                    if (prevTransText.endsWith(newTrans.slice(0, j))) {
                        over = j;
                        break;
                    }
                }
                if (over > 0) newTrans = newTrans.slice(over).trim();
            }

            if (newWords.length > 0) {
                atoms.push({
                    startMs: ev.startMs,
                    endMs: ev.endMs,
                    newText: newWords.join(' '),
                    newTrans: newTrans
                });
            }
            prevFullText = ev.text;
            if (evTrans) prevTransText = evTrans;
        }

        // Step 5: Merge atoms into display segments.
        // Prefer complete semantic chunks over short fragments like
        // "They" / "and absolutely" that force the translator to look ahead.
        const MIN_SEGMENT_CHARS = 35;
        const TARGET_SEGMENT_CHARS = 72;
        const SOFT_MAX_SEGMENT_CHARS = 110;
        const HARD_MAX_SEGMENT_CHARS = 150;
        const merged = [];
        let segText = '';
        let segTrans = '';
        let segStart = 0;
        let segEnd = 0;

        for (let i = 0; i < atoms.length; i++) {
            const atom = atoms[i];
            const gap = segText ? (atom.startMs - segEnd) : 0;

            if (segText && gap > 600) {
                merged.push({
                    startMs: segStart,
                    endMs: segEnd,
                    text: segText.trim(),
                    translation: segTrans.trim() || null,
                    displayBreakReason: 'gap',
                    translateContext: '',
                    translateBlockId: '',
                    translateBlockIndex: -1
                });
                segText = '';
                segTrans = '';
            }

            if (!segText) {
                segStart = atom.startMs;
                segText = atom.newText;
                segTrans = atom.newTrans;
            } else {
                segText += ' ' + atom.newText;
                segTrans += (segTrans && atom.newTrans ? ' ' : '') + atom.newTrans;
            }
            segEnd = atom.endMs;

            const trimmed = segText.trim();
            const nextAtom = atoms[i + 1] || null;
            const nextStartsContinuation = nextAtom ? this.startsWithContinuationWord(nextAtom.newText) : false;
            const safeSentenceBoundary = this.endsWithSentenceBoundary(trimmed);
            const safeSoftBoundary = this.canBreakDisplaySegment(trimmed) && !nextStartsContinuation;
            const hitSoftTarget = trimmed.length >= TARGET_SEGMENT_CHARS;
            const hitSoftMax = trimmed.length >= SOFT_MAX_SEGMENT_CHARS;
            const hitHardMax = trimmed.length >= HARD_MAX_SEGMENT_CHARS;

            if (safeSentenceBoundary && trimmed.length >= MIN_SEGMENT_CHARS) {
                merged.push({
                    startMs: segStart,
                    endMs: segEnd,
                    text: trimmed,
                    translation: segTrans.trim() || null,
                    displayBreakReason: 'sentence',
                    translateContext: '',
                    translateBlockId: '',
                    translateBlockIndex: -1
                });
                segText = '';
                segTrans = '';
                continue;
            }

            if (hitSoftMax && safeSoftBoundary) {
                merged.push({
                    startMs: segStart,
                    endMs: segEnd,
                    text: trimmed,
                    translation: segTrans.trim() || null,
                    displayBreakReason: 'soft',
                    translateContext: '',
                    translateBlockId: '',
                    translateBlockIndex: -1
                });
                segText = '';
                segTrans = '';
                continue;
            }

            if (hitSoftTarget && nextAtom && (atom.endMs < nextAtom.startMs) && safeSoftBoundary) {
                merged.push({
                    startMs: segStart,
                    endMs: segEnd,
                    text: trimmed,
                    translation: segTrans.trim() || null,
                    displayBreakReason: 'soft-gap',
                    translateContext: '',
                    translateBlockId: '',
                    translateBlockIndex: -1
                });
                segText = '';
                segTrans = '';
                continue;
            }

            if (hitHardMax) {
                merged.push({
                    startMs: segStart,
                    endMs: segEnd,
                    text: trimmed,
                    translation: segTrans.trim() || null,
                    displayBreakReason: 'hard-limit',
                    translateContext: '',
                    translateBlockId: '',
                    translateBlockIndex: -1
                });
                segText = '';
                segTrans = '';
            }
        }
        if (segText.trim()) {
            merged.push({
                startMs: segStart,
                endMs: segEnd,
                text: segText.trim(),
                translation: segTrans.trim() || null,
                displayBreakReason: 'tail',
                translateContext: '',
                translateBlockId: '',
                translateBlockIndex: -1
            });
        }

        // Step 6: Fix endMs so consecutive segments don't leave gaps
        for (let i = 0; i < merged.length - 1; i++) {
            if (merged[i].endMs < merged[i + 1].startMs) {
                // Extend to cover the gap (the segment should stay on screen until the next one)
                merged[i].endMs = merged[i + 1].startMs;
            }
        }

        // Step 7: Group merged segments into context blocks for translation.
        // We group consecutive segments and build the full sentence context
        // to send to the LLM for better translation quality.
        const SOFT_MAX_BLOCK_CHARS = 260;
        const HARD_MAX_BLOCK_CHARS = 360;
        const SOFT_MAX_BLOCK_SEGMENTS = 3;
        const HARD_MAX_BLOCK_SEGMENTS = 4;
        let currentBlock = [];
        const blocks = [];

        for (let i = 0; i < merged.length; i++) {
            const curr = merged[i];
            let newBlock = false;

            if (currentBlock.length > 0) {
                const prev = currentBlock[currentBlock.length - 1];
                const gap = curr.startMs - prev.endMs;
                const prevText = prev.text.trim();
                const endedSentence = this.endsWithSentenceBoundary(prevText);
                const forcedDisplayContinuation = prev.displayBreakReason === 'hard-limit' && !endedSentence;
                const nextStartsContinuation = this.startsWithContinuationWord(curr.text);
                const requiresLocalJoin = forcedDisplayContinuation || nextStartsContinuation;

                // Start new block on gap or sentence boundary
                if (gap > 600 || endedSentence) {
                    newBlock = true;
                }
                const blockText = currentBlock.map(s => s.text).join(' ') + ' ' + curr.text;
                if (
                    (blockText.length > SOFT_MAX_BLOCK_CHARS || currentBlock.length >= SOFT_MAX_BLOCK_SEGMENTS)
                    && !requiresLocalJoin
                ) {
                    newBlock = true;
                }

                // Absolute cap: even for continuation chains, do not let a block
                // grow too large or the local model starts drifting across lines.
                if (blockText.length > HARD_MAX_BLOCK_CHARS || currentBlock.length >= HARD_MAX_BLOCK_SEGMENTS) {
                    newBlock = true;
                }
            }

            if (newBlock) {
                blocks.push(currentBlock);
                currentBlock = [];
            }
            currentBlock.push(curr);
        }
        if (currentBlock.length > 0) blocks.push(currentBlock);

        // Assign translateContext for each block
        for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
            const block = blocks[blockIndex];
            const blockText = block.map(s => s.text).join(' ');
            const blockId = `block_${blockIndex}_${block[0].startMs}_${block[block.length - 1].endMs}`;
            this.logDebug('translation-block-grouped', {
                blockId,
                blockIndex,
                segmentCount: block.length,
                breakReasons: block.map(seg => seg.displayBreakReason || '')
            });
            for (const seg of block) {
                seg.translateContext = blockText;
                seg.translateBlockId = blockId;
                seg.translateBlockIndex = blockIndex;
            }
        }

        console.log(`[YT Bilingual] merged: ${events.length} raw events → ${merged.length} display segments in ${blocks.length} context blocks.`);
        return merged;
    },


    /** Parse legacy XML timedtext format */
    parseXML(xml) {
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(xml, 'text/xml');
            const sentences = Array.from(doc.querySelectorAll('text')).map((el, index) => {
                const start = parseFloat(el.getAttribute('start') || '0') * 1000;
                const dur = parseFloat(el.getAttribute('dur') || '2') * 1000;
                const text = el.textContent.trim();
                return {
                    startMs: start,
                    endMs: start + dur,
                    text: text,
                    translation: null,
                    translateContext: text,
                    translateBlockId: `xml_${index}_${Math.round(start)}_${Math.round(start + dur)}`,
                    translateBlockIndex: index
                };
            }).filter(e => e.text);

            // Fix Overlaps: Strict truncation preventing current subtitle from bleeding into next
            for (let s = 0; s < sentences.length - 1; s++) {
                if (sentences[s].endMs > sentences[s + 1].startMs) {
                    sentences[s].endMs = sentences[s + 1].startMs;
                }
            }
            return sentences;
        } catch {
            return [];
        }
    },

    // ── Time Tracking (60fps synced) ──────────────────────────────────────────

    attachTimeupdateListener() {
        const attach = () => {
            const video = document.querySelector('video');
            if (!video) { setTimeout(attach, 500); return; }

            // Clean up any existing loop
            if (this.rafId) {
                cancelAnimationFrame(this.rafId);
            }

            // High-fidelity tracking via requestAnimationFrame (~16ms precision)
            // Much better than 'timeupdate' event which only fires every ~250ms
            const loop = () => {
                if (!this.subtitleContainer) return; // Stop if destroyed
                this.onTimeUpdate(video.currentTime);
                this.rafId = requestAnimationFrame(loop);
            };
            this.rafId = requestAnimationFrame(loop);
        };
        attach();
    },

    onTimeUpdate(currentTimeSec) {
        if (!this.captions.length) return;

        const ms = currentTimeSec * 1000;
        // Find the caption whose window contains current time
        const entry = this.captions.find(c => ms >= c.startMs && ms < c.endMs);

        if (!entry) {
            // Between captions — clear display
            if (this.lastRenderedText !== '') {
                this.lastRenderedText = '';
                this.clearSubtitleVisual();
            }
            return;
        }

        if (entry.text === this.lastRenderedText) return; // already showing this
        this.lastRenderedText = entry.text;

        // Determine loading state
        const needsTranslation = this.settings.autoTranslate && this.settings.useAITranslation && entry.translation === null;
        // Show immediately with full original text
        this.renderSubtitle(entry.text, entry.translation, needsTranslation);

        // Request translation only once per entry.
        // Use '__pending__' sentinel to prevent duplicate in-flight requests.
        if (needsTranslation) {
            this.markBlockPending(entry.translateBlockId);

            this._translateBlock(entry.translateBlockId).then(() => {
                // Re-render current segment with its translation
                const current = this.captions.find(c => c.text === this.lastRenderedText && c.translateBlockId === entry.translateBlockId);
                if (current && current.translation && current.translation !== '__pending__') {
                    this.renderSubtitle(current.text, current.translation, false);
                }
            }).catch(err => {
                console.error('[YT Bilingual] Translation error:', err);
                this.clearBlockPending(entry.translateBlockId, '');
            });
        }
    },

    // ── Render ────────────────────────────────────────────────────────────────

    renderSubtitle(original, translation, loading) {
        if (!this.subtitleContainer) return;
        const settings = this.settings;
        const container = this.subtitleContainer;
        const visual = this.ensureSubtitleVisual();
        visual.innerHTML = '';
        container.onclick = (e) => {
            if (e.target.classList.contains('yb-word')) return;
            const v = document.querySelector('video');
            if (v) v.paused ? v.play() : v.pause();
        };

        // Original line with word highlighting
        if (settings.showOriginalSubtitle) {
            const line = document.createElement('div');
            line.className = 'yb-subtitle-line yb-subtitle-original';
            line.style.fontSize = `${settings.fontSize}px`;

            const tokens = tokenizeText(original, settings.targetLanguage);
            tokens.forEach((token, idx) => {
                // Determine if this token is punctuation (not a word)
                const isPunctuation = !isWord(token);

                // Add space BEFORE this token if:
                // 1. Not the first token
                // 2. Not a CJK language (CJK doesn't use spaces)
                // 3. Current token is NOT punctuation (punctuation attaches to previous word)
                if (idx > 0 && !['zh', 'ja', 'ko'].includes(settings.targetLanguage) && !isPunctuation) {
                    line.appendChild(document.createTextNode(' '));
                }

                if (!isPunctuation) {
                    const span = document.createElement('span');
                    span.className = 'yb-word';
                    span.textContent = token;

                    const lToken = token.toLowerCase();
                    const key = `${settings.targetLanguage}:${lToken}`;
                    const entry = this.vocabulary[key];

                    let isKnown = false;
                    let isLearning = false;

                    if (entry) {
                        isKnown = entry.status === 'known';
                        isLearning = entry.status === 'learning';
                    } else if (settings.targetLanguage === 'en' && settings.proficiencyLevel && settings.proficiencyLevel !== 'none' && window.WordLevels) {
                        // Strip leading/trailing non-alpha chars (e.g. >>It → it)
                        let checkToken = lToken.replace(/^[^a-z]+|[^a-z]+$/g, '');

                        // Extract stem from contraction:
                        //   doesn't → does (strip n't), it's → it (strip 's), i'm → i
                        let stemForLookup = checkToken;
                        if (stemForLookup.endsWith("n't")) {
                            stemForLookup = stemForLookup.slice(0, -3);
                            const negMap = {
                                doesn: 'does', isn: 'is', aren: 'are', wasn: 'was',
                                weren: 'were', haven: 'have', hasn: 'has', hadn: 'had',
                                won: 'will', can: 'can', couldn: 'could', shouldn: 'should',
                                wouldn: 'would', didn: 'did', don: 'do'
                            };
                            stemForLookup = negMap[stemForLookup] || stemForLookup;
                        } else {
                            for (const suf of ["'ve", "'re", "'ll", "'m", "'d", "'s"]) {
                                if (stemForLookup.endsWith(suf)) {
                                    stemForLookup = stemForLookup.slice(0, -suf.length);
                                    break;
                                }
                            }
                        }

                        const ALWAYS_KNOWN = new Set([
                            "i", "a", "an", "the", "to", "and", "of", "in", "is", "it",
                            "you", "that", "he", "she", "we", "they", "me", "him", "her",
                            "us", "them", "my", "your", "his", "our", "their", "its",
                            "be", "do", "go", "on", "at", "by", "as", "up", "or", "if",
                            "no", "so", "was", "are", "has", "had", "not", "but", "for",
                            "can", "did", "got", "get", "let", "say", "see", "use",
                            "does", "have", "from", "this", "with", "will", "been", "were"
                        ]);

                        if (!stemForLookup || stemForLookup.length === 1 || checkToken.length === 1 || ALWAYS_KNOWN.has(stemForLookup) || ALWAYS_KNOWN.has(checkToken)) {
                            isKnown = true;
                        } else {
                            const lvl = settings.proficiencyLevel;
                            const WL = window.WordLevels;

                            const inPrimary = WL.primary.includes(stemForLookup) || WL.primary.includes(checkToken);
                            const inMiddle = inPrimary || WL.middle.includes(stemForLookup) || WL.middle.includes(checkToken);
                            const inHigh = inMiddle || WL.high.includes(stemForLookup) || WL.high.includes(checkToken);
                            const inCet4 = inHigh || WL.cet4.includes(stemForLookup) || WL.cet4.includes(checkToken);
                            const inCet6 = inCet4 || WL.cet6.includes(stemForLookup) || WL.cet6.includes(checkToken);

                            if (lvl === 'primary' && inPrimary) isKnown = true;
                            else if (lvl === 'middle' && inMiddle) isKnown = true;
                            else if (lvl === 'high' && inHigh) isKnown = true;
                            else if (lvl === 'cet4' && inCet4) isKnown = true;
                            else if (lvl === 'cet6' && inCet6) isKnown = true;
                        }
                    }

                    if (isKnown) {
                        span.classList.add('yb-word-known');
                    } else if (isLearning) {
                        span.classList.add('yb-word-learning');
                    } else {
                        span.classList.add('yb-word-unknown');
                    }

                    span.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const v = document.querySelector('video');
                        if (v && !v.paused) v.pause();
                        WordPopup.show(span, token, original,
                            settings.targetLanguage, settings.nativeLanguage, settings);
                    });

                    line.appendChild(span);
                } else {
                    // Punctuation: no space before, just append the text
                    line.appendChild(document.createTextNode(token));
                }
            });

            visual.appendChild(line);
        }

        // Translation line
        if (settings.showTranslatedSubtitle) {
            const tLine = document.createElement('div');
            tLine.className = 'yb-subtitle-line yb-subtitle-translation';
            tLine.style.fontSize = `${Math.max(12, settings.fontSize - 2)}px`;

            if (loading || translation === '__pending__') {
                tLine.innerHTML = '<span class="yb-translating">⋯</span>';
            } else if (translation) {
                tLine.textContent = translation;
            }
            // Always append (even empty, to hold layout space)
            visual.appendChild(tLine);
        }
        this.updateDisplayTransform(settings);
    },

    // ── Helpers ───────────────────────────────────────────────────────────────

    hideNativeCaptions(hide) {
        const cw = document.querySelector('.ytp-caption-window-container');
        if (cw) {
            cw.style.opacity = hide ? '0' : '';
            cw.style.pointerEvents = hide ? 'none' : '';
        }
    },

    async updateSettings(newSettings) {
        // Apply before the asynchronous vocabulary read so an older request cannot
        // overwrite settings that arrived while it was waiting.
        this.updateDisplayTransform(newSettings);
        this.vocabulary = await StorageHelper.getVocabulary();
    },

    destroy() {
        this.positionSaveVersion++;
        this.cancelDrag(false);
        this.clearClickSuppression();
        this.dragHandlersCleanup?.();
        this.dragHandlersCleanup = null;
        if (this.insertTimerId) {
            clearInterval(this.insertTimerId);
            this.insertTimerId = null;
        }
        this.observedPlayer = null;
        this.observedVisual = null;
        this.preTranslating = false; // cancel any ongoing pre-translation loop
        if (this.vocabularyUpdateHandler) {
            document.removeEventListener('yb-vocabulary-updated', this.vocabularyUpdateHandler);
            this.vocabularyUpdateHandler = null;
        }
        if (this.warmupTimerId) {
            clearTimeout(this.warmupTimerId);
            this.warmupTimerId = null;
        }
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        if (this.positionMutationObserver) {
            this.positionMutationObserver.disconnect();
            this.positionMutationObserver = null;
        }
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
        this.dragState = null;
        this.dragHandlersInstalled = false;
        this.suppressNextClick = false;
        if (this.subtitleContainer) this.subtitleContainer.remove();
        this.subtitleContainer = null;
        this.subtitleVisual = null;
        this.captions = [];
        this.lastRenderedText = '';
        this.contextBuffer = [];
        this.translationBlocks = [];
        this.pendingBlockTranslations.clear();
        this.currentCaptionFingerprint = '';
        this.currentCaptionMeta = null;
        this.debugEvents = [];
        this.logBuffer.clear();
        this.hideNativeCaptions(false);
    },

    extractTimedTextMeta(url) {
        if (!url) return { url: '', lang: '', tlang: '', kind: '', name: '', vssId: '', fmt: '' };

        try {
            const parsed = new URL(url.startsWith('/') ? window.location.origin + url : url);
            return {
                url: parsed.toString(),
                lang: parsed.searchParams.get('lang') || '',
                tlang: parsed.searchParams.get('tlang') || '',
                kind: parsed.searchParams.get('kind') || '',
                name: parsed.searchParams.get('name') || '',
                vssId: parsed.searchParams.get('vssid') || '',
                fmt: parsed.searchParams.get('fmt') || ''
            };
        } catch {
            return { url, lang: '', tlang: '', kind: '', name: '', vssId: '', fmt: '' };
        }
    },

    buildCaptionFingerprint(entries, requestMeta = null) {
        if (!entries || !entries.length) return '';

        const first = entries[0];
        const last = entries[entries.length - 1];
        return [
            requestMeta?.lang || '',
            requestMeta?.tlang || '',
            requestMeta?.kind || '',
            requestMeta?.vssId || '',
            entries.length,
            first.startMs,
            first.text,
            last.startMs,
            last.text
        ].join('|');
    },

    logDebug(event, details = {}) {
        if (!this.settings?.enableLogging) return;

        const ENABLED_EVENTS = new Set([
            'timedtext-ignore-ai-translated-track',
            'caption-setup-skip-duplicate',
            'caption-setup-accepted',
            'warmup-start',
            'warmup-abort-stale',
            'warmup-abort-after-loop',
            'warmup-complete',
            'pretranslate-start',
            'pretranslate-abort-stale',
            'pretranslate-complete',
            'translation-block-grouped',
            'block-translate-start',
            'block-translate-finish'
        ]);

        if (!ENABLED_EVENTS.has(event)) return;

        const stamp = new Date().toISOString();
        const safeDetails = JSON.stringify(details, (_, value) => {
            if (typeof value === 'string' && value.length > 220) {
                return `${value.slice(0, 220)}...`;
            }
            return value;
        });
        this.debugEvents.push(`${stamp} ${event} ${safeDetails}`);
        if (this.debugEvents.length > 400) {
            this.debugEvents.shift();
        }
    },

    endsWithSentenceBoundary(text) {
        const trimmed = (text || '').trim();
        return /[.!?。！？]$/.test(trimmed) && !/\b(Mr|Mrs|Ms|Dr|Vs)\.$/i.test(trimmed);
    },

    endsWithWeakBoundary(text) {
        const trimmed = (text || '').trim();
        return /[,;:，；：]$/.test(trimmed);
    },

    endsWithContinuationWord(text) {
        const trimmed = (text || '').trim();
        if (!trimmed) return false;

        const match = trimmed.match(/([A-Za-z']+)\W*$/);
        const lastWord = (match?.[1] || '').toLowerCase();
        if (!lastWord) return false;

        const CONTINUATION_WORDS = new Set([
            'a', 'an', 'the', 'and', 'or', 'but', 'so', 'because', 'if', 'then', 'than',
            'to', 'of', 'for', 'with', 'at', 'by', 'from', 'in', 'on', 'into', 'onto',
            'about', 'as', 'like', 'through', 'over', 'under', 'between', 'without',
            'within', 'up', 'down', 'off', 'out', 'around', 'that', 'which', 'who',
            'whom', 'whose', 'when', 'where', 'while', 'they', 'we', 'you', 'he', 'she',
            'it', 'i', 'this', 'these', 'those', 'my', 'your', 'his', 'her', 'our',
            'their', 'its', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do',
            'does', 'did', 'have', 'has', 'had', 'will', 'would', 'can', 'could',
            'should', 'may', 'might', 'must', 'just', 'really', 'absolutely', 'basically',
            'actually', 'simply', 'well'
        ]);

        return CONTINUATION_WORDS.has(lastWord);
    },

    startsWithContinuationWord(text) {
        const trimmed = (text || '').trim();
        if (!trimmed) return false;

        const match = trimmed.match(/^([A-Za-z']+)/);
        const firstWord = (match?.[1] || '').toLowerCase();
        if (!firstWord) return false;

        const START_CONTINUATION_WORDS = new Set([
            'and', 'or', 'but', 'so', 'because', 'that', 'which', 'who', 'whom', 'whose',
            'when', 'where', 'while', 'if', 'then', 'than', 'to', 'of', 'for', 'with',
            'at', 'by', 'from', 'in', 'on', 'into', 'about', 'as', 'like', 'through',
            'over', 'under', 'between', 'without', 'within', 'up', 'down', 'off', 'out',
            'around', 'nothing', 'nor', 'and', 'or', 'but'
        ]);

        return START_CONTINUATION_WORDS.has(firstWord);
    },

    canBreakDisplaySegment(text) {
        const trimmed = (text || '').trim();
        if (!trimmed) return false;
        if (this.endsWithSentenceBoundary(trimmed)) return true;
        if (this.endsWithContinuationWord(trimmed)) return false;
        return this.endsWithWeakBoundary(trimmed);
    },

    collectTranslationBlocks(entries) {
        const byId = new Map();
        for (const entry of entries) {
            if (!entry.translateBlockId) continue;
            if (!byId.has(entry.translateBlockId)) {
                byId.set(entry.translateBlockId, {
                    id: entry.translateBlockId,
                    index: entry.translateBlockIndex,
                    startMs: entry.startMs,
                    original: [],
                    translated: ''
                });
            }
            byId.get(entry.translateBlockId).original.push(entry.text);
        }
        return Array.from(byId.values())
            .sort((a, b) => a.index - b.index)
            .map(block => ({ ...block, original: block.original.join(' ') }));
    },

    getBlockEntries(blockId) {
        return this.captions.filter(c => c.translateBlockId === blockId);
    },

    markBlockPending(blockId) {
        for (const sibling of this.getBlockEntries(blockId)) {
            if (sibling.translation === null) sibling.translation = '__pending__';
        }
    },

    clearBlockPending(blockId, fallback = '') {
        for (const sibling of this.getBlockEntries(blockId)) {
            if (sibling.translation === '__pending__') sibling.translation = fallback;
        }
    },

    getContextForBlock(blockIndex, limit = 5) {
        return this.translationBlocks
            .filter(block => block.index < blockIndex && block.translated)
            .slice(-limit)
            .map(block => ({
                original: block.original,
                translated: block.translated
            }));
    },

    // ── Block Translation (AI-aligned) ─────────────────────────────────────────

    /**
     * Translate all siblings of a context block using numbered segment approach.
     * AI sees each segment as a numbered line and returns per-segment translations.
     * This guarantees perfect Chinese-English alignment.
     */
    async _translateBlock(blockId) {
        if (!blockId) return;
        if (this.pendingBlockTranslations.has(blockId)) {
            return this.pendingBlockTranslations.get(blockId);
        }

        const work = (async () => {
            const siblings = this.getBlockEntries(blockId);
            if (!siblings.length) return;

            const alreadyResolved = siblings.every(s => s.translation !== null && s.translation !== '__pending__');
            if (alreadyResolved) return;

            const segments = siblings.map((s, idx) => {
                const captionIndex = this.captions.indexOf(s);
                const prevEntry = captionIndex > 0 ? this.captions[captionIndex - 1] : null;
                const nextEntry = captionIndex >= 0 && captionIndex < this.captions.length - 1
                    ? this.captions[captionIndex + 1]
                    : null;

                return {
                    id: idx + 1,
                    text: s.text,
                    prevText: prevEntry?.text || '',
                    nextText: nextEntry?.text || '',
                    displayBreakReason: s.displayBreakReason || ''
                };
            });
            const context = this.getContextForBlock(siblings[0].translateBlockIndex, 5);
            this.logDebug('block-translate-start', {
                blockId,
                blockIndex: siblings[0].translateBlockIndex,
                segmentCount: segments.length,
                contextCount: context.length
            });

            const result = await TranslatorService.translateBlock(
                segments,
                this.settings.targetLanguage,
                this.settings.nativeLanguage,
                this.settings,
                context
            );

            let anyTranslated = false;
            for (let idx = 0; idx < siblings.length; idx++) {
                const id = idx + 1;
                const trans = result[id] || '';
                siblings[idx].translation = trans;
                if (trans) anyTranslated = true;
            }

            const fullOriginal = siblings.map(s => s.text).join(' ');
            const fullTranslated = siblings.map(s => s.translation || '').join('');
            const blockMeta = this.translationBlocks.find(block => block.id === blockId);

            if (blockMeta) {
                blockMeta.translated = siblings.every(s => s.translation && s.translation !== '__pending__')
                    ? fullTranslated
                    : '';
            }

            this.logDebug('block-translate-finish', {
                blockId,
                resolvedSegments: siblings.filter(s => s.translation && s.translation !== '__pending__').length,
                segmentCount: siblings.length,
                translatedChars: fullTranslated.length
            });

            if (anyTranslated && blockMeta && blockMeta.translated) {
                this.addToLog(fullOriginal, fullTranslated, siblings[0].startMs);
                this.contextBuffer = this.getContextForBlock(Number.MAX_SAFE_INTEGER, 8);
            }
        })();

        this.pendingBlockTranslations.set(blockId, work);
        try {
            await work;
        } finally {
            this.pendingBlockTranslations.delete(blockId);
        }
    },

    // ── Translation Splitting (fallback) ──────────────────────────────────────

    /**
     * Split a block translation proportionally among all display segments
     * that share the same translateContext, so each segment shows only
     * its corresponding portion of the Chinese (or other native language)
     * translation instead of the entire block.
     *
     * Uses WORD COUNT (not character count) for proportions, because
     * English words and Chinese characters have far more comparable
     * information density than English characters vs Chinese characters.
     * e.g. "frustrates" (10 chars, 1 word) ≈ "沮丧" (2 chars, 1 concept)
     */
    assignBlockTranslation(translateContext, fullTranslation) {
        const siblings = this.captions.filter(c => c.translateContext === translateContext);

        // Only one segment or empty translation — assign directly
        if (siblings.length <= 1 || !fullTranslation) {
            for (const s of siblings) s.translation = fullTranslation;
            return;
        }

        const trans = fullTranslation;
        const transLen = trans.length;

        // Count words in each segment (English: split by spaces; CJK: each char ≈ 1 word)
        const wordCounts = siblings.map(s => {
            const words = s.text.split(/\s+/).filter(Boolean);
            return words.length;
        });
        const totalWords = wordCounts.reduce((sum, c) => sum + c, 0);

        // First pass: try to split at sentence-ending punctuation in translation.
        // Count sentence-ending markers in both original and translation.
        const origSentenceEnds = [];
        let runningWords = 0;
        for (let i = 0; i < siblings.length - 1; i++) {
            runningWords += wordCounts[i];
            const segText = siblings[i].text.trim();
            // Check if this segment ends with sentence-ending punctuation
            const endsSentence = /[.!?。！？]$/.test(segText) && !/\b(Mr|Mrs|Ms|Dr|Vs)\.$/i.test(segText);
            origSentenceEnds.push({
                index: i,
                wordRatio: runningWords / totalWords,
                endsSentence
            });
        }

        // Find sentence-ending punctuation positions in translation
        const transSentenceEnds = [];
        for (let j = 0; j < transLen; j++) {
            if (/[。？！.!?]/.test(trans[j])) {
                transSentenceEnds.push(j + 1); // position AFTER the punctuation
            }
        }

        // Try to align sentence boundaries between original and translation
        let usedChars = 0;
        const breakPoints = []; // break positions in translation text

        for (const info of origSentenceEnds) {
            const targetEnd = Math.round(usedChars + (info.wordRatio * transLen) - usedChars);
            const absoluteTarget = Math.round(info.wordRatio * transLen);

            if (info.endsSentence && transSentenceEnds.length > 0) {
                // Find the closest sentence-end in translation near the expected position
                let bestSentEnd = -1;
                let bestDist = Infinity;
                for (const sePos of transSentenceEnds) {
                    if (sePos <= usedChars) continue;
                    if (sePos >= transLen) continue;
                    const dist = Math.abs(sePos - absoluteTarget);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestSentEnd = sePos;
                    }
                }
                // Accept if within reasonable range (40% of translation length)
                if (bestSentEnd > 0 && bestDist < transLen * 0.4) {
                    breakPoints.push(bestSentEnd);
                    usedChars = bestSentEnd;
                    continue;
                }
            }

            // Fallback: use word-count ratio with natural break search
            let targetPos = Math.round(info.wordRatio * transLen);
            targetPos = Math.max(usedChars + 1, Math.min(targetPos, transLen - 1));
            targetPos = this.findNaturalBreak(trans, targetPos, usedChars, transLen);
            breakPoints.push(targetPos);
            usedChars = targetPos;
        }

        // Apply the splits
        let start = 0;
        for (let i = 0; i < siblings.length; i++) {
            if (i === siblings.length - 1) {
                siblings[i].translation = trans.slice(start).trim();
            } else {
                const end = breakPoints[i];
                siblings[i].translation = trans.slice(start, end).trim();
                start = end;
            }
        }
    },

    /**
     * Find a natural break point in translation text near the target position.
     * Prefers breaking after Chinese/English punctuation, with priority given
     * to stronger punctuation (sentence-ending > clause-level > other).
     */
    findNaturalBreak(text, target, minPos, maxPos) {
        const SEARCH_RANGE = 20;

        // Priority levels for break characters (lower = better)
        const breakPriority = (ch) => {
            if (/[。？！.!?]/.test(ch)) return 1;  // Sentence-ending
            if (/[；;]/.test(ch)) return 2;          // Semicolons
            if (/[，,]/.test(ch)) return 3;          // Commas
            if (/[、：:]/.test(ch)) return 4;        // Other punctuation
            if (/\s/.test(ch)) return 5;             // Whitespace
            return 99;
        };

        let bestPos = target;
        let bestScore = Infinity; // Lower is better: priority * 100 + distance

        for (let d = 0; d <= SEARCH_RANGE; d++) {
            for (const offset of [d, -d]) {
                const pos = target + offset;
                if (pos <= minPos || pos >= maxPos) continue;

                const ch = text[pos - 1]; // Check char BEFORE the break position
                const pri = breakPriority(ch);
                if (pri < 99) {
                    const score = pri * 100 + d;
                    if (score < bestScore) {
                        bestScore = score;
                        bestPos = pos;
                    }
                }
            }
            // Stop early if we found a sentence-end nearby
            if (bestScore < 200) break;
        }
        return bestPos;
    },

    // ── Log Persistence ────────────────────────────────────────────────────────

    addToLog(original, translated, startTimeMs) {
        if (!this.settings?.enableLogging || !translated) return;
        if (this.logBuffer.has(original)) return;
        this.logBuffer.set(original, { time: startTimeMs, translated });
    },

    downloadLog() {
        if (!this.logBuffer.size && !this.debugEvents.length) return;

        const entries = Array.from(this.logBuffer.entries()).map(([original, val]) => ({
            original,
            translated: val.translated,
            time: Number(val.time ?? val.timeMs ?? 0)
        }));
        entries.sort((a, b) => a.time - b.time);

        const title = document.title.replace(/ - YouTube$/, '') || 'Video Log';
        const provider = this.settings.aiProvider === 'local' ? 'Local LLM' : 'Cloud API';
        const model = this.settings.aiProvider === 'local' ? this.settings.localModel : this.settings.apiModel;
        const header = `Video: ${title}\nURL: ${window.location.href}\nGenerated at: ${new Date().toLocaleString()}\nTranslation: ${this.settings.targetLanguage} → ${this.settings.nativeLanguage} | ${provider} | ${model || 'unknown model'}\n` + "=".repeat(60) + "\n\n";
        const debugHeader = this.debugEvents.length
            ? '[Debug Trace]\n' + this.debugEvents.join('\n') + '\n\n' + '='.repeat(60) + '\n\n'
            : '';
        const translationSection = entries.length ? entries.map(item => {
            const m = Math.floor(item.time / 60000);
            const s = Math.floor((item.time % 60000) / 1000);
            const timeStr = `[${m}:${s.toString().padStart(2, '0')}]`;
            return `${timeStr} ${item.original}\n[${this.settings.nativeLanguage.toUpperCase()}] ${item.translated}\n`;
        }).join('\n') : '[No translated subtitle entries recorded]\n';
        const logText = header + debugHeader + translationSection;

        chrome.runtime.sendMessage({
            action: 'downloadLog',
            filename: title,
            content: logText
        }, (res) => {
            if (res?.success) console.log('[YT Bilingual] Log saved successfully');
            else console.error('[YT Bilingual] Failed to save log:', res?.error);
        });
    }
};
