export async function enterDate(trigger, day) {
  await trigger.click();
  const picker = trigger.page().locator('.moment-panel');
  await picker.getByLabel('Date YYYY-MM-DD').fill(day);
  await picker.getByRole('button', { name: 'Apply', exact: true }).click();
  await picker.waitFor({state:'hidden'});
}
