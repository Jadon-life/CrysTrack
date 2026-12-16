/** Verify Arctic interaction contracts on the local synthetic preview. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3012');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal((await fetch(origin)).headers.get('x-crystrack-preview'), 'synthetic-read-only');

const executablePath = process.env.CRYSTRACK_CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const sizes = [
  [1440, 900], [1366, 768], [1280, 600], [1024, 768], [768, 1024], [390, 844], [360, 800],
];
const overlap = (a, b) =>
  a.x < b.x + b.width && a.x + a.width > b.x &&
  a.y < b.y + b.height && a.y + a.height > b.y;

try {
  for (const [width, height] of sizes) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.setFixedTime(new Date('2026-12-16T13:08:00Z'));
      await page.goto(origin.href);
      const overview = page.getByRole('region', { name: 'Life overview' });
      await overview.waitFor();
      assert.equal(await page.locator('#ct-intro').isVisible(), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const pins = page.locator('.class-pin');
      await pins.nth(1).waitFor();
      const examplePins = await pins.all();
      for (const [index, pin] of examplePins.entries()) {
        await pin.click();
        const detail = page.getByRole('dialog', { name: /details$/ });
        await detail.waitFor();
        await detail.locator(':focus').waitFor();
        assert.equal(await detail.getByRole('button', { name: 'Mark attended', exact: true }).isDisabled(), true);
        if (width > 760) {
          const rect = await detail.boundingBox();
          assert.ok(rect);
          assert.ok(rect.y >= 11 && rect.y + rect.height <= height - 11, 'Class details outside viewport');
          assert.equal(overlap(rect, await overview.boundingBox()), false, 'Class details overlap Life overview');
          for (const [other, candidate] of examplePins.entries()) {
            if (other !== index) assert.equal(overlap(rect, await candidate.boundingBox()), false, 'Class details overlap a neighboring pin');
          }
        } else {
          assert.equal(await detail.getAttribute('aria-modal'), 'true');
        }
        await page.keyboard.press('Escape');
        await detail.waitFor({ state: 'hidden' });
        await pin.and(page.locator(':focus')).waitFor();
      }

      const chart = page.getByRole('group', { name: 'Choose a day to see commitments' });
      const monday = chart.getByRole('button', { name: /^Mon,/ });
      await monday.focus();
      await page.keyboard.press('Enter');
      assert.equal(await monday.getAttribute('aria-pressed'), 'true');

      const play = page.getByRole('button', { name: /Play tour/ });
      await play.click();
      const tour = page.getByRole('dialog', { name: 'CrysTrack tour' });
      await tour.waitFor();
      await tour.getByText('Your day, in focus.').waitFor();
      assert.equal(await page.locator('.arctic-tour-progress').count(), 0);
      await page.keyboard.press('Escape');
      await tour.waitFor({ state: 'hidden' });
      await play.and(page.locator(':focus')).waitFor();
      assert.equal(await page.evaluate(() => localStorage.length), 0);

      if (width <= 760) {
        const more = page.getByRole('button', { name: 'Open more navigation' });
        await more.click();
        const menu = page.getByRole('dialog', { name: 'Your space' });
        await menu.waitFor();
        assert.equal(await menu.getByRole('link').count(), 8);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await more.and(page.locator(':focus')).waitFor();
        const dump = page.getByRole('button', { name: 'Dump it here', exact: true });
        await dump.click();
        const composer = page.getByRole('dialog', { name: 'Dump it here.' });
        await composer.waitFor();
        await composer.getByRole('textbox').and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Escape');
        await composer.waitFor({ state: 'hidden' });
        await dump.and(page.locator(':focus')).waitFor();
      } else {
        const rail = page.getByRole('navigation', { name: 'Main navigation' });
        assert.equal(await rail.getByRole('link').count(), 8);
        await rail.getByRole('link', { name: 'Tasks' }).focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(new URL('/tasks', origin).href);
        assert.equal(await rail.getByRole('link', { name: 'Tasks' }).getAttribute('aria-current'), 'page');
      }
      if (width === 1440 || width === 390) {
        await page.goto(new URL('/calendar', origin).href);
        const thursday = page.getByRole('button', { name: /^Thursday, December 17, 2026,/ });
        await thursday.click();
        assert.equal(await thursday.getAttribute('aria-pressed'), 'true');
        await page.getByRole('heading', { name: 'Thursday, December 17', exact: true }).waitFor();
        const openDay = page.getByRole('button', { name: 'Open selected day', exact: true });
        await openDay.click();
        const details = page.getByRole('dialog', { name: 'Thursday 17', exact: true });
        await details.getByRole('button', { name: 'Close day details', exact: true }).and(page.locator(':focus')).waitFor();
        await page.keyboard.press('Escape');
        await details.waitFor({ state: 'hidden' });
        await openDay.and(page.locator(':focus')).waitFor();
        console.log(`PASS ${width}×${height}: Calendar selection updates the agenda, and its dialog restores focus.`);
      }
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}×${height}: class pins, Escape, focus return, chart, caption-only tour and navigation.`);
    } finally {
      await context.close();
    }
  }

  const animated = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
  try {
    const page = await animated.newPage();
    await page.clock.setFixedTime(new Date('2026-12-16T13:08:00Z'));
    await page.addInitScript(() => {
      const samples = [];
      window.arcticIntroSamples = samples;
      const frame = (time) => {
        const overlay = document.querySelector('#ct-intro');
        const logo = document.querySelector('#ct-intro-logo');
        const target = document.querySelector('.brand-mark');
        if (overlay && !overlay.hidden && logo && target && getComputedStyle(logo).visibility === 'visible') {
          const mark = logo.getBoundingClientRect();
          const destination = target.getBoundingClientRect();
          const x = mark.left + mark.width / 2;
          const y = mark.top + mark.height / 2;
          samples.push({ time, x, y, width: mark.width,
            targetX: destination.left + destination.width / 2, targetY: destination.top + destination.height / 2 });
        }
        if (samples.length === 0 || (overlay && !overlay.hidden)) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.goto(origin.href);
    await page.waitForFunction(() => window.arcticIntroSamples.length > 5 && document.querySelector('#ct-intro')?.hidden);
    const samples = await page.evaluate(() => window.arcticIntroSamples);
    const first = samples[0];
    const last = samples.at(-1);
    const firstMotion = samples.find(sample => Math.abs(first.x - sample.x) > 0.5);
    assert.ok(firstMotion, 'The opening mark never moved');
    assert.ok(firstMotion.time - first.time >= 245, 'Opening hold was shorter than expected');
    assert.ok(last.time - first.time >= 1150 && last.time - first.time <= 1550, 'Opening reveal duration outside the reference window');
    assert.ok(Math.hypot(last.x - last.targetX, last.y - last.targetY) <= 2, 'Opening mark did not reach the measured header destination');
    assert.equal(await page.locator('.arctic-camera').getAttribute('inert'), null);
    console.log(`PASS animated reveal: observed ${Math.round(last.time - first.time)} ms and a measured destination within 2 CSS pixels.`);

    const play = page.getByRole('button', { name: /Play tour/ });
    await play.click();
    const tour = page.getByRole('dialog', { name: 'CrysTrack tour' });
    await tour.waitFor();
    await page.locator('.arctic-rail.is-touring').waitFor();
    await page.locator('.pin-detail').waitFor();
    await page.locator('.pin-detail button[aria-pressed="true"]').waitFor();
    await tour.getByRole('button', { name: 'Stop tour', exact: true }).click();
    await play.and(page.locator(':focus')).waitFor();
    assert.equal(await page.locator('.pin-detail').count(), 0);
    assert.equal(await page.locator('.class-pin.attended').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    console.log('PASS animated tour: rail and class attendance demonstration clears on stop without changing attendance.');
  } finally {
    await animated.close();
  }
} finally {
  await browser.close();
}
