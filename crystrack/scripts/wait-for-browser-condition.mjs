import assert from 'node:assert/strict';

export async function waitForBrowserCondition(page, condition, message, argument) {
  // Playwright 1.57 tests the predicate's immediate truthiness. A promise
  // is truthy even if its eventual result is false, so poll resolved values.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await page.evaluate(condition, argument)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(message);
}
