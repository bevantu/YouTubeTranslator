const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { launchBrowser, settle, createPlayer, createOptions, geometry } = require('./browser-fixture.cjs');

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

function near(actual, expected, tolerance = 2, label = '') {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${actual}`);
}

async function player(t, settings = {}) {
  const fixture = await createPlayer(browser, { subtitleDragEnabled: true, ...settings });
  t.after(() => fixture.close());
  return fixture;
}

test('B01 pointer released outside before threshold clears pending gesture and hover cannot drag', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 40, subtitlePositionY: 40 });
  const before = await geometry(page);
  const x = before.container.x + 10;
  const y = before.container.bottom - 1;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 4); // Leaves hit region, still below the 5px threshold.
  await page.mouse.up();
  const afterRelease = await geometry(page);
  await page.mouse.move(x + 35, y - 15); // Hover only; buttons === 0.
  await settle(page);
  const afterHover = await geometry(page);
  t.diagnostic(JSON.stringify({
    afterRelease: { pending: afterRelease.dragStatePresent, dragging: afterRelease.dragging, visual: afterRelease.visual },
    afterHover: { pending: afterHover.dragStatePresent, dragging: afterHover.dragging, visual: afterHover.visual, writes: afterHover.writes.length }
  }));
  assert.equal(afterRelease.dragStatePresent, false, 'outside pointerup must end pending click/drag');
  assert.equal(afterHover.dragStatePresent, false, 'hover must never revive a gesture');
  near(afterHover.visual.x, before.visual.x, 1, 'hover x');
  near(afterHover.visual.y, before.visual.y, 1, 'hover y');
  assert.equal(afterHover.writes.length, 0);
  assert.equal(await page.evaluate(() => getSelection().toString()), '',
    'a pending subtitle gesture must not select text and prime a native text drag');
  const word = afterHover.word;
  const dragX = word.x + word.width / 2, dragY = word.y + word.height / 2;
  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX + 10, dragY);
  await page.mouse.move(dragX + 60, dragY + 20);
  await page.mouse.up();
  await settle(page);
  const afterNextDrag = await geometry(page);
  assert.equal(afterNextDrag.dragStatePresent, false, 'next valid drag must also finish');
  assert.equal(afterNextDrag.writes.length, 1, 'next valid drag must save once');
  assert.equal(await page.evaluate(() => __events.filter(event => event.type === 'dragstart').length), 0,
    'native text drag must not take over the next subtitle gesture');
  assert.equal(afterNextDrag.calls.popup, afterHover.calls.popup);
  assert.equal(afterNextDrag.calls.play + afterNextDrag.calls.pause, afterHover.calls.play + afterHover.calls.pause);
  assert.ok(Math.abs(afterNextDrag.visual.x - afterHover.visual.x) > 20, 'next valid drag must move the caption');
});

test('B02 a completed drag captures movement outside the caption, persists once and does not click', async t => {
  const { page, errors } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 40, subtitlePositionY: 40 });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2;
  const y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y); // Start within the word, acquire capture.
  await page.mouse.move(x + 300, y + 100);
  await page.mouse.up();
  await settle(page);
  const after = await geometry(page);
  assert.equal(after.dragStatePresent, false);
  assert.equal(after.writes.length, 1);
  assert.equal(after.stored.subtitlePositionCustom, true);
  assert.equal(after.calls.popup, 0);
  assert.equal(after.calls.play + after.calls.pause, 0);
  assert.equal(after.calls.playerClick, 0, 'drag click must not reach the host player');
  assert.deepEqual(errors, []);
});

test('B03 a subthreshold word gesture remains one word click without saving a position', async t => {
  const { page } = await player(t);
  const { word } = await geometry(page);
  const x = word.x + word.width / 2, y = word.y + word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3, y);
  await page.mouse.up();
  const after = await geometry(page);
  assert.equal(after.calls.popup, 1);
  assert.equal(after.calls.play + after.calls.pause, 0);
  assert.equal(after.writes.length, 0);
  assert.equal(after.dragStatePresent, false);
});

test('B04 translation-background click still toggles playback exactly once', async t => {
  const { page } = await player(t);
  await page.locator('.yb-subtitle-translation').click();
  const after = await geometry(page);
  assert.equal(after.calls.play, 1);
  assert.equal(after.calls.pause, 0);
  assert.equal(after.calls.popup, 0);
  assert.equal(after.writes.length, 0);
});

test('B05 drag disabled preserves word clicks and ignores movement as a drag', async t => {
  const { page } = await player(t, { subtitleDragEnabled: false });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  await page.mouse.up();
  const after = await geometry(page);
  assert.equal(after.dragStatePresent, false);
  assert.equal(after.calls.popup, 1);
  assert.equal(after.writes.length, 0);
  near(after.line.x, before.line.x, 1, 'disabled x');
});

for (const position of ['top', 'bottom']) {
for (const scale of [50, 100, 200]) {
  test(`B06-${position}-${scale} first drag from centered default at ${scale}% keeps the grabbed point`, async t => {
    const { page } = await player(t, { subtitleScalePercent: scale, subtitlePosition: position });
    const before = await geometry(page);
    const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y);
    await settle(page);
    const during = await geometry(page);
    await page.mouse.up();
    await settle(page);
    const after = await geometry(page);
    t.diagnostic(JSON.stringify({ beforeLine: before.line, duringLine: during.line, afterLine: after.line,
      duringPosition: during.settings.subtitlePositionX, savedPosition: after.stored.subtitlePositionX }));
    // Integer percentages may quantize the position; allow half of one percent of the player.
    near(during.line.x, before.line.x + 10, 6, 'line tracks pointer during first drag');
    near(after.line.x, during.line.x, 6, 'release must not jump');
  });
}
}

test('B07 fullscreen enter/exit with a saved position preserves normalized position and bounds', async t => {
  const { page } = await player(t, {
    subtitlePositionCustom: true, subtitlePositionX: 31, subtitlePositionY: 70, subtitleScalePercent: 200
  });
  const before = await geometry(page);
  await page.locator('#fullscreen').click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await settle(page);
  const fullscreen = await geometry(page);
  assert.ok(fullscreen.player.width > before.player.width, 'fixture must actually resize in fullscreen');
  near(fullscreen.visual.x - fullscreen.player.x,
    (fullscreen.player.width - fullscreen.visual.width) * 0.31, 1, 'fullscreen normalized x');
  near(fullscreen.visual.y - fullscreen.player.y,
    (fullscreen.player.height - fullscreen.visual.height) * 0.70, 1, 'fullscreen normalized y');
  assert.ok(fullscreen.visual.right <= fullscreen.player.right + 1);
  assert.ok(fullscreen.visual.bottom <= fullscreen.player.bottom + 1);
  await page.evaluate(() => document.exitFullscreen());
  await settle(page);
  const after = await geometry(page);
  near(after.visual.x, before.visual.x, 1, 'fullscreen roundtrip x');
  near(after.visual.y, before.visual.y, 1, 'fullscreen roundtrip y');
  assert.equal(after.writes.length, 0);
});

test('B08 fullscreen during dragging either cancels cleanly or rebases before the next move', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 31, subtitlePositionY: 30 });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  assert.equal((await geometry(page)).dragging, true, 'gesture must have started before fullscreen');
  await page.keyboard.press('f'); // Real Fullscreen API through a user key event.
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await settle(page);
  const fullscreen = await geometry(page);
  if (!fullscreen.dragStatePresent) {
    await page.mouse.up();
    assert.equal((await geometry(page)).writes.length, 0, 'cancelled gesture must not save');
    return;
  }
  await page.mouse.move(x + 11, y);
  await settle(page);
  const moved = await geometry(page);
  await page.mouse.up();
  t.diagnostic(JSON.stringify({ fullscreen: fullscreen.visual, afterOnePixelMove: moved.visual }));
  near(moved.visual.x, fullscreen.visual.x + 1, 8, '1px move after fullscreen x');
  near(moved.visual.y, fullscreen.visual.y, 8, '1px move after fullscreen y');
});

test('B09 custom-position scale changes preserve anchor and an oversized subtitle anchors at start', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 50, subtitlePositionY: 100 });
  const before = await geometry(page);
  await page.evaluate(() => {
    __manager.updateDisplayTransform({ ...__manager.settings, subtitleScalePercent: 200 });
  });
  await settle(page);
  const enlarged = await geometry(page);
  near(enlarged.visual.width, before.visual.width * 2, 1, 'whole component scale');
  near(enlarged.visual.x - enlarged.player.x,
    (enlarged.player.width - enlarged.visual.width) / 2, 1, 'center anchor after scaling');
  near(enlarged.visual.bottom, enlarged.player.bottom, 1, 'bottom anchor after scaling');
  await page.evaluate(() => {
    __manager.settings = { ...__manager.settings, subtitleScalePercent: 300 };
    __manager.renderSubtitle('This is a deliberately wide subtitle for checking overflow without silently reducing the selected scale.',
      'A long translated subtitle for a geometry regression test', false);
  });
  await settle(page);
  const oversized = await geometry(page);
  assert.ok(oversized.visual.width > oversized.player.width, 'fixture must overflow');
  near(oversized.visual.x, oversized.player.x, 1, 'oversized x start anchor');
  assert.equal(oversized.settings.subtitleScalePercent, 300);
});

test('B10 rendered content changes recalculate position without changing saved percentages', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 100, subtitlePositionY: 100 });
  await page.evaluate(() => __manager.renderSubtitle('Longer subtitle content changes the visible width.', 'A longer translation', false));
  await settle(page);
  const after = await geometry(page);
  near(after.visual.right, after.player.right, 1, 'right edge after text change');
  near(after.visual.bottom, after.player.bottom, 1, 'bottom edge after text change');
  assert.equal(after.settings.subtitlePositionX, 100);
  assert.equal(after.writes.length, 0);
});

test('B11 a completed drag survives recreation from persisted settings', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true, subtitlePositionX: 30, subtitlePositionY: 40 });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  await page.mouse.move(x + 90, y + 30);
  await page.mouse.up();
  await settle(page);
  const saved = await geometry(page);
  await page.evaluate(async () => {
    __manager.destroy();
    __manager.settings = await __storage.getSettings();
    __manager.createSubtitleContainer();
    __manager.installDragHandlers();
    __manager.observeSubtitleGeometry();
    __manager.renderSubtitle('Reviewable subtitle', 'Translated subtitle', false);
  });
  await settle(page);
  const recreated = await geometry(page);
  near(recreated.visual.x, saved.visual.x, 1, 'recreated x');
  near(recreated.visual.y, saved.visual.y, 1, 'recreated y');
  assert.equal(recreated.settings.subtitlePositionX, saved.stored.subtitlePositionX);
  assert.equal(recreated.settings.subtitlePositionY, saved.stored.subtitlePositionY);
});

for (const scale of [50, 200]) {
  test(`B12-${scale} preview dragging at ${scale}% moves one CSS pixel per pointer pixel`, async t => {
    const fixture = await createOptions(browser, { subtitleDragEnabled: true, subtitleScalePercent: scale });
    t.after(() => fixture.close());
    const { page } = fixture;
    await page.locator('.preview-captions').scrollIntoViewIfNeeded();
    const getRect = () => page.locator('.preview-captions').boundingBox();
    let rect = await getRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y);
    const first = await getRect();
    await page.mouse.move(x + 30, y);
    const second = await getRect();
    await page.mouse.up();
    t.diagnostic(JSON.stringify({ first, second, expectedDx: 20 }));
    near(second.x - first.x, 20, 1, 'preview delta');
    assert.equal(await page.evaluate(() => window.__writes.length), 0, 'preview drag is intentionally local');
  });
}

test('B13 grabbing the already-positioned preview a second time does not reset its position', async t => {
  const fixture = await createOptions(browser, { subtitleDragEnabled: true, subtitleScalePercent: 100 });
  t.after(() => fixture.close());
  const { page } = fixture;
  await page.locator('.preview-captions').scrollIntoViewIfNeeded();
  let r = await page.locator('.preview-captions').boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 + 70, r.y + r.height / 2 - 20);
  await page.mouse.up();
  const beforeSecondGrab = await page.locator('.preview-captions').boundingBox();
  await page.mouse.move(beforeSecondGrab.x + beforeSecondGrab.width / 2,
    beforeSecondGrab.y + beforeSecondGrab.height / 2);
  await page.mouse.down();
  const afterSecondGrab = await page.locator('.preview-captions').boundingBox();
  await page.mouse.up();
  t.diagnostic(JSON.stringify({ beforeSecondGrab, afterSecondGrab }));
  near(afterSecondGrab.x, beforeSecondGrab.x, 1, 'second preview grab x');
  near(afterSecondGrab.y, beforeSecondGrab.y, 1, 'second preview grab y');
});

test('B14 an unrelated settings-page save preserves the current player position', async t => {
  const fixture = await createOptions(browser, { subtitlePositionCustom: false, subtitlePositionX: 50, subtitlePositionY: 100 });
  t.after(() => fixture.close());
  const { page } = fixture;
  await page.evaluate(() => {
    // Emulates another extension context completing a drag after this page opened.
    __externalSettings({ subtitlePositionCustom: true, subtitlePositionX: 24, subtitlePositionY: 76 });
  });
  await page.locator('#localModel').fill('updated-model');
  await page.locator('#saveSettings').click();
  await page.waitForFunction(() => __writes.length > 0);
  const stored = await page.evaluate(() => __stored);
  assert.deepEqual([stored.subtitlePositionCustom, stored.subtitlePositionX, stored.subtitlePositionY], [true, 24, 76]);
});

for (const scale of [1, 50, 100, 200, 300]) {
  test(`B15-${scale} default bottom subtitles that fit the player remain visible at ${scale}%`, async t => {
    const { page } = await player(t, {
      subtitlePositionCustom: false, subtitlePosition: 'bottom', subtitleScalePercent: scale
    });
    const { player: bounds } = await geometry(page);
    const visible = await page.evaluate(() => {
      const lines = [...document.querySelectorAll('.yb-subtitle-line')].map(el => el.getBoundingClientRect());
      const left = Math.min(...lines.map(r => r.left));
      const top = Math.min(...lines.map(r => r.top));
      const right = Math.max(...lines.map(r => r.right));
      const bottom = Math.max(...lines.map(r => r.bottom));
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    });
    // Default wrapper spans most of the player; its scaled empty width is not
    // the visible caption width. Check actual line backgrounds, not that wrapper.
    assert.ok(visible.width < bounds.width && visible.height < bounds.height,
      'The actual caption backgrounds must fit without changing the selected scale');
    t.diagnostic(JSON.stringify({ bounds, visible, overflowBottom: visible.bottom - bounds.bottom }));
    assert.ok(visible.bottom <= bounds.bottom + 1,
      `scaled caption bottom ${visible.bottom} exceeds player bottom ${bounds.bottom}`);
    assert.ok(visible.top >= bounds.y - 1);
  });
}

for (const finishEvent of ['pointerup', 'pointercancel']) {
  test(`S05-${finishEvent} a gesture cannot roll back settings received while held`, async t => {
    const { page } = await player(t, {
      subtitlePositionCustom: true, subtitlePositionX: 40, subtitlePositionY: 40
    });
    const before = await geometry(page);
    const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    const pointerId = await page.evaluate(() => __manager.dragState.pointerId);
    if (finishEvent === 'pointercancel') await page.mouse.move(x + 10, y);
    await page.evaluate(() => __externalSettings({
      subtitleScalePercent: 175, subtitleDragEnabled: false, fontSize: 20
    }));
    if (finishEvent === 'pointercancel') {
      // This test targets cancel-state cleanup; pointer hit-testing uses real
      // events in B01/B02. A browser-generated cancel has the same public fields.
      await page.evaluate(id => __manager.subtitleContainer.dispatchEvent(new PointerEvent('pointercancel', {
        pointerId: id, bubbles: true, isPrimary: true, pointerType: 'mouse'
      })), pointerId);
    }
    await page.mouse.up();
    await settle(page);
    const after = await geometry(page);
    assert.equal(after.dragStatePresent, false);
    assert.deepEqual([
      after.settings.subtitleScalePercent, after.settings.subtitleDragEnabled, after.settings.fontSize
    ], [175, false, 20]);
    assert.equal(after.writes.length, 0, 'ending a cancelled/pending gesture does not persist its position');
  });
}

test('B16 player resize cancels an active gesture without storing stale coordinates', async t => {
  const { page } = await player(t, {
    subtitlePositionCustom: true, subtitlePositionX: 40, subtitlePositionY: 40
  });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  assert.equal((await geometry(page)).dragging, true);
  await page.evaluate(() => { document.querySelector('#movie_player').style.width = '760px'; });
  await settle(page);
  const resized = await geometry(page);
  assert.equal(resized.dragStatePresent, false);
  await page.mouse.up();
  const after = await geometry(page);
  assert.equal(after.writes.length, 0);
  assert.equal(after.stored.subtitlePositionX, 40);
  assert.equal(after.stored.subtitlePositionY, 40);
  assert.ok(after.visual.right <= after.player.right + 1);
});

test('B17 blur cancels an active gesture and hover cannot revive it', async t => {
  const { page } = await player(t, { subtitlePositionCustom: true });
  const before = await geometry(page);
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await settle(page);
  const cancelled = await geometry(page);
  await page.mouse.move(x + 20, y);
  await settle(page);
  const hovered = await geometry(page);
  assert.equal(cancelled.dragStatePresent, false);
  assert.equal(hovered.dragStatePresent, false);
  assert.equal(hovered.writes.length, 0);
  near(hovered.visual.x, cancelled.visual.x, 1);
});

test('B18 storage rejection restores the last committed caption position', async t => {
  const { page } = await player(t, {
    subtitlePositionCustom: true, subtitlePositionX: 30, subtitlePositionY: 40
  });
  const before = await geometry(page);
  await page.evaluate(() => { __rejectWrite = true; });
  const x = before.word.x + before.word.width / 2, y = before.word.y + before.word.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y);
  await page.mouse.move(x + 100, y + 20);
  await page.mouse.up();
  await settle(page);
  const after = await geometry(page);
  assert.equal(after.writes.length, 1);
  assert.equal(after.dragStatePresent, false);
  assert.equal(after.stored.subtitlePositionX, 30);
  assert.equal(after.stored.subtitlePositionY, 40);
  near(after.visual.x, before.visual.x, 1);
  near(after.visual.y, before.visual.y, 1);
});

test('B19 clean options fields follow external settings without overwriting unsaved edits', async t => {
  const fixture = await createOptions(browser, { subtitleScalePercent: 100, apiModel: 'old-model', aiProvider: 'openai' });
  t.after(() => fixture.close());
  const { page } = fixture;
  await page.locator('#apiModel').fill('my-unsaved-model');
  await page.evaluate(() => __externalSettings({ subtitleScalePercent: 175, apiModel: 'other-tab-model' }));
  await settle(page);
  assert.equal(await page.locator('#subtitleScale').inputValue(), '175');
  assert.equal(await page.locator('#apiModel').inputValue(), 'my-unsaved-model');
  await page.locator('#saveSettings').click();
  await page.waitForFunction(() => __writes.length > 0);
  const stored = await page.evaluate(() => __stored);
  assert.equal(stored.subtitleScalePercent, 175);
  assert.equal(stored.apiModel, 'my-unsaved-model');
});

test('B20 a slow save acknowledgement does not erase a newer form edit', async t => {
  const fixture = await createOptions(browser, { apiModel: 'initial-model', aiProvider: 'openai' });
  t.after(() => fixture.close());
  const { page } = fixture;
  await page.evaluate(() => { __holdWrites = true; });
  await page.locator('#apiModel').fill('first-edit');
  await page.locator('#saveSettings').click();
  await page.waitForFunction(() => __pendingWrites.length === 1);
  await page.locator('#apiModel').fill('second-edit');
  await page.evaluate(() => {
    __holdWrites = false;
    __pendingWrites.splice(0).forEach(resolve => resolve());
  });
  await page.waitForFunction(() => __stored.apiModel === 'first-edit');
  await settle(page);
  assert.equal(await page.locator('#apiModel').inputValue(), 'second-edit');
  await page.locator('#saveSettings').click();
  await page.waitForFunction(() => __stored.apiModel === 'second-edit');
});

test('B21 preview drag stays in bounds, preserves vertical position and resets locally', async t => {
  const fixture = await createOptions(browser, { subtitleDragEnabled: true, subtitleScalePercent: 50, subtitlePositionCustom: true });
  t.after(() => fixture.close());
  const { page } = fixture;
  await page.locator('.preview-captions').scrollIntoViewIfNeeded();
  const before = await page.locator('.preview-captions').boundingBox();
  const bounds = await page.locator('.preview-video').boundingBox();
  const x = before.x + before.width / 2, y = before.y + before.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y);
  const moved = await page.locator('.preview-captions').boundingBox();
  near(moved.y, before.y, 1, 'horizontal preview movement retains y');
  await page.mouse.move(bounds.x + bounds.width + 200, bounds.y + bounds.height + 200);
  await page.mouse.up();
  const corner = await page.locator('.preview-captions').boundingBox();
  assert.ok(corner.x + corner.width <= bounds.x + bounds.width + 1);
  assert.ok(corner.y + corner.height <= bounds.y + bounds.height + 1);
  assert.equal(await page.evaluate(() => __writes.length), 0);
  await page.locator('#resetSubtitlePosition').click();
  await settle(page);
  const stored = await page.evaluate(() => __stored);
  assert.equal(stored.subtitlePositionCustom, false);
  assert.equal(stored.subtitleScalePercent, 50);
  const resetRect = await page.locator('.preview-captions').boundingBox();
  const resetBounds = await page.locator('.preview-video').boundingBox();
  near(resetRect.x - resetBounds.x, before.x - bounds.x, 1, 'reset preview horizontal anchor');
  near(resetRect.y - resetBounds.y, before.y - bounds.y, 1, 'reset preview vertical anchor');
});

test('B22 viewport-only resize reclamps default subtitles in a fixed-size player', async t => {
  const { page } = await player(t, {
    subtitlePositionCustom: false, subtitlePosition: 'bottom', subtitleScalePercent: 300
  });
  await page.evaluate(() => { document.querySelector('#movie_player').style.height = '240px'; });
  await settle(page);
  const before = await geometry(page);
  assert.ok(before.visual.height < before.player.height, 'the visible group fits this fixed player');
  assert.ok(before.visual.y >= before.player.y - 1);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await settle(page);
  const after = await geometry(page);
  assert.equal(after.player.height, before.player.height, 'only viewport geometry may change');
  assert.equal(after.player.width, before.player.width);
  assert.ok(after.visual.y >= after.player.y - 1, 'vh-based default offset must be recalculated');
  assert.ok(after.visual.bottom <= after.player.bottom + 1);
  assert.equal(after.writes.length, 0);
});
