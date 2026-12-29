import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

test('runs table lists the demo projects and filters with the query bar', async ({ page }) => {
  await page.goto('/#/runs');
  await expect(page.getByRole('button', { name: /llm-pretrain/ })).toBeVisible();
  await expect(page.getByText('crashed').first()).toBeVisible();
  const query = page.getByLabel('Run query');
  await query.fill('where status = crashed');
  await query.press('Enter');
  await expect(page.locator('.body .row')).toHaveCount(1);
  await expect(page).toHaveURL(/q=where/);
});

test('saved queries are renamed, reordered and taken from examples in Manage queries', async ({ page }) => {
  await page.goto('/#/runs?q=where%20status%20%3D%20crashed');
  await expect(page.locator('.body .row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Saved and recent queries' }).click();
  await page.getByRole('button', { name: 'Save this query…' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Crashed');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await page.getByRole('button', { name: 'Saved and recent queries' }).click();
  await page.getByRole('button', { name: 'Manage queries…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Saved queries' });
  await expect(dlg.getByLabel('Name').first()).toHaveValue('Crashed');
  await dlg.locator('.ex', { hasText: 'Still running' }).getByRole('button', { name: 'Add to mine' }).click();
  await expect(dlg.locator('.ex', { hasText: 'Still running' }).getByRole('button', { name: 'Added' })).toBeDisabled();
  // drag the new row above the first one by its grip
  const grip = dlg.getByRole('button', { name: 'Move Still running', exact: true });
  const first = dlg.locator('[data-reorder="0"]');
  const g = (await grip.boundingBox())!;
  const f = (await first.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, f.y + 4, { steps: 5 });
  await page.mouse.up();
  await expect(dlg.getByLabel('Name').first()).toHaveValue('Still running');
  // and back down and up again with the keyboard
  await dlg.getByRole('button', { name: 'Move Still running', exact: true }).press('ArrowDown');
  await expect(dlg.getByLabel('Name').first()).toHaveValue('Crashed');
  await dlg.getByRole('button', { name: 'Move Still running', exact: true }).press('ArrowUp');
  // the examples come a page at a time
  await expect(dlg.locator('.ex')).toHaveCount(4);
  await dlg.getByRole('button', { name: 'Next examples' }).click();
  await expect(dlg.getByText('5–8 of 10')).toBeVisible();
  await expect(dlg.getByRole('link', { name: 'query language' })).toHaveAttribute('href', /reference\/query\/$/);
  await dlg.getByLabel('Name').first().fill('Live now');
  // a query that does not parse is refused with its name, and nothing is written
  await dlg.getByLabel('Query').nth(1).fill('where = 1');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dlg.getByRole('alert')).toContainText('"Crashed": not a valid query');
  await dlg.getByLabel('Query').nth(1).fill('status = crashed');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dlg).toBeHidden();

  await page.getByRole('button', { name: 'Saved and recent queries' }).click();
  const names = page.locator('.menu .mname');
  await expect(names).toHaveText(['Live now', 'Crashed']);
  await names.first().click();
  await expect(page).toHaveURL(/q=status/);

  // clean up the workspace's queries.json for the other tests
  await page.request.post('/api/queries', { data: { replace: [] } });
});

test('compare two runs shows a config diff', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(2).check();
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByRole('treeitem', { name: /config\.yaml/ }).click();
  await expect(page.locator('.line.del').first()).toBeVisible();
});

test('compare opens on screen and takes more than two runs', async ({ page }) => {
  await page.goto('/#/runs?project=llm-pretrain');
  const boxes = page.locator('.body .row input[type=checkbox]');
  for (const i of [0, 1, 2, 3]) await boxes.nth(i).check();
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByRole('heading', { name: /Compare 4 runs/ })).toBeInViewport();
  await expect(page.locator('.srow.head .run')).toHaveCount(4);
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByRole('button', { name: 'Right run' }).click();
  await page.getByRole('listbox', { name: 'Right run' }).getByRole('option').nth(3).click();
  await expect(page).toHaveURL(/pair=0(,|%2C)3/);
});

test('compare filters settings by text, regex and exclusions, kept in the URL', async ({ page }) => {
  await page.goto('/#/runs?project=speech-denoise');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check(); // convtasnet
  await boxes.nth(2).check(); // unet-l1
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByRole('switch', { name: 'Only changes' }).click();
  const rows = page.locator('.settings .srow:not(.head) .k');
  const find = page.getByRole('textbox', { name: 'Filter settings' });

  await find.fill('/^config\\.generator\\..*\\.(min|max)$/');
  await expect(rows).toHaveText(['config.generator.config.weighted_sir_db.edge.min']);
  await expect(rows.first().locator('mark')).toHaveText('config.generator.config.weighted_sir_db.edge.min');
  await expect(page.locator('.tabs .count')).toHaveText(/^1 of \d+ keys$/);

  await find.fill('config !generator');
  await expect(rows).toHaveText(['config.model', 'config.loss']);

  await find.fill('/(broken/');
  await expect(find).toHaveAttribute('aria-invalid', 'true');
  expect(await rows.count()).toBeGreaterThan(2); // the list stays as Only changes leaves it

  await find.fill('edge.min');
  await expect(page).toHaveURL(/sfind=edge\.min/);
  await page.reload();
  await expect(rows).toHaveText(['config.generator.config.weighted_sir_db.edge.min']);

  await find.press('Escape');
  await expect(find).toHaveValue('');
  await page.locator('.settings').click();
  await page.keyboard.press('/');
  await expect(find).toBeFocused();
});

test('charts render grouped bands, a legend and small multiples', async ({ page }) => {
  await page.goto('/#/charts?q=where%20tags%20has%20sweep%20group%20by%20config.optim.lr');
  await expect(page.locator('.legend-chip')).toHaveCount(4);
  await expect(page.locator('.main canvas')).toBeVisible();
  await page.locator('.small').first().scrollIntoViewIfNeeded(); // small charts load on scroll
  await expect(page.locator('.small canvas').first()).toBeVisible();
  await page.getByRole('button', { name: 'wall time' }).click();
  await expect(page).toHaveURL(/x=time/);
});

test('small charts show values on hover, the pinned step and their full names', async ({ page }) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  const small = page.locator('.small').first();
  await small.scrollIntoViewIfNeeded();
  const over = small.locator('.u-over');
  await expect(over).toBeVisible();
  await expect(small.locator('.fullname')).toHaveText(/\S/);
  // hovering a small chart: a read-out with each run's value, at most 8 and largest first
  const tip = small.getByRole('status');
  await expect(async () => {
    const box = (await over.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    await expect(tip).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect(tip.locator('.tx')).toHaveText(/^Step [\d,]+$/);
  expect(await tip.locator('.trow').count()).toBeLessThanOrEqual(8);
  const shownValues = (await tip.locator('.tv').allInnerTexts()).map(Number);
  expect(shownValues).toEqual([...shownValues].sort((a, b) => b - a));
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  // pinning the main chart: the small charts show that step
  // (a chart drawn again just then, for new data, can miss a click: settle, then try again)
  const main = page.locator('.main .chart').first().locator('.u-over');
  await expect(async () => {
    await expect(main).toBeVisible();
    await main.scrollIntoViewIfNeeded();
    const mb = (await main.boundingBox())!;
    await page.mouse.move(mb.x + mb.width * 0.3, mb.y + mb.height / 2);
    await page.mouse.click(mb.x + mb.width * 0.3, mb.y + mb.height / 2);
    await expect(page.getByText('Pinned · click chart to release')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect(async () => {
    await small.scrollIntoViewIfNeeded();
    const sb = (await over.boundingBox())!;
    await page.mouse.move(sb.x + 10, sb.y + 10);
    await expect(tip).toContainText('pinned', { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  // the names under the charts can be turned off
  await page.getByRole('switch', { name: 'Full names' }).click();
  await expect(page).toHaveURL(/names=0/);
  await expect(small.locator('.fullname')).toHaveCount(0);
});

test('reports open in Preview and fold their list', async ({ page }) => {
  await page.goto('/#/reports');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('e2e-reading');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  // a report with text opens in Preview
  await expect(page.getByRole('heading', { name: 'e2e-reading' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview', pressed: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveCount(0);
  // the list folds with its button or [, and stays folded
  await page.getByRole('button', { name: 'Hide the report list' }).click();
  await expect(page.locator('.side.bar')).toBeVisible();
  await page.reload();
  await expect(page.locator('.side.bar')).toBeVisible();
  await page.keyboard.press('[');
  await expect(page.getByRole('button', { name: 'Hide the report list' })).toBeVisible();
  // a view picked by hand is kept
  await page.getByRole('button', { name: 'Split' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Split', pressed: true })).toBeVisible();
  await page.getByRole('button', { name: 'Preview' }).click();
});

test('the Runs workspace folds into a thin bar', async ({ page }) => {
  await page.goto('/#/runs');
  await page.getByRole('button', { name: 'Hide the workspace' }).click();
  await expect(page.getByRole('button', { name: 'Show the workspace' })).toBeVisible();
  await page.keyboard.press('[');
  await expect(page.getByRole('button', { name: 'Hide the workspace' })).toBeVisible();
});

test('a text card shows what changed from the step before or from another run', async ({ page }) => {
  await page.goto('/#/media?project=llm-pretrain&mkinds=text');
  const card = page.locator('.grid').first().locator('figure').first();
  await card.getByRole('button', { name: 'Show changes' }).click();
  const diff = card.locator('pre.diff');
  await expect(diff).toHaveAttribute('aria-label', /^Changes from step \d/);
  await expect(diff.locator('.dl.add').first()).toBeVisible();
  await expect(diff.locator('.dl.del').first()).toBeVisible();
  // another run's text at the same step
  const other = card.getByLabel('Compare with');
  const name = (await other.locator('option').nth(1).innerText()).trim();
  await other.selectOption({ index: 1 });
  await expect(diff).toHaveAttribute(
    'aria-label',
    new RegExp(`^Changes from ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · step`),
  );
  await card.getByRole('button', { name: 'Show changes' }).click();
  await expect(card.locator('pre.diff')).toHaveCount(0);
  await expect(card.locator('pre.text')).toBeVisible();
});

test('media page shows logged images', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Esamples%2Faugmented%24');
  await expect(page.locator('figure img').first()).toBeVisible();
  await expect(page.getByText(/^1 of \d+$/)).toBeVisible();
  await page.getByLabel('Filter keys').fill('^nothing-here$');
  await expect(page.getByText('No key matches')).toBeVisible();
});

test('the all-runs PR chart opens large', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Eeval%2Fpr%2F');
  await expect(page.getByText('All runs on one chart').first()).toBeVisible();
  await page.locator('.prhead').first().getByRole('button', { name: 'Open large' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('All runs on one chart')).toBeVisible();
  await expect(dialog.locator('svg polyline').first()).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('the all-runs PR chart downloads as a PNG and goes to a report', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Eeval%2Fpr%2F');
  const head = page.locator('.prhead').first();
  await expect(page.locator('.prall .legend span').first()).toBeVisible();
  const download = page.waitForEvent('download');
  await head.getByRole('button', { name: 'Download as PNG' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^eval_pr_\w+-all-runs\.png$/);
  const png = readFileSync((await file.path())!);
  expect(png.readUInt32BE(16)).toBeGreaterThan(600); // the whole chart, not a stray icon
  await head.getByRole('button', { name: 'Add to a report' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-pr-all');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(/"overlay:\S+@\d+ \S+@\d+/);
  // drawn live in the report, as on the Media page
  await expect(page.locator('.md .pr svg polyline').nth(1)).toBeAttached();
  await expect(page.locator('.md .legend').first()).toContainText('AP');
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const exportedPath = test.info().outputPath('e2e-pr-all.html');
  await (await exported).saveAs(exportedPath);
  const html = readFileSync(exportedPath, 'utf8');
  expect(html).toMatch(/class="nbpr"><svg[^]*<polyline[^]*<polyline/);
  // the exported file shows the nearest threshold on hover, as the viewer does
  const off = await page.context().browser()!.newPage();
  await off.goto('file://' + exportedPath);
  const svg = off.locator('.nbpr svg').first();
  const box = (await svg.boundingBox())!;
  await off.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.08);
  await expect(off.locator('.nbpr .nbtip').first()).toContainText('Threshold');
  await off.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.85); // far from every curve
  await expect(off.locator('.nbpr .nbtip').first()).toBeHidden();
  await off.close();
  await page.getByRole('button', { name: 'Open in Media' }).click();
  await expect(page).toHaveURL(/#\/media.*mfilter=/);
});

test('min/max-step mode shows each run at the min or max of the scalar', async ({ page }) => {
  const url = '/#/media?project=vit-ablations&mmode=best&mmetric=val%2Floss&mfind=%5Esamples%2Faugmented%24';
  await page.goto(url);
  const note = page.locator('.bestnote').first();
  const firstCard = page.locator('.grid').first().locator('> *').first();
  // val/loss reads as a loss, so Min is where it starts, late in training; Max is near the start
  await expect(page.getByRole('button', { name: 'Min', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toContainText(/^Min\s+val\/loss:\s+cutmix-s1\s+0\.7\d*\s+at step (9\d|100)\b/);
  await expect(firstCard).toContainText(/Step (9\d|100)\b/);
  await page.getByRole('button', { name: 'Max', exact: true }).click();
  await expect(note).toContainText(/^Max\s+val\/loss:\s+cutmix-s1\s+0\.9\d*\s+at step [0-5]\b/);
  await expect(firstCard).toContainText(/Step [0-5]\b/);
  // the choice is remembered for this scalar on this page
  await page.goto(url.replace('&mmode=best', '&mmode=latest'));
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Max', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Min', exact: true }).click();
  await expect(firstCard).toContainText(/Step (9\d|100)\b/);
  // links from before Min / Max still work
  await page.goto(url + '&mdir=max');
  await expect(note).toContainText(/^Max\s+val\/loss/);
});

test('runs table shows alerts, collections and editable custom fields', async ({ page }) => {
  await page.goto('/#/runs?project=llm-pretrain&cols=field:verdict');
  await expect(page.getByRole('button', { name: /health alert/ }).first()).toBeVisible();
  await page
    .getByRole('button', { name: /shortlist/ })
    .first()
    .click();
  await expect(page).toHaveURL(/q=collections\+has/);
  await expect(page.locator('.body .row')).toHaveCount(3);
  const cell = page.locator('.body .row').first().locator('.fieldcell button');
  await cell.click();
  const input = page.locator('.fieldcell input');
  await input.fill('e2e-checked');
  await input.press('Enter');
  await page.getByLabel('Run query').fill('verdict = e2e-checked');
  await page.getByLabel('Run query').press('Enter');
  await expect(page.locator('.body .row')).toHaveCount(1);
});

test('sweeps page draws parallel coordinates and filters by brushing', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss&params=optim.lr');
  await expect(page.locator('.pc .axis')).toHaveCount(2);
  const before = await page.locator('.pc path.line:not(.dim)').count();
  expect(before).toBeGreaterThan(10);
  const hit = page.locator('.pc .hit').first();
  const box = (await hit.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.pc path.line.dim').first()).toBeAttached();
  expect(await page.locator('.pc path.line:not(.dim)').count()).toBeLessThan(before);
});

test('sweeps finds a config key past the first 64 values', async ({ page }) => {
  // speech-denoise runs differ only in a generator setting deep in a long config (issue #5)
  const key = 'generator.config.weighted_sir_db.edge.min';
  await page.goto('/#/sweeps?project=speech-denoise');
  await expect(page.locator(`.chip.param[title^="${key} "]`)).toBeVisible();
  await page.goto(`/#/sweeps?project=speech-denoise&params=${key}`);
  await expect(page.locator('.pc .axis')).toHaveCount(2);
});

test('sweeps parameter picker: defaults, search, clear, reset and remove', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss');
  const chips = page.locator('.chip.param');
  await expect(chips.first()).toBeVisible();
  await expect(page.locator('.chip.param[title^="seed "]')).toHaveCount(0); // seeds are not a default
  await page.getByRole('button', { name: /Parameters/ }).click();
  const picker = page.getByRole('dialog', { name: 'Parameters' });
  await picker.getByLabel('Filter parameters').fill('seed');
  await expect(picker.locator('label.row')).toHaveCount(1);
  await picker.locator('label.row').getByRole('checkbox').check();
  await expect(page.locator('.chip.param[title^="seed "]')).toBeVisible();
  await expect(page).toHaveURL(/params=[^&]*seed/);
  await picker.getByRole('button', { name: 'Clear all' }).click();
  await expect(chips).toHaveCount(0);
  await expect(page).toHaveURL(/params=none/);
  await expect(page.locator('.pc .axis')).toHaveCount(1); // only the metric
  await picker.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(chips.first()).toBeVisible();
  await expect(page).not.toHaveURL(/params=/);
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  const n = await chips.count();
  await page.getByRole('button', { name: 'Remove optim.lr' }).click();
  await expect(chips).toHaveCount(n - 1);
});

test('sweeps parameter picker fits a short window', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 500 });
  await page.goto('/#/sweeps?metric=train%2Floss');
  await page.getByRole('button', { name: /Parameters/ }).click();
  const picker = page.getByRole('dialog', { name: 'Parameters' });
  await expect(picker.getByRole('button', { name: 'Reset to defaults' })).toBeInViewport({ ratio: 1 });
});

test('sweeps parameter chips reorder by dragging', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss&params=optim.lr,seed');
  const chips = page.locator('.chip.param');
  await expect(chips).toHaveCount(2);
  await chips.nth(1).dragTo(chips.nth(0));
  await expect(page).toHaveURL(/params=seed(%2C|,)optim.lr/);
});

test('sweeps hide rules are saved for the project', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss');
  await page.getByRole('button', { name: /Parameters/ }).click();
  const picker = page.getByRole('dialog', { name: 'Parameters' });
  const hide = picker.getByLabel('Hide matching keys');
  await hide.fill('!optim.');
  await hide.press('Enter');
  await expect(picker.locator('label.row', { hasText: 'lr' })).toHaveCount(0);
  await picker.getByRole('button', { name: /Show \d+ hidden/ }).click();
  await expect(picker.locator('label.row.hid').first()).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /Parameters/ }).click();
  await expect(picker.getByLabel('Hide matching keys')).toHaveValue('!optim.');
  await picker.getByLabel('Hide matching keys').fill('');
  await picker.getByLabel('Hide matching keys').press('Enter');
  await expect(picker.getByRole('button', { name: /hidden/ })).toHaveCount(0);
});

test('sweeps compares runs by the dataset version they used', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss');
  await page.getByRole('button', { name: /Parameters/ }).click();
  const picker = page.getByRole('dialog', { name: 'Parameters' });
  await picker.getByLabel('Filter parameters').fill('inputs.');
  const row = picker.locator('label.row', { hasText: 'fineweb-edu' });
  await expect(row).toContainText('category · 3 values'); // v1, v2, and none for the prep and eval runs
  await page.keyboard.press('Escape');
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss&params=inputs.fineweb-edu');
  const axis = page.locator('.pc .axis').first();
  await expect(axis.locator('text.tick')).toHaveText([/—$/, /v1$/, /v2$/]); // each tick holds its <title> first
});

test('sweeps shows list values by what differs, with the full value on click', async ({ page }) => {
  await page.goto('/#/sweeps?project=vit-ablations&metric=val%2Facc&params=crop_scale,transforms');
  const ticks = page.locator('.pc .axis').first().locator('text.tick');
  await expect(ticks).toHaveText([/\]\[0\]=0\.08$/, /\]\[0\]=0\.2$/, /\]\[0\]=0\.35$/, /\]\[0\]=1$/]);
  await expect(page.locator('.pc .axis').nth(1).locator('text.tick', { hasText: 'resize, center_crop' })).toHaveCount(
    1,
  );
  await page.getByRole('button', { name: 'Show the full value of [0]=0.08' }).click();
  const panel = page.getByRole('dialog', { name: 'Full value' });
  await expect(panel.locator('pre')).toHaveText(/0\.08,\s+1/);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.best td .cell', { hasText: '[0]=' }).first()).toBeVisible();
});

test('sweeps splits a list into element axes and joins it back', async ({ page }) => {
  await page.goto('/#/sweeps?project=vit-ablations&metric=val%2Facc&params=crop_scale');
  await page.getByRole('button', { name: /Parameters/ }).click();
  const picker = page.getByRole('dialog', { name: 'Parameters' });
  await picker.getByLabel('Filter parameters').fill('crop');
  await picker.getByRole('button', { name: 'Split' }).click();
  await expect(page).toHaveURL(/split=crop_scale/);
  await expect(page.locator('.chip.param[title^="crop_scale[0] "]')).toBeVisible();
  await expect(page.locator('.chip.param[title^="crop_scale "]')).toHaveCount(0);
  await expect(page.locator('.pc .axis').first().locator('.sub')).toHaveText('linear');
  await picker.getByRole('button', { name: 'Join' }).click();
  await expect(page).not.toHaveURL(/split=/);
  await expect(page.locator('.chip.param[title^="crop_scale "]')).toBeVisible();
});

test('timeline shows a bar per run and artifacts show lineage', async ({ page }) => {
  await page.goto('/#/timeline?project=llm-pretrain');
  await expect(page.locator('g.bar').first()).toBeVisible();
  expect(await page.locator('g.bar').count()).toBeGreaterThan(12);
  await expect(page.locator('text.name tspan.rid').first()).toHaveText(/^ [0-9a-z]{6,12}$/);
  await page.goto('/#/artifacts?project=llm-pretrain');
  await expect(page.getByRole('heading', { name: 'fineweb-edu:v2' })).toBeVisible();
  await expect(page.locator('g.node.run')).toHaveCount(8); // prep, the six sweep runs on v2, and eval
  await page.locator('g.node.artifact', { hasText: 'model:v1' }).click();
  await expect(page.getByRole('heading', { name: 'model:v1' })).toBeVisible();
});

test('a shared dataset is a reference used from other projects', async ({ page }) => {
  // vit-ablations lists the datasets project's imagenet-100, which its runs use
  await page.goto('/#/artifacts?project=vit-ablations');
  await expect(page.getByRole('heading', { name: 'imagenet-100:v1' })).toBeVisible();
  await expect(page.locator('.chip', { hasText: 'reference' })).toBeVisible();
  await expect(page.locator('.snippet')).toHaveText('run.use_artifact("datasets/imagenet-100:v1")');
  await expect(page.getByText('Logged outside a run.')).toBeVisible();
  await expect(page.getByText(/References .*shared-data\/imagenet-100; the files are not copied/)).toBeVisible();
  await expect(page.locator('g.node.run')).toHaveCount(8);
});

test('charts can use another scalar as the x axis', async ({ page }) => {
  // on train/loss: Charts opens on a scalar of the newest run, an eval that logs no train/tokens
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  const axis = page.getByRole('group', { name: 'X axis' });
  await axis.getByRole('button', { name: /^X axis scalar/ }).click();
  await page.getByLabel('Filter the scalar list').fill('tokens');
  await page.getByRole('option', { name: 'train/tokens' }).click();
  await expect(page).toHaveURL(/x=metric(:|%3A)train(\/|%2F)tokens/);
  await expect(axis.getByRole('button', { name: 'X axis scalar: train/tokens' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(axis.getByRole('button', { name: 'Step' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.u-over').first()).toBeVisible();
});

test('media page renders Vega-Lite and Plotly figures', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Eeval%2Fper_class%24');
  const vega = page.frameLocator('iframe[sandbox]').first();
  await expect(vega.locator('svg.marks')).toBeVisible({ timeout: 15000 });
  await page.goto('/#/media?project=vit-ablations&mfind=%5Eeval%2Fconfusion%24');
  const plotly = page.frameLocator('iframe[sandbox]').first();
  await expect(plotly.locator('.main-svg').first()).toBeVisible({ timeout: 15000 });
});

test('media page plays audio with the waveform and simple players', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2Fenhanced%24');
  const player = page.frameLocator('iframe[src="./audio.html"]').first();
  await expect(player.locator('#player[data-ready]')).toBeAttached({ timeout: 15000 });
  await expect(player.locator('#player[data-spectrogram]')).toBeAttached({ timeout: 15000 });
  await expect(player.locator('#duration')).toHaveText('0:02.600');
  await page.getByRole('combobox', { name: 'Spectrogram colors' }).selectOption('magma');
  await page.getByRole('combobox', { name: 'Frequency scale' }).selectOption('mel');
  await expect(page).toHaveURL(/cmap=magma/);
  await expect(page).toHaveURL(/fscale=mel/);
  await expect(player.locator('#player[data-spectrogram]')).toBeAttached({ timeout: 15000 });
  // the amplitude axis is on by default, and its switch takes it off without decoding again
  await expect(player.locator('.amp-axis span')).toHaveText(['1', '0', '−1']);
  await page.getByRole('switch', { name: 'Amplitude axis' }).click();
  await expect(page).toHaveURL(/amp=0/);
  await expect(player.locator('.amp-axis')).toHaveCount(0);
  await page.getByRole('switch', { name: 'Amplitude axis' }).click();
  await expect(player.locator('.amp-axis span')).toHaveCount(3);
  await page.getByRole('button', { name: 'simple' }).click();
  await expect(page).toHaveURL(/player=simple/);
  const audio = page.locator('audio').first();
  await expect(audio).toBeVisible();
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.duration)).toBeCloseTo(2.6, 1);
});

test('media page plots waveform figures, with exact values, region lanes, selections and notes @live', async ({
  page,
}) => {
  // at step 0, so the note below is not on the figure the listening report embeds (step 30)
  await page.goto('/#/media?project=speech-denoise&mmode=step&mstep=0&mfind=%5Evad%2Fenhanced%24');
  const fig = page.locator('.nbwf').first();
  const over = fig.locator('.u-over');
  await expect(over).toBeVisible({ timeout: 15000 });
  await expect(fig.locator('.nbwf-time')).toHaveText('0:00.000 / 0:02.600');
  await expect(fig.locator('.nbwf-tracks')).toBeVisible();
  const box = (await over.boundingBox())!;
  // full screen covers the window with a taller plot; its button (or Esc) puts it back
  await fig.getByRole('button', { name: 'Full screen' }).click();
  await expect(fig).toHaveClass(/nbwf-full/);
  await expect.poll(async () => (await over.boundingBox())!.height).toBeGreaterThan(box.height + 100);
  await fig.getByRole('button', { name: 'Exit full screen' }).click();
  await expect(fig).not.toHaveClass(/nbwf-full/);
  await expect.poll(async () => Math.round((await over.boundingBox())!.height)).toBe(Math.round(box.height));
  await over.hover({ position: { x: box.width / 2, y: box.height / 2 } });
  const readout = fig.locator('.nbwf-read');
  await expect(readout).toContainText(/#\d+/);
  await expect(readout).toContainText('audio');
  // the label of each region track at the sample under the pointer
  await expect(readout).toContainText(/target\s*(speech|silence)/);
  await expect(readout).toContainText(/predicted\s*(speech|silence)/);
  // a track whose classes overlap: every class that is on
  await expect(readout).toContainText(/events\s*((blip|speech)(, (blip|speech))?|–)/);

  // dragging across a tenth of the plot selects it, and Zoom in shows just that; the zoom buttons
  // stay where they were (the selection's controls float over the top of the plot)
  const plus = fig.getByRole('button', { name: 'Zoom in', exact: true });
  const plusAt = (await plus.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + 40, { steps: 4 });
  await page.mouse.up();
  await expect(fig.locator('.nbwf-seltext').first()).toContainText(/1\.0\d+ – 1\.\d+ s/);
  expect(await plus.boundingBox()).toEqual(plusAt);
  await fig.getByRole('button', { name: 'Zoom in to the selection' }).click();
  // the middle of the plot is now the middle of 1.04 to 1.3 s, then of the whole clip again
  await over.hover({ position: { x: box.width / 2, y: box.height * 0.7 } });
  await expect(readout).toContainText(/0:01\.1[5-9]/);
  // the demo's live run makes the page fetch its media again every few seconds: the figure keeps its
  // zoom and selection (it is not mounted again for an equal item)
  await fig.evaluate((el) => (el.dataset.kept = 'yes'));
  await page.waitForTimeout(5000);
  await expect(fig).toHaveAttribute('data-kept', 'yes');
  await over.hover({ position: { x: box.width / 2, y: box.height * 0.7 } });
  await expect(readout).toContainText(/0:01\.1[5-9]/);
  await fig.getByRole('button', { name: 'Fit' }).click();
  await over.hover({ position: { x: box.width / 2 + 1, y: box.height * 0.7 } });
  await expect(readout).toContainText(/0:01\.(29|30)/);

  // a note on the selection is saved with the run, and is there after a reload
  await fig.getByRole('button', { name: 'Note', exact: true }).click();
  await fig.getByLabel('Note text').fill('checked by ear');
  await page.keyboard.press('Enter');
  await expect(fig.locator('.nbwf-note', { hasText: 'checked by ear' })).toBeVisible();
  // a click outside the selection clears it
  await expect(fig.locator('.nbwf-sel').first()).toBeVisible();
  await over.click({ position: { x: box.width * 0.9, y: 40 } });
  await expect(fig.locator('.nbwf-sel').first()).toBeHidden();
  await page.reload();
  await expect(page.locator('.nbwf').first().locator('.nbwf-note', { hasText: 'checked by ear' })).toBeVisible({
    timeout: 15000,
  });
});

test('a waveform figure downloads its audio as .wav and its data as a .zip bundle', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mmode=step&mstep=0&mfind=%5Evad%2Fenhanced%24');
  const fig = page.locator('.nbwf').first();
  await expect(fig.locator('.u-over')).toBeVisible({ timeout: 15000 });
  const save = async (item: RegExp) => {
    const download = page.waitForEvent('download');
    await fig.getByRole('button', { name: 'Download' }).click();
    await fig.getByRole('menuitem', { name: item }).click();
    const file = await download;
    const path = test.info().outputPath(file.suggestedFilename());
    await file.saveAs(path);
    return { name: file.suggestedFilename(), path };
  };
  const wav = await save(/^WAV/);
  expect(wav.name).toMatch(/-vad_enhanced-0\.wav$/);
  expect(readFileSync(wav.path).subarray(0, 4).toString()).toBe('RIFF');
  await expect(fig.getByRole('menu')).toBeHidden();

  // the bundle, read back with the Python loader: the same audio, one signal per name, the metadata
  const zip = await save(/^ZIP with signals/);
  expect(zip.name).toMatch(/-vad_enhanced-0\.zip$/);
  const python = process.env.PYTHON ?? '../.venv/bin/python';
  const script = [
    'import json, sys',
    'from nuboard._waveform import read_bundle',
    'audio, rate, signals, meta = read_bundle(sys.argv[1])',
    'print(json.dumps({"rate": rate, "frames": audio.shape[-1], "wav": open(sys.argv[2], "rb").read() == __import__("zipfile").ZipFile(sys.argv[1]).read("audio.wav"), "signals": {k: len(v) for k, v in signals.items()}, "meta": meta}))',
  ].join('\n');
  const out = JSON.parse(execFileSync(python, ['-c', script, zip.path, wav.path]).toString());
  expect(out.wav).toBe(true);
  expect(out.meta.key).toBe('vad/enhanced');
  expect(out.meta.step).toBe(0);
  expect(out.meta.run.project).toBe('speech-denoise');
  expect(out.meta.exported_with).toMatch(/^nuboard \d/);
  expect(out.meta.regions).not.toBeNull();
  expect(Object.keys(out.signals)).toEqual(out.meta.signals.map((s: { name: string }) => s.name));
  for (const n of Object.values(out.signals)) expect(n).toBe(out.frames);
  expect(out.frames).toBe(Math.round(out.rate * 2.6));
});

test('properties: define one from Columns, edit a cell, set it on selected runs', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  await page.getByRole('button', { name: /Columns/ }).click();
  await expect(page.locator('.pop .label').first()).toHaveText('Properties');
  await page.getByRole('button', { name: 'New property…' }).click();
  let dlg = page.getByRole('dialog', { name: 'Add a property' });
  await dlg.getByLabel('Name', { exact: true }).fill('grade');
  await dlg.getByRole('combobox', { name: 'Type' }).selectOption('choice');
  await dlg.getByLabel('Options or unit').fill('A, B, C');
  await dlg.getByRole('button', { name: 'Add property' }).click();
  await expect(page).toHaveURL(/cols=field(:|%3A)grade/);
  // a choice cell is a menu of its options
  await page.getByTitle('Edit grade').first().click();
  await page.locator('.fieldcell select').selectOption('A');
  await expect(page.getByTitle('Edit grade').first()).toHaveText('A');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(1).check();
  await boxes.nth(2).check();
  await page.getByRole('button', { name: 'Properties' }).click();
  dlg = page.getByRole('dialog', { name: 'Set a property on 2 runs' });
  await dlg.getByLabel('Property').fill('grade');
  await dlg.getByRole('button', { name: 'Next' }).click();
  dlg = page.getByRole('dialog', { name: 'Set grade on 2 runs' });
  await dlg.getByRole('button', { name: 'B', exact: true }).click();
  await dlg.getByRole('button', { name: 'Set property' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByTitle('Edit grade').nth(1)).toHaveText('B');
  await expect(page.getByTitle('Edit grade').nth(2)).toHaveText('B');
  // a name that is not defined yet is defined first, with its type
  await page.getByRole('button', { name: 'Properties' }).click();
  await page.getByRole('dialog').getByLabel('Property').fill('epochs_seen');
  await page.getByRole('dialog').getByRole('button', { name: 'Next' }).click();
  dlg = page.getByRole('dialog', { name: 'Add a property' });
  await expect(dlg.getByLabel('Name', { exact: true })).toHaveValue('epochs_seen');
  await dlg.getByRole('combobox', { name: 'Type' }).selectOption('number');
  await dlg.getByRole('button', { name: 'Add property' }).click();
  dlg = page.getByRole('dialog', { name: 'Set epochs_seen on 2 runs' });
  await dlg.getByLabel('epochs_seen').fill('many');
  await dlg.getByRole('button', { name: 'Set property' }).click();
  await expect(page.getByRole('dialog', { name: 'Not saved' })).toContainText('needs a number');
  await page.getByRole('dialog').getByRole('button', { name: 'OK' }).click();
  const defs = (await (await page.request.get('/api/fields?project=vit-ablations')).json()).fields;
  expect(defs.map((d: { name: string }) => d.name)).toEqual(expect.arrayContaining(['grade', 'epochs_seen']));
});

test('tags: edit one run in its details, and many from the selection', async ({ page }) => {
  await page.goto('/#/runs?project=ppo-atari');
  const rows = page.locator('.body .row');
  const first = rows.first();
  const logged = await first.locator('.subline .tagpill').allTextContents();
  expect(logged.length).toBeGreaterThan(0);
  await first.locator('button.name').click();
  await page.getByRole('button', { name: 'Edit tags' }).click();
  await page.getByLabel('Add a tag').fill('best');
  await page.keyboard.press('Enter');
  // a logged tag can be removed too
  await page.getByRole('button', { name: `Remove tag ${logged[0]}` }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  const expected = [...logged.slice(1), 'best'].sort();
  await expect(page.locator('.cmp .runtags .tagpill')).toHaveText(expected);
  await expect(first.locator('.subline .tagpill')).toHaveText(expected);
  // many runs: add one tag and remove another, keeping the rest
  await rows.nth(0).locator('input[type=checkbox]').first().check();
  await rows.nth(1).locator('input[type=checkbox]').first().check();
  await page.getByRole('button', { name: 'Tags', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Tags of 2 runs' });
  await dlg.getByLabel('Add').fill('shortlist');
  await dlg.getByRole('button', { name: 'best', exact: true }).click();
  await dlg.getByRole('button', { name: 'Save tags' }).click();
  await expect(dlg).toBeHidden();
  for (const i of [0, 1]) {
    const tags = await rows.nth(i).locator('.subline .tagpill').allTextContents();
    expect(tags).toContain('shortlist');
    expect(tags).not.toContain('best');
  }
  await page.reload();
  await expect(rows.first().locator('.subline .tagpill')).toHaveText([...logged.slice(1), 'shortlist'].sort());
});

test('chart legend: solo a series, then All and None', async ({ page }) => {
  await page.goto('/#/charts?q=where%20tags%20has%20sweep%20group%20by%20config.optim.lr');
  const chips = page.locator('.legend-chip');
  await expect(chips).toHaveCount(4);
  await chips.nth(1).dblclick();
  await expect(page.locator('.legend-chip.off')).toHaveCount(3);
  await expect(chips.nth(1)).not.toHaveClass(/off/);
  await chips.nth(1).click({ modifiers: ['Alt'] }); // soloing it again brings all back
  await expect(page.locator('.legend-chip.off')).toHaveCount(0);
  await page.getByRole('button', { name: 'None', exact: true }).click();
  await expect(page.locator('.legend-chip.off')).toHaveCount(4);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('.legend-chip.off')).toHaveCount(0);
});

test('charts list only the alerts of runs switched on in the legend', async ({ page }) => {
  // on train/loss: the newest run (an eval) logs only eval scalars, so Charts opens on one of those
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  const strip = page.getByLabel('Health alerts');
  await expect(strip.locator('.alert').filter({ hasText: 'lr3e-3-s2' }).first()).toBeVisible();
  const shown = await strip.locator('.alert').count();
  await page.locator('.legend-chip').filter({ hasText: 'lr3e-3-s2' }).click();
  await expect(strip.locator('.alert').filter({ hasText: 'lr3e-3-s2' })).toHaveCount(0);
  await expect(strip.locator('.alert')).not.toHaveCount(shown);
  const note = strip.getByRole('button', { name: /in hidden runs/ });
  await expect(note).toBeVisible();
  await note.click(); // switches those runs back on
  await expect(page.locator('.legend-chip.off')).toHaveCount(0);
  await expect(strip.locator('.alert')).toHaveCount(shown);
});

test('save view asks in a themed dialog', async ({ page }) => {
  await page.goto('/#/runs');
  await page.getByRole('button', { name: /save (current )?view/i }).click();
  const dlg = page.getByRole('dialog', { name: 'Save the current view' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByLabel('Name')).toHaveValue('my-view');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('media page filters kinds, sets the grid and picks the best step', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations');
  const kinds = page.getByRole('group', { name: 'Kinds of media' });
  await kinds.getByRole('button', { name: /^Images/ }).dblclick();
  await expect(page).toHaveURL(/mkinds=image/);
  await expect(page.locator('section.section')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Columns' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('1');
  await expect(page.locator('section.section figure')).toHaveCount(2);
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.locator('section.section figure')).toHaveCount(2);
  await page.getByRole('button', { name: 'At scalar min/max' }).click();
  await expect(page).toHaveURL(/mmode=best/);
  await expect(page.locator('figure .step').first()).toContainText('Step');
});

test('add a media item to a report, then open and export it', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Esamples');
  await page.getByRole('button', { name: 'Add to a report' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-report');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  await expect(page).toHaveURL(/#\/reports/);
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(/media:.*samples\/augmented@/);
  await expect(page.locator('.preview img').first()).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export as .zip' }).click();
  expect((await download).suggestedFilename()).toBe('e2e-report.zip');
});

test('the demo report renders its embedded figures', async ({ page }) => {
  await page.goto('/#/reports?rview=preview');
  await page.getByRole('button', { name: /Augmentation findings/ }).click();
  await expect(page.locator('.preview img')).toHaveCount(2);
  const plotly = page.frameLocator('.preview iframe[sandbox]').first();
  await expect(plotly.locator('.main-svg').first()).toBeVisible({ timeout: 15000 });
});

test('notes and properties saved by someone else meanwhile are not overwritten silently', async ({ page, request }) => {
  const runs = (await (await request.get('/api/runs?project=vit-ablations')).json()).runs as {
    key: string;
    name: string;
  }[];
  const key = runs.find((r) => r.name === 'mixup-s1')!.key;
  const others = (patch: object) => request.post('/api/runs/annotate', { data: { keys: [key], patch } });
  await others({ notes: 'start', fields: { gpu_hours: 1 } });
  await page.goto('/#/runs?project=vit-ablations');
  await page.getByRole('button', { name: 'mixup-s1', exact: true }).click();

  // notes: someone saves while this tab edits; "Both" keeps their text and mine
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await page.getByRole('button', { name: 'Edit notes' }).click();
  await page.getByLabel('Notes (Markdown)').fill('my notes');
  await others({ notes: 'their notes' });
  await page.getByRole('button', { name: 'Save notes' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('These notes changed since you started editing');
  await expect(dlg).toContainText('their notes');
  await dlg.getByRole('button', { name: 'Continue' }).click(); // Both is preselected
  await expect(page.getByLabel('Notes (Markdown)')).toHaveValue('their notes\n\nmy notes\n');
  await page.getByRole('button', { name: 'Save notes' }).click();
  await expect(page.getByLabel('Notes (Markdown)')).toBeHidden();
  const saved = async () => (await (await request.get(`/api/runs/${key}`)).json()).run;
  expect((await saved()).notes).toBe('their notes\n\nmy notes\n');

  // properties: "Theirs" shows their value, "Mine" saves over it
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  await page.locator('#prop-gpu_hours').fill('2');
  await others({ fields: { gpu_hours: 3 } });
  await page.getByRole('button', { name: 'Save 1 change' }).click();
  await expect(dlg).toContainText('gpu_hours: now 3, yours 2');
  await dlg.getByRole('button', { name: 'Continue' }).click(); // Theirs is preselected
  await expect(page.locator('#prop-gpu_hours')).toHaveValue('3');
  expect((await saved()).fields.gpu_hours).toBe(3);
  await page.locator('#prop-gpu_hours').fill('4');
  await others({ fields: { gpu_hours: 5 } });
  await page.getByRole('button', { name: 'Save 1 change' }).click();
  await dlg.getByRole('button', { name: 'Mine', exact: true }).click();
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  expect((await saved()).fields.gpu_hours).toBe(4);
});

test('a table cell saved by someone else meanwhile asks before overwriting it', async ({ page, request }) => {
  const runs = (await (await request.get('/api/runs?project=vit-ablations')).json()).runs as {
    key: string;
    name: string;
  }[];
  const key = runs.find((r) => r.name === 'randaug-s1')!.key;
  const others = (patch: object) => request.post('/api/runs/annotate', { data: { keys: [key], patch } });
  await others({ fields: { gpu_hours: 1 } });
  await page.goto('/#/runs?project=vit-ablations&cols=field:gpu_hours');
  const row = page.locator('.body .row').filter({ has: page.getByRole('button', { name: 'randaug-s1', exact: true }) });
  await row.getByTitle('Edit gpu_hours').click();
  await row.locator('.fieldcell input').fill('2');
  await others({ fields: { gpu_hours: 3 } });
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('gpu_hours: now 3, yours 2');
  await dlg.getByRole('button', { name: 'Continue' }).click(); // Theirs
  await expect(row.getByTitle('Edit gpu_hours')).toHaveText('3');
  const saved = async () => (await (await request.get(`/api/runs/${key}`)).json()).run.fields.gpu_hours;
  expect(await saved()).toBe(3);
  await row.getByTitle('Edit gpu_hours').click();
  await row.locator('.fieldcell input').fill('4');
  await others({ fields: { gpu_hours: 5 } });
  await page.keyboard.press('Enter');
  await dlg.getByRole('button', { name: 'Mine', exact: true }).click();
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg).toBeHidden();
  await expect.poll(saved).toBe(4);
});

test('run details show Markdown notes and typed properties', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  await page.getByRole('button', { name: 'cutmix-s0', exact: true }).click();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.getByText('Best of the sweep', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  await expect(page.locator('#prop-verdict')).toHaveValue('keep');
  await page.locator('#prop-gpu_hours').fill('7.25');
  // the panel has settled with the edit in it before Save is clicked
  await expect(page.locator('#prop-gpu_hours')).toHaveValue('7.25');
  await expect(page.getByRole('button', { name: 'Save 1 change' })).toBeEnabled();
  await page.getByRole('button', { name: 'Save 1 change' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Add property' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name', { exact: true }).fill('split');
  await dlg.getByRole('combobox', { name: 'Type' }).selectOption('choice');
  await dlg.getByLabel('Options or unit').fill('train, val, test');
  await dlg.getByRole('button', { name: 'Add property' }).click();
  await expect(page.locator('#prop-split')).toBeVisible();
  // values stay inside their type: a choice is a menu, tags are toggled pills, numbers are checked
  await page.locator('#prop-split').selectOption('val');
  const topics = page.getByRole('group', { name: 'topics' });
  await topics.getByRole('button', { name: 'baseline' }).click();
  await expect(topics.getByRole('button', { name: 'baseline' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#prop-gpu_hours').fill('lots');
  await expect(page.getByRole('alert')).toContainText('gpu_hours needs a number');
  await expect(page.getByRole('button', { name: /Save \d change/ })).toBeDisabled();
  await page.locator('#prop-gpu_hours').fill('8');
  await page.getByRole('button', { name: 'Save 3 changes' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  // removing a property removes its definition and its values
  await page.getByRole('button', { name: 'Remove property split' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('#prop-split')).toHaveCount(0);
});

test('the server refuses a value outside a property', async ({ request }) => {
  const runs = (await (await request.get('/api/runs?project=vit-ablations')).json()).runs;
  const res = await request.post('/api/runs/annotate', {
    data: { keys: [runs[0].key], patch: { fields: { verdict: 'maybe' } } },
  });
  expect(res.status()).toBe(400);
  expect(await res.text()).toContain('verdict must be one of');
});

test('all scalars are filtered as every other filter is, old regex links converted, and run tags are pills', async ({
  page,
}) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  const box = page.getByRole('textbox', { name: 'Filter scalars' });
  await box.fill('/^val//');
  await expect(page).toHaveURL(/cfilter=%2F%5Eval%2F%2F/);
  await expect(page.locator('.sect-head .label')).toHaveText(['val']);
  // plain text is plain, as in every other filter: the dot is a dot, and typing is never rewritten
  await box.fill('acc.c');
  await expect(page.getByText('No scalar matches “acc.c”.')).toBeVisible();
  await expect(box).toHaveValue('acc.c');
  // the text survives a reload as typed, whatever characters it has
  await box.fill('acc[0]');
  await page.reload();
  await expect(box).toHaveValue('acc[0]');
  // an old link whose filter was a regex is converted once, and shows the same scalars
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc&cfind=%5Eval%2F');
  await expect(box).toHaveValue('/^val//');
  await expect(page).not.toHaveURL(/cfind=/);
  await expect(page.locator('.sect-head .label')).toHaveText(['val']);
  await expect(page.getByRole('switch', { name: 'Ignore outliers' })).toBeVisible();
  await page.goto('/#/runs?project=vit-ablations');
  await expect(page.locator('.run .tagpill').first()).toBeVisible();
  await expect(page.locator('.config .tagpill')).toHaveCount(0);
  const first = page.locator('.body .row').first();
  const tags = await first.locator('.subline .tagpill').allTextContents();
  await first.locator('button.name').click();
  await expect(page.locator('.cmp .runtags .tagpill')).toHaveText(tags);
});

test('charts grid pages small charts, and the main chart goes full screen', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  await page.getByRole('combobox', { name: 'Chart columns' }).selectOption('3');
  await page.getByRole('combobox', { name: 'Chart rows per page' }).selectOption('1');
  await expect(page).toHaveURL(/ccols=3/);
  const perClass = page.locator('.sect').filter({ hasText: 'per_class' });
  await expect(perClass.locator('.small')).toHaveCount(3);
  await page.getByRole('button', { name: 'Next charts of per_class' }).click();
  await expect(perClass.getByText('2 / 4')).toBeVisible();
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.locator('.focus.full')).toBeVisible();
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await expect(page.locator('.focus.full')).toHaveCount(0);
});

test('add the main chart to a report, where it is drawn live', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  await expect(page.locator('.main canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Add chart to a report' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-charts');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(/files\/e2e-charts-\w+\.png "chart:/);
  await expect(page.locator('.preview .nb-chart canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Open in Charts' }).click();
  await expect(page).toHaveURL(/#\/charts.*metric=val%2Facc/);
});

test('several small charts go to a report together, each drawn live', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc&cfind=%5Etrain%2F');
  await page.getByRole('button', { name: 'Select items' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected charts' });
  await expect(bar).toContainText('Tick charts to add them to a report or download them');
  const boxes = page.locator('.small').getByRole('checkbox');
  await boxes.nth(1).check();
  await boxes.nth(0).check(); // the report keeps the order they were picked in
  await expect(page.locator('.small.picked')).toHaveCount(2);
  await expect(bar).toContainText('2 selected');
  const names = await page.locator('.small .name').allTextContents();
  await bar.getByRole('button', { name: 'Add 2 to report' }).click();
  const dlg = page.getByRole('dialog');
  const report = `e2e-picked-${Date.now().toString(36)}`; // a new report each time
  await dlg.getByLabel('Report').fill(report);
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(bar).toHaveCount(0); // done once they are added
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click();
  const text = await page.getByRole('textbox', { name: 'Report text' }).inputValue();
  const lines = text.split('\n\n').filter((l) => l.includes('"chart:'));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain(`![${names[1]}](files/${report}-`);
  expect(lines[1]).toContain(`![${names[0]}](files/${report}-`);
  await expect(page.locator('.preview .nb-chart canvas')).toHaveCount(2);
});

test('Select all shown on Charts ticks every filtered chart, and Download saves PNGs in a .zip', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc&cfind=%5Etrain%2F&crows=1&ccols=1');
  await expect(page.locator('.sect').filter({ hasText: 'train' })).toBeVisible();
  const n = await page
    .locator('.sect .nchart')
    .evaluateAll((els) => els.reduce((t, el) => t + parseInt(el.textContent ?? '0'), 0));
  expect(n).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Select items' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected charts' });
  // charts on other pages count too
  await bar.getByRole('button', { name: `Select all shown (${n})` }).click();
  await expect(bar).toContainText(`${n} selected`);
  await expect(bar.getByRole('button', { name: /Select all shown/ })).toBeDisabled();
  const download = page.waitForEvent('download');
  await bar.getByRole('button', { name: `Download ${n} as .zip` }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`vit-ablations-charts-${n}.zip`);
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const zip = readFileSync(path);
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  expect(zip.includes('train_loss.png')).toBe(true);
  // Done clears the selection and leaves select mode; the bar has no separate Clear
  await expect(bar.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toBeHidden();
  await expect(page.locator('.small').getByRole('checkbox')).toHaveCount(0);
});

test('the browser tab is titled NuBoard', async ({ page }) => {
  await page.goto('/#/runs');
  await expect(page).toHaveTitle('NuBoard');
});

test('media legend shows and hides runs, and HTML items show their code', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mkinds=html&mrows=0');
  const cards = page.locator('section.section figure');
  await expect(cards).toHaveCount(8);
  await page.getByRole('button', { name: 'None', exact: true }).click();
  await expect(cards).toHaveCount(0);
  await page.locator('.run-chip').first().click();
  await expect(cards).toHaveCount(1);
  await page.locator('.run-chip').nth(1).dblclick();
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(cards).toHaveCount(8);
  await cards.first().getByRole('button', { name: 'Code', exact: true }).click();
  const code = cards.first().getByRole('region', { name: /HTML source/ });
  await expect(code).toContainText('Eval report');
  await expect(code.locator('.ln').nth(2)).toHaveText('3');
});

test('sweeps: grid, full screen, and plots added to a report', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain');
  await page.getByRole('combobox', { name: 'Plot columns' }).selectOption('1');
  await page.getByRole('combobox', { name: 'Plot rows per page' }).selectOption('1');
  await expect(page.locator('.scatter')).toHaveCount(1);
  await page.getByRole('button', { name: 'Next plots' }).click();
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.locator('.panel.full')).toBeVisible();
  await page.getByRole('button', { name: 'Add parallel coordinates to a report' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-sweeps');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.panel.full')).toHaveCount(0); // left full screen for the dialog
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(/"view:sweeps\?/);
  await page.getByRole('button', { name: 'Open in Sweeps' }).click();
  await expect(page).toHaveURL(/#\/sweeps/);
});

test('timeline goes full screen and into a report, which exports as HTML', async ({ page, browser }) => {
  await page.goto('/#/timeline');
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.locator('.panel.full')).toBeVisible();
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await page.getByRole('button', { name: 'Add timeline to a report' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-timeline');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  // saved as an SVG, drawn inline with the Timeline's hover card on every bar
  await expect(page.locator('.preview .nb-view svg').first()).toBeVisible();
  // the widest bar, so no artifact diamond is on top of it
  const widest = async (p: Page, sel: string) =>
    p.evaluate((sel) => {
      const el = [...document.querySelectorAll(sel)].sort(
        (a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width,
      )[0];
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, sel);
  const bar = await widest(page, '.preview .nb-view [data-card] rect');
  await page.mouse.move(bar.x, bar.y);
  const card = page.locator('.preview .nb-view .nb-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Started');
  await expect(card.locator('.head')).not.toBeEmpty();
  await page.mouse.move(1, 1);
  await expect(card).toBeHidden();
  await page.mouse.click(bar.x, bar.y); // opens the run
  await expect(page).toHaveURL(/#\/runs\?.*cmp=/);
  await page.goBack();
  await page.getByRole('button', { name: 'Split' }).click(); // a report with text opens in Preview
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(
    /files\/e2e-timeline-\w+\.svg "view:timeline/,
  );
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('e2e-timeline.html');
  const html = await (await file.createReadStream()).toArray();
  const doc = Buffer.concat(html).toString();
  expect(doc).toMatch(/<div class="nbsvg"><svg[^]*<title>[^<]*Started/);
  // the exported file turns those titles into the same hover cards
  const exported = await browser.newPage();
  await exported.setContent(doc);
  const at = await widest(exported, '.nbsvg [data-card] rect');
  await exported.mouse.move(at.x, at.y);
  await expect(exported.locator('.nbsvg .nbcard')).toBeVisible();
  await expect(exported.locator('.nbsvg .nbcard')).toContainText('Duration');
  await exported.close();
  expect(doc).toContain('class="nbtheme"'); // switchable by default
  expect(doc).toMatch(/<footer>Exported with NuBoard \d+\.\d+\.\d+ from /);
  expect(doc).toContain('rel="icon"');
});

test('Select all shown ticks only what the filter shows, and Download saves it as one .zip', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2F');
  await page.getByRole('button', { name: 'Select items' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected media' });
  await expect(bar).toContainText('Tick items to add them to a report or download them');
  // three keys under audio/, one card per run
  await bar.getByRole('button', { name: /Select all shown \(9\)/ }).click();
  await expect(bar).toContainText('9 selected');
  const download = page.waitForEvent('download');
  await bar.getByRole('button', { name: 'Download 9 as .zip' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('speech-denoise-media-9.zip');
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const zip = readFileSync(path);
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  for (const name of ['-audio_clean-0.wav', '-audio_noisy-0.wav', '-audio_enhanced-'])
    expect(zip.includes(name)).toBe(true);
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toBeHidden();
});

test('a card downloads in each of its formats, such as a table as CSV', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eeval%2Fsamples%24');
  const card = page.locator('figure.cell').first();
  await card.getByRole('button', { name: 'Download', exact: true }).click();
  const menu = card.getByRole('menu', { name: 'Download as' });
  await expect(menu.getByRole('menuitem')).toHaveText(['JSONThe columns and rows', 'CSVFor spreadsheets']);
  const download = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: /^CSV/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-eval_samples-\d+\.csv$/);
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  expect(readFileSync(path, 'utf8').split('\r\n')[0]).toBe('file,noise,snr_in,pesq,si_sdr,stoi,enhanced');
  await expect(menu).toBeHidden();
});

test('several media items go to a report together and export without a network', async ({ page, browser }) => {
  await page.goto('/#/media?project=vit-ablations&mkinds=figure&mcols=2&mrows=1&mfind=confusion%7Cper_class');
  await page.getByRole('button', { name: 'Select items' }).click();
  const boxes = page.getByRole('checkbox');
  await boxes.nth(0).check();
  await boxes.nth(2).check(); // the first card of the next key
  await expect(page.getByRole('toolbar', { name: 'Selected media' })).toContainText('2 selected');
  await page.getByRole('button', { name: 'Add 2 to report' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Report').fill('e2e-figures');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Open report' }).click();
  await page.getByRole('button', { name: 'Split' }).click(); // reports with text open in Preview
  await expect(page.getByRole('textbox', { name: 'Report text' })).toHaveValue(
    /eval\/confusion@.*\n\n.*eval\/per_class@/s,
  );
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  const exp = page.getByRole('dialog');
  await exp.getByRole('button', { name: 'Dark', exact: true }).click();
  await exp.getByLabel('Footer', { exact: true }).fill('Figures for the group meeting');
  await exp.getByRole('switch').click(); // no logo
  await exp.getByRole('button', { name: 'Export', exact: true }).click();
  const path = test.info().outputPath('e2e-figures.html');
  await (await download).saveAs(path);
  const html = (await import('node:fs')).readFileSync(path, 'utf8');
  expect(html).not.toMatch(/<script[^>]+src=/);
  expect(html).toContain('data-theme="dark"');
  expect(html).toContain('<footer>Figures for the group meeting</footer>');
  expect(html).not.toContain('rel="icon"');
  // the file draws both figures with every network request blocked
  const ctx = await browser.newContext({ offline: true });
  await ctx.route(/^https?:/, (r) => r.abort());
  const off = await ctx.newPage();
  await off.goto('file://' + path);
  await expect(off.locator('.nbfig .main-svg').first()).toBeVisible();
  await expect(off.locator('.nbfig svg.marks')).toBeVisible();
  await ctx.close();
});

test('a saved chart is drawn live in the exported HTML and follows its theme', async ({ page, browser }) => {
  await page.goto('/#/reports?rproject=vit-ablations&report=augmentation-findings');
  // in the viewer, hovering the chart shows the values at that step
  const chart = page.locator('.preview .embed .plot').first();
  await expect(chart.locator('canvas').first()).toBeVisible();
  await chart.hover({ position: { x: 300, y: 120 } });
  await chart.hover({ position: { x: 320, y: 130 } });
  await expect(page.getByRole('status', { name: 'Values at the cursor' })).toContainText(/Step [\d,]+/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Switchable', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const path = test.info().outputPath('augmentation-findings.html');
  await (await download).saveAs(path);
  const ctx = await browser.newContext({ offline: true, colorScheme: 'light' });
  await ctx.route(/^https?:/, (r) => r.abort());
  const off = await ctx.newPage();
  await off.goto('file://' + path);
  await expect(off.locator('.nbplot canvas')).toBeVisible();
  // hovering the chart reads out every series at that step, as the Inspector does
  const over = off.locator('.nbplot .u-over').first();
  await over.hover({ position: { x: 200, y: 100 } });
  await expect(off.locator('.nbplot .nbtip').first()).toContainText(/^Step [\d,]+/);
  await over.click({ position: { x: 200, y: 100 } });
  await expect(off.locator('.nbplot .nbtip').first()).toContainText('pinned');
  await expect.poll(() => drawnPixels(off.locator('.nbpoints canvas'))).toBeGreaterThan(500);
  await expect(off.locator('html')).toHaveAttribute('data-theme', 'light');
  await off.getByRole('button', { name: 'Switch between light and dark theme' }).click();
  await expect(off.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(off.locator('.nbplot canvas')).toBeVisible();
  await ctx.close();
});

test('about window and chart points', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  await page.getByRole('button', { name: 'About NuBoard' }).click();
  const about = page.getByRole('dialog', { name: 'NuBoard' });
  await expect(about).toContainText(/Version \d+\.\d+\.\d+/);
  await expect(about).toContainText('MIT License');
  await expect(about.getByRole('link', { name: 'Documentation' })).toBeVisible();
  await about.getByRole('button', { name: 'Close' }).click();
  await expect(about).toBeHidden();
  const chart = page.locator('.main .chart').first();
  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(chart.locator('.nb-dot').first()).toBeVisible();
  await page.getByRole('switch', { name: 'Points' }).click();
  await expect(page).toHaveURL(/dots=0/);
  await expect(chart.locator('.nb-dot')).toHaveCount(0);
});

test('a pinned point stays on its point when the chart zooms', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  const chart = page.locator('.main .chart').first();
  const over = chart.locator('.u-over');
  const box = (await over.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const dot = chart.locator('.nb-dot').first();
  await expect(dot).toBeVisible();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByText('Pinned · click chart to release')).toBeVisible();
  const before = (await dot.boundingBox())!;
  // zoom in around a quarter of the width: the point, right of it, moves further right
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect.poll(async () => ((await dot.boundingBox())?.x ?? before.x) - before.x).toBeGreaterThan(20);
  // and is still there once the data for the new range has loaded
  await expect(page).toHaveURL(/zoom=/);
  await page.waitForTimeout(500);
  await expect(dot).toBeVisible();
});

/**
 * Space pressed while the page itself has the focus scrolls the page, smoothly. Wait until it
 * stops: a click aimed at an element during the scroll lands wherever the scroll has carried it.
 */
async function scrollSettled(page: Page) {
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolve) => {
        const y = window.scrollY;
        setTimeout(() => resolve(window.scrollY === y), 150);
      }),
  );
}

test('Space plays and pauses a waveform figure once clicked, and in full screen', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mmode=step&mstep=0&mfind=%5Evad%2Fenhanced%24');
  const fig = page.locator('.nbwf').first();
  await expect(fig.locator('.u-over')).toBeVisible({ timeout: 15000 });
  await page.keyboard.press(' ');
  await expect(fig).not.toHaveClass(/playing/);
  await scrollSettled(page);
  // a click on the plot sets the playhead and gives the figure the focus: Space plays from there
  await fig.locator('.u-over').click({ position: { x: 40, y: 20 } });
  await page.keyboard.press(' ');
  await expect(fig).toHaveClass(/playing/);
  await page.keyboard.press(' ');
  await expect(fig).not.toHaveClass(/playing/);
  // the focused full screen button is not pressed by Space: the figure stays in full screen
  await fig.getByRole('button', { name: 'Full screen' }).click();
  await page.keyboard.press(' ');
  await expect(fig).toHaveClass(/playing/);
  await expect(fig).toHaveClass(/nbwf-full/);
  await page.keyboard.press('Control+ ');
  await expect(fig).toHaveClass(/playing/);
  await page.keyboard.press(' ');
  await expect(fig).not.toHaveClass(/playing/);
  await page.keyboard.press('Escape');
  await expect(fig).not.toHaveClass(/nbwf-full/);
});

test('Alt-drag on the spectrogram plays only a frequency band, shared by the players of a key', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2Fenhanced%24');
  const frames = page.frameLocator('iframe[src="./audio.html"]');
  const player = frames.first();
  const other = frames.nth(1);
  await expect(player.locator('#player[data-spectrogram]')).toBeAttached({ timeout: 15000 });
  await expect(other.locator('#player[data-ready]')).toBeAttached({ timeout: 15000 });
  await scrollSettled(page);
  let spec = (await player.locator('[part="spectrogram"]').boundingBox())!;
  // a box from 20% to 50% of the width, between 30% and 70% of the height
  await page.keyboard.down('Alt');
  await page.mouse.move(spec.x + spec.width * 0.2, spec.y + spec.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(spec.x + spec.width * 0.5, spec.y + spec.height * 0.7, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const band = player.locator('#band');
  await expect(band).toBeVisible();
  // it sets only the band: no time is selected
  await expect(player.locator('#selection')).toBeHidden();
  const lo = Number(
    await player
      .locator('#band-lo')
      .inputValue()
      .then((v) => v.replace('k', 'e3')),
  );
  const hi = Number(
    await player
      .locator('#band-hi')
      .inputValue()
      .then((v) => v.replace('k', 'e3')),
  );
  expect(lo).toBeGreaterThan(0);
  expect(hi).toBeGreaterThan(lo);
  // the other run's player of the same key plays through the same band
  await expect(other.locator('#band')).toBeVisible();
  await expect(other.locator('#band-hi')).toHaveValue(await player.locator('#band-hi').inputValue());
  // typed edges refine it; an edge typed past the other swaps them
  await player.locator('#band-lo').fill('300');
  await player.locator('#band-lo').press('Enter');
  await player.locator('#band-hi').fill('2,5 kHz');
  await player.locator('#band-hi').press('Enter');
  await expect(player.locator('#player')).toHaveAttribute('data-band', '300-2500');
  await expect(other.locator('#player')).toHaveAttribute('data-band', '300-2500');
  await player.locator('#band-lo').fill('4k');
  await player.locator('#band-lo').press('Enter');
  await expect(player.locator('#player')).toHaveAttribute('data-band', '2500-4000');
  // something unreadable puts the field back
  await player.locator('#band-hi').fill('loud');
  await player.locator('#band-hi').press('Enter');
  await expect(player.locator('#band-hi')).toHaveValue('4.00k');
  // the toggle plays every frequency while keeping the band, and plays with it on
  await player.locator('#band-toggle').click();
  await expect(player.locator('#player')).toHaveAttribute('data-band', '2500-4000 off');
  await player.locator('#play').click();
  await expect(player.locator('#player')).toHaveClass(/playing/);
  await player.locator('#band-toggle').click();
  await expect(player.locator('#player')).toHaveAttribute('data-band', '2500-4000');
  await player.locator('#play').click();
  // × clears it, in every player of the key
  await player.locator('#band-clear').click();
  await expect(band).toBeHidden();
  await expect(other.locator('#band')).toBeHidden();
  // a plain drag selects time only
  spec = (await player.locator('[part="spectrogram"]').boundingBox())!;
  await page.mouse.move(spec.x + spec.width * 0.2, spec.y + spec.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(spec.x + spec.width * 0.5, spec.y + spec.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await expect(player.locator('#selection')).toBeVisible();
  await expect(band).toBeHidden();
  // a drag straight down inside the selection sets a band, leaving the selection as it was
  const selected = await player.locator('#selection-text').textContent();
  await page.keyboard.down('Alt');
  await page.mouse.move(spec.x + spec.width * 0.35, spec.y + spec.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(spec.x + spec.width * 0.35, spec.y + spec.height * 0.6, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(band).toBeVisible();
  await expect(player.locator('#selection-text')).toHaveText(selected!);
  // Play shows that it plays the selection, and that it loops it with Loop on
  await expect(player.locator('#player')).toHaveAttribute('data-plays', 'selection');
  await player.locator('#loop').click();
  await expect(player.locator('#player')).toHaveAttribute('data-plays', 'loop');
  await player.locator('#loop').click();
  // a click outside the selection clears it, and the band stays
  await page.mouse.click(spec.x + spec.width * 0.8, spec.y + spec.height * 0.9);
  await expect(player.locator('#selection')).toBeHidden();
  await expect(band).toBeVisible();
  // the band's top edge can be dragged; the band follows in every player of the key
  const before = (await player.locator('#player').getAttribute('data-band'))!.split('-').map(Number);
  const at = (await player.locator('[part="spectrogram"]').boundingBox())!;
  let grabY = -1;
  for (let y = Math.ceil(at.y); y < at.y + at.height && grabY < 0; y++) {
    await page.mouse.move(at.x + at.width * 0.8, y);
    const cursor = await player.locator('#waveform').evaluate((w) => w.style.cursor);
    if (cursor === 'ns-resize') grabY = y;
  }
  expect(grabY).toBeGreaterThan(0);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width * 0.8, grabY - 25, { steps: 5 });
  await page.mouse.up();
  const after = (await player.locator('#player').getAttribute('data-band'))!.split('-').map(Number);
  expect(after[0]).toBe(before[0]);
  expect(after[1]).toBeGreaterThan(before[1]);
  await expect(other.locator('#player')).toHaveAttribute('data-band', `${after[0]}-${after[1]}`);
  // the band button lets a plain drag pick a band, and B turns it off again
  await player.locator('#band-clear').click();
  await player.locator('#band-mode').click();
  await expect(player.locator('#band-mode')).toHaveAttribute('aria-pressed', 'true');
  const now = (await player.locator('[part="spectrogram"]').boundingBox())!;
  await page.mouse.move(now.x + now.width * 0.6, now.y + now.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(now.x + now.width * 0.6, now.y + now.height * 0.6, { steps: 6 });
  await page.mouse.up();
  await expect(band).toBeVisible();
  await page.keyboard.press('b');
  await expect(player.locator('#band-mode')).toHaveAttribute('aria-pressed', 'false');
});

test('Space plays and pauses the audio player once clicked, and in full screen', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2Fenhanced%24');
  const player = page.frameLocator('iframe[src="./audio.html"]').first();
  const root = player.locator('#player');
  await expect(player.locator('#player[data-ready]')).toBeAttached({ timeout: 15000 });
  // the page has the focus: Space is the page's
  await page.keyboard.press(' ');
  await expect(root).not.toHaveClass(/playing/);
  await scrollSettled(page);
  // a click on the waveform gives the player the focus: Space plays and pauses
  await player.locator('#waveform').click({ position: { x: 40, y: 30 } });
  await page.keyboard.press(' ');
  await expect(root).toHaveClass(/playing/);
  await page.keyboard.press(' ');
  await expect(root).not.toHaveClass(/playing/);
  await player.locator('#fullscreen').click();
  await expect(root).toHaveClass(/fullscreen/);
  await page.keyboard.press(' ');
  await expect(root).toHaveClass(/playing/);
  await expect(root).toHaveClass(/fullscreen/);
  await page.keyboard.press(' ');
  await expect(root).not.toHaveClass(/playing/);
  // typing a note in full screen types the space
  const box = (await player.locator('#waveform').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + 30, { steps: 8 });
  await page.mouse.up();
  await player.getByRole('button', { name: 'Note', exact: true }).click();
  await player.locator('#note-text').pressSequentially('a b');
  await expect(player.locator('#note-text')).toHaveValue('a b');
  await expect(root).not.toHaveClass(/playing/);
  await player.locator('#note-text').press('Escape');
  await page.keyboard.press('Escape');
  await expect(root).not.toHaveClass(/fullscreen/);
});

test('notes on a section of audio are saved, edited and deleted', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2Fenhanced%24');
  const frame = page.locator('iframe[src="./audio.html"]').first();
  const player = page.frameLocator('iframe[src="./audio.html"]').first();
  await expect(player.locator('#player[data-ready]')).toBeAttached({ timeout: 15000 });
  const box = (await player.locator('#waveform').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + 30, { steps: 8 });
  await page.mouse.up();
  await player.getByRole('button', { name: 'Note', exact: true }).click();
  await player.locator('#note-text').fill('hiss here');
  await player.locator('#note-text').press('Enter');
  await expect(player.locator('.note-chip', { hasText: 'hiss here' })).toBeVisible();
  await expect(player.getByRole('button', { name: 'Edit note' })).toBeVisible();

  // kept in the run's annotations and shown again after a reload
  await page.reload();
  await expect(frame).toBeVisible();
  const mine = player.locator('.note-chip', { hasText: 'hiss here' });
  await expect(mine).toBeVisible({ timeout: 15000 });
  await mine.click();
  await player.getByRole('button', { name: 'Edit note' }).click();
  await expect(player.locator('#note-text')).toHaveValue('hiss here');
  await player.locator('#note-text').fill('hum');
  await player.locator('#note-text').press('Enter');
  await expect(player.locator('.note-chip', { hasText: 'hum' })).toBeVisible();
  await player.getByRole('button', { name: 'Edit note' }).click();
  await player.getByRole('button', { name: 'Delete' }).click();
  await expect(player.locator('.note-chip', { hasText: 'hum' })).toHaveCount(0);
});

/** How many pixels of a canvas differ from its top-left (background) pixel. */
async function drawnPixels(canvas: import('@playwright/test').Locator): Promise<number> {
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const d = new Uint32Array(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.buffer);
    return d.reduce((n, v) => n + (v !== d[0] ? 1 : 0), 0);
  });
}

test('point clouds are drawn and can be rotated', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=embeddings');
  await expect(page.getByRole('button', { name: 'Point clouds 1' })).toBeVisible();
  const canvas = page.getByLabel('cutmix-s0 eval/embeddings');
  await expect(canvas).toBeVisible();
  await expect.poll(() => drawnPixels(canvas)).toBeGreaterThan(1000);
  const before = await canvas.screenshot();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Buffer.compare(before, await canvas.screenshot())).not.toBe(0);
  await expect(page.getByText('3,000 points').first()).toBeVisible();
  // the demo logs axis names, so the axes start shown and can be hidden
  const axes = page.locator('.points').filter({ has: canvas }).getByRole('button', { name: 'axes' });
  await expect(axes).toHaveAttribute('aria-pressed', 'true');
  const withAxes = await canvas.screenshot();
  await axes.click();
  await expect(axes).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => Buffer.compare(withAxes, await canvas.screenshot())).not.toBe(0);
});

test('distributions overlay every run, compare steps and show quantiles over steps', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=logit_margin');
  const all = page.getByRole('img', { name: /Distributions of eval\/logit_margin for all runs/ });
  await expect(all.locator('path')).toHaveCount(8);
  await expect(page.getByText(/^cutmix-s0 · step 100 Mean -?\d/)).toBeVisible();
  // a card draws its step filled and the step before it dashed
  const card = page.getByRole('img', { name: 'Distribution of cutmix-s0 eval/logit_margin at step 100' });
  await expect(card.locator('path[stroke-dasharray]')).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
  await expect(page.getByText(/^Step 100: .+ to .+ · [\d,]+ \(\d+\.\d%\)$/)).toBeVisible();
  await page.locator('.hv').filter({ has: card }).getByRole('button', { name: 'over steps' }).click();
  const bands = page.getByRole('img', { name: 'Distribution of cutmix-s0 eval/logit_margin over steps' });
  await expect(bands.locator('polygon')).toHaveCount(3);
  await bands.hover();
  await expect(page.getByText(/^Median -?\d/)).toBeVisible();
});

test('PR curves overlay every run and show counts on hover', async ({ page }) => {
  await page.goto('/#/media?project=vit-ablations&mfind=%5Eeval%2Fpr%2Fcat%24');
  const all = page.getByRole('img', { name: /Precision-recall curves of eval\/pr\/cat for all runs/ });
  await expect(all.locator('polyline')).toHaveCount(8);
  await expect(page.getByText(/cutmix-s0 · step 100 AP 0\.\d{3}/)).toBeVisible();
  // hover the middle point of one curve
  const [x, y] = await all
    .locator('polyline')
    .first()
    .evaluate((el: SVGPolylineElement) => {
      const pts = el.points;
      const p = pts.getItem(Math.floor(pts.numberOfItems / 2));
      const m = el.getScreenCTM()!;
      return [p.x * m.a + m.e, p.y * m.d + m.f];
    });
  await page.mouse.move(x, y);
  await expect(page.getByText(/^Threshold 0\.\d{3}$/)).toBeVisible();
  await expect(page.getByText(/^TP \d+ · FP \d+ · TN \d+ · FN \d+$/)).toBeVisible();
});

test('tables compare steps, sort, filter and open a row', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=eval%2Fsamples');
  await expect(page.getByRole('button', { name: 'Tables 1' })).toBeVisible();
  const card = page.locator('.tv').first();
  await expect(card.getByText(/^40 of 40 rows$/)).toBeVisible();
  await expect(card.getByText(/Since step 20/)).toBeVisible();
  await card.getByRole('button', { name: /^pesq/ }).click();
  await expect(card.locator('th[aria-sort="ascending"]')).toHaveText(/pesq/);
  await expect(card.locator('td.heat[style*="color-mix"]').first()).toBeVisible();
  // changes show as up and down until a column gets a direction; then they are colored green or orange
  await expect(
    card
      .locator('td.heat .d')
      .filter({ hasText: /^[▲▼] / })
      .first(),
  ).toBeVisible();
  await expect(card.locator('td.heat[style*="--s4"], td.heat[style*="--s5"]')).toHaveCount(0);
  await expect(card.getByText(/went up/)).toBeVisible();
  const direction = card.getByRole('button', { name: 'Direction of pesq: none' });
  await direction.click();
  await expect(card.getByRole('button', { name: 'Direction of pesq: max' })).toHaveText('↑');
  await expect(card.locator('td.heat[style*="--s4"]').first()).toBeVisible();
  await expect(card.getByText(/improved/)).toBeVisible();
  // a view's own choice until saved for everyone; Reset drops it
  await expect(card.getByText('Directions changed')).toBeVisible();
  await card.getByRole('button', { name: 'Reset' }).click();
  await expect(card.getByRole('button', { name: 'Direction of pesq: none' })).toBeVisible();
  await card.getByRole('button', { name: 'Direction of pesq: none' }).click();
  await card.getByRole('button', { name: 'Save for everyone' }).click();
  await expect(card.getByText('Directions changed')).toHaveCount(0);
  await page.reload();
  await expect(card.getByRole('button', { name: 'Direction of pesq: max' })).toBeVisible();
  await card.getByRole('button', { name: /^pesq/ }).click(); // sorting is not kept by a reload
  await expect(card.locator('th[aria-sort="ascending"]')).toHaveText(/pesq/);
  await card.getByRole('button', { name: 'Direction of pesq: max' }).click();
  await expect(card.getByRole('button', { name: 'Direction of pesq: min' })).toHaveText('↓');
  await card.getByRole('button', { name: 'Direction of pesq: min' }).click();
  await card.getByRole('button', { name: 'Save for everyone' }).click();
  await expect(card.getByRole('button', { name: 'Direction of pesq: none' })).toBeVisible();
  await expect(card.getByText('Directions changed')).toHaveCount(0);
  await card.getByLabel('Filter rows').fill('noise = babble and snr_in < 0');
  await expect(card.getByText(/^\d of 40 rows$/)).toBeVisible();
  await card.getByLabel('Filter rows').fill('nope < 1');
  await expect(card.getByText('no column named nope')).toBeVisible();
  await card.getByLabel('Filter rows').fill('');
  // the worst file carries its audio: opening the row shows its history and the player
  await card.locator('tbody tr').first().click();
  await expect(card.locator('.detail tr.now')).toBeVisible();
  await expect(card.locator('.detail iframe[src="./audio.html"]')).toBeVisible();
});

test('a report with a table and audio notes exports them, with either audio player', async ({ page, browser }) => {
  await page.goto('/#/reports?rproject=speech-denoise&report=listening-notes');
  const exportAs = async (player: 'Waveform' | 'Simple', name: string) => {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export as HTML' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: player, exact: true }).click();
    await dlg.getByRole('button', { name: 'Export', exact: true }).click();
    const path = test.info().outputPath(name);
    await (await download).saveAs(path);
    return path;
  };
  const ctx = await browser.newContext({ offline: true });
  await ctx.route(/^https?:/, (r) => r.abort());
  const off = await ctx.newPage();

  // the waveform player, drawn offline, with the notes on its lane and listed below
  await off.goto('file://' + (await exportAs('Waveform', 'listening-notes.html')));
  await expect(off.locator('.nbtable tbody tr')).toHaveCount(40);
  await expect(off.getByText('Colors show the change since step 20.')).toBeVisible();
  const player = off.frameLocator('.nbwave iframe').first();
  await expect(player.locator('#waveform canvas').first()).toBeVisible();
  await expect(player.locator('#notes-lane')).toBeVisible();
  await expect
    .poll(async () => (await off.locator('.nbwave iframe').first().boundingBox())!.height)
    .toBeGreaterThan(200);
  await expect(off.locator('.nbnotes li')).toHaveCount(3);
  // the waveform figure: its plot, drawn offline, with the values under the pointer, and its audio
  const wave = off.locator('.nbwavefig .u-over').first();
  await expect(wave).toBeVisible();
  const wbox = (await wave.boundingBox())!;
  await wave.hover({ position: { x: wbox.width / 2, y: 20 } });
  await expect(off.locator('.nbwf-read')).toContainText(/#\d+\s*audio -?[\d.]+\s*speech [\d.e-]+/);
  await expect
    .poll(() => off.locator('.nbwavefig audio').evaluate((a: HTMLAudioElement) => a.duration))
    .toBeCloseTo(2.6, 1);
  await expect(off.locator('audio')).toHaveCount(1);
  // the same controls as in the viewer, its region lanes and its note (read-only)
  await expect(off.locator('.nbwavefig .nbwf-overview')).toBeVisible();
  await expect(off.locator('.nbwavefig .nbwf-tracks')).toBeVisible();
  await expect(off.locator('.nbwavefig .nbwf-note')).toHaveText('pause: stays below 0.01');
  await expect(off.locator('.nbwavefig').getByRole('button', { name: 'Note', exact: true })).toHaveCount(0);
  await expect(off.locator('.nbwavefig .nbwf-time')).toHaveText('0:00.000 / 0:02.600');
  await off.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await wave.hover({ position: { x: wbox.width / 2, y: 20 } });
  await expect(off.locator('.nbwf-read')).toContainText(/0:01\.3\d{2}/);
  await off.getByRole('button', { name: 'Fit' }).click();
  // the Download menu works offline too: the data bundle carries the figure's note
  const bundle = off.waitForEvent('download');
  await off.locator('.nbwavefig').getByRole('button', { name: 'Download' }).click();
  await off
    .locator('.nbwavefig')
    .getByRole('menuitem', { name: /^ZIP with signals/ })
    .click();
  const zipPath = test.info().outputPath('exported-bundle.zip');
  await (await bundle).saveAs(zipPath);
  const zipped = readFileSync(zipPath);
  expect(zipped.subarray(0, 2).toString()).toBe('PK');
  expect(zipped.toString('latin1')).toContain('pause: stays below 0.01');
  // full screen, as the audio player has: the figure covers the window and its plot grows
  await off.locator('.nbwavefig').getByRole('button', { name: 'Full screen' }).click();
  await expect(off.locator('.nbwavefig .nbwf-full')).toBeVisible();
  await expect.poll(async () => (await wave.boundingBox())!.height).toBeGreaterThan(wbox.height + 100);
  await off.keyboard.press('Escape');
  await expect(off.locator('.nbwavefig .nbwf-full')).toHaveCount(0);
  await expect.poll(async () => Math.round((await wave.boundingBox())!.height)).toBe(Math.round(wbox.height));

  // the browser's player, whose notes play their section
  await off.goto('file://' + (await exportAs('Simple', 'listening-notes-simple.html')));
  await expect(off.locator('.nbwave')).toHaveCount(0);
  await expect(off.locator('.nbnote')).toHaveCount(2);
  await expect(off.getByText('tonal blip (musical noise)')).toBeVisible();
  await ctx.close();
});

test('the Columns menu is not clipped by a short runs table', async ({ page }) => {
  await page.setViewportSize({ width: 1520, height: 760 });
  await page.goto('/#/runs?project=speech-denoise');
  await expect(page.locator('.body .row')).toHaveCount(3);
  await page.getByRole('button', { name: /Columns/ }).click();
  const menu = page.getByRole('dialog', { name: 'Columns' });
  const table = (await page.locator('.panel').first().boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(table.y + table.height + 50);
  // the part of the menu below the table is drawn on top, not cut off by the table's edge
  const shown = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.bottom - 12);
    return !!hit && el.contains(hit);
  });
  expect(shown).toBe(true);
});

test('videos play frame by frame and step through with the slider', async ({ page }) => {
  await page.goto('/#/media?project=ppo-atari&mfind=rollout');
  await expect(page.getByRole('button', { name: 'Video 1' })).toBeVisible();
  const canvas = page.getByLabel('pong-s0 rollout/episode');
  await expect(canvas).toBeVisible();
  await expect.poll(() => drawnPixels(canvas)).toBeGreaterThan(50); // ball, paddle and net on the field
  const card = page.locator('.vid').filter({ has: canvas });
  const counter = card.getByText(/\/48 · 15 fps/);
  const first = await counter.textContent();
  await expect.poll(() => counter.textContent()).not.toBe(first); // it plays
  await card.getByRole('button', { name: 'Pause' }).click();
  await card.getByLabel('Frame').fill('9');
  await expect(card.getByText('10/48 · 15 fps')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Play' })).toBeVisible();
});

test('run details show the console output as a terminal would', async ({ page }) => {
  await page.goto('/#/runs?project=llm-pretrain');
  await page.locator('button.name', { hasText: /^lr3e-3-s2$/ }).click();
  await page.getByRole('button', { name: 'Console', exact: true }).click();
  const log = page.locator('pre.term');
  await expect(log).toContainText('FloatingPointError: loss is NaN at step 18420');
  await expect(log).toContainText('tokenizing shards: 100%|##########| 64/64');
  await expect(log).not.toContainText('tokenizing shards:  20%'); // \r redrew the line
  await expect(log).not.toContainText('[33m'); // color codes drawn, not shown
  await expect(log.locator('span[style*="--ansi-3"]')).toContainText('UserWarning: flash-attention not found');
  await page.getByRole('switch', { name: 'Raw' }).click();
  await expect(log).toContainText('␛[33mUserWarning');
});

test('a saved view is deleted after confirming', async ({ page }) => {
  await page.goto('/#/runs?project=ppo-atari');
  await page.getByRole('button', { name: 'Save current view…' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('to-delete');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('button', { name: 'views/to-delete.json' });
  await expect(row).toBeVisible();
  const del = page.getByRole('button', { name: 'Delete view to-delete.json' });
  await row.hover();
  await del.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Delete the saved view "to-delete"?');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(row).toBeVisible(); // cancelling keeps it
  await row.hover();
  await del.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(row).toBeHidden();
});

test('run table cells are never cut off, and the Columns menu is searchable', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/#/runs');
  await expect(page.locator('.body .row').first()).toBeVisible();
  // a table wider than the window scrolls sideways instead of clipping its cells
  const table = page.locator('.table');
  expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const clipped = await page
    .locator('.body .config, .body .name, .body .path')
    .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
  expect(clipped).toBe(0);
  await table.evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await expect(page.locator('.head').getByText('Notes')).toBeInViewport();

  await page.getByRole('button', { name: /Columns/ }).click();
  const menu = page.getByRole('dialog', { name: 'Columns' });
  const all = await menu.locator('.opt').count();
  await page.keyboard.type('loss');
  await expect(menu.getByText(/ of \d+ match/)).toBeVisible();
  const found = await menu.locator('.opt').count();
  expect(found).toBeGreaterThan(0);
  expect(found).toBeLessThan(all);
  for (const t of await menu.locator('.opt .mono').allTextContents()) expect(t).toContain('loss');
});

test('any scalar can be picked for the main chart, and sections fold', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations');
  await page.getByRole('button', { name: /^Chart scalar: / }).click();
  await page.keyboard.type('per_class');
  const options = page.getByRole('listbox', { name: 'Scalars' }).getByRole('option');
  await expect(options.first()).toContainText('per_class');
  const name = (await options.first().textContent())!;
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`metric=${encodeURIComponent(name)}`));
  await expect(page.getByRole('dialog', { name: 'Pick a scalar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Chart scalar: / })).toHaveText(name);

  // the arrows step to the neighbouring scalars, and the counter follows
  const count = page.locator('.focus .count');
  const at = Number((await count.textContent())!.split(' / ')[0]);
  await page.getByRole('button', { name: 'Next scalar' }).click();
  await expect(page).not.toHaveURL(new RegExp(`metric=${encodeURIComponent(name)}(&|$)`));
  await expect(count).toHaveText(new RegExp(`^${at + 1} / \\d+$`));
  await page.getByRole('button', { name: 'Previous scalar' }).click();
  await expect(page).toHaveURL(new RegExp(`metric=${encodeURIComponent(name)}`));
  await expect(count).toHaveText(new RegExp(`^${at} / \\d+$`));

  const sect = page.locator('.sect').filter({ hasText: 'per_class' });
  const fold = sect.locator('.fold');
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(sect.locator('.small')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.sect').filter({ hasText: 'per_class' }).locator('.fold')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('the Files tab lists run files and diffs a text file between two runs', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(2).check();
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  const tree = page.getByRole('tree', { name: 'Run files' });
  await expect(tree.getByRole('treeitem', { name: /^files\// })).toBeVisible();
  await tree.getByRole('treeitem', { name: /config\.yaml/ }).click();
  await expect(page).toHaveURL(/file=files(%2F|\/)config\.yaml/);
  await expect(page.locator('.files .diff .line.del').first()).toBeVisible();
});

test('files are pinned as tabs for every run of the project, by path or by pattern', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(2).check();
  await page.getByRole('button', { name: 'Compare' }).click();
  const tabs = page.locator('.tabs .tab');
  // a tab past the fifth is in the ⋮ menu
  const openTab = async (text: string) => {
    const tab = tabs.filter({ hasText: text });
    if (await tab.count()) return tab.click();
    await page.getByRole('button', { name: 'More tabs' }).click();
    await page.getByRole('menuitem', { name: text }).click();
  };
  await expect(tabs.filter({ hasText: 'config.yaml' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Files', exact: true }).click();

  const row = page.getByRole('treeitem', { name: /config\.yaml/ });
  await row.hover();
  await row.getByRole('button', { name: 'Pin files/config.yaml' }).click();
  await tabs.filter({ hasText: 'config.yaml' }).click();
  await expect(page).toHaveURL(/tab=pin(%3A|:)files/);
  await expect(page.locator('.files .diff .line.del').first()).toBeVisible();
  await expect(page.getByRole('tree', { name: 'Run files' })).toHaveCount(0);

  // shared through the project folder: a fresh page shows the same pin on another run; one
  // run has more than five tabs, so the pin is in the ⋮ menu until opened
  await page.goto('/#/runs?project=vit-ablations');
  await page.locator('.body .row .name').nth(1).click();
  await page.getByRole('button', { name: 'More tabs' }).click();
  await page.getByRole('menuitem', { name: /config\.yaml/ }).click();
  await expect(tabs.filter({ hasText: 'config.yaml' })).toBeVisible();
  await expect(page).toHaveURL(/tab=pin(%3A|:)files/);

  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByLabel('Filter files').fill('files/*.yaml');
  await page.getByRole('button', { name: 'Pin pattern' }).click();
  await openTab('*.yaml');
  await expect(page.locator('.files .file')).toContainText(':');

  for (const pin of ['files/*.yaml', 'files/config.yaml']) {
    await openTab(pin.split('/')[1]);
    await page.getByRole('button', { name: 'Unpin' }).first().click();
  }
  await expect(tabs.filter({ hasText: 'yaml' })).toHaveCount(0);
});

test('a scalar logged with low and high is drawn with its band', async ({ page }) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=eval%2Floss');
  const row = page.locator('.irow').first();
  await expect(row).toContainText(/\d to \d/);
  await page.getByRole('button', { name: /^Chart scalar: / }).click();
  await page.keyboard.type('eval/loss');
  const options = page.getByRole('listbox', { name: 'Scalars' }).getByRole('option');
  await expect(options).toHaveCount(1);
});

test('the Ranges switch hides the bands around the curves', async ({ page }) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=eval%2Floss');
  const row = page.locator('.irow').first();
  await expect(row).toContainText(/\d to \d/);
  await page.getByRole('switch', { name: 'Ranges' }).click();
  await expect(page).toHaveURL(/bands=0/);
  await expect(page.getByRole('switch', { name: 'Ranges' })).toHaveAttribute('aria-checked', 'false');
  await expect(row).toContainText(/\d to \d/); // the inspector still lists the range
  await page.getByRole('switch', { name: 'Ranges' }).click();
  await expect(page).not.toHaveURL(/bands=0/);
});

test('Ctrl + wheel zooms the focus chart and double-click resets it', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  const over = page.locator('.focus .u-over').first();
  await expect(over).toBeVisible();
  const box = (await over.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect(page).toHaveURL(/zoom=[\d.e+-]+(~|%7E)[\d.e+-]+/);
  await page.mouse.wheel(0, 0); // plain wheel scrolls the page, it does not zoom
  await over.dblclick();
  await expect(page).not.toHaveURL(/zoom=/);
});

test('Shift + drag pans a chart, and the inspector leaves out hidden series', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  const over = page.locator('.focus .u-over').first();
  await expect(over).toBeVisible();
  const chips = page.locator('.legend-chip');
  await chips.first().dblclick(); // solo the first series
  await page.mouse.move(5, 5);
  await expect(page.locator('.irow:not(.base)')).toHaveCount(1);
  const box = (await over.boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page).toHaveURL(/zoom=/);
  await page.mouse.move(5, 5);
  await expect(page.locator('.irow:not(.base)')).toHaveCount(1);
});

test('the timeline zooms with presets, steps back and forth, and with Ctrl + wheel', async ({ page }) => {
  await page.goto('/#/timeline?project=llm-pretrain');
  await expect(page.locator('.wrap svg')).toBeVisible();
  const span = () => {
    const m = decodeURIComponent(page.url()).match(/tz=(\d+)~(\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  await page.getByRole('button', { name: 'Day', exact: true }).click();
  await expect.poll(() => span()?.[1]! - span()?.[0]!).toBe(86400);
  const day = span()!;
  await page.getByRole('button', { name: 'Back one window' }).click();
  await expect.poll(() => span()?.[0]).toBe(day[0] - 86400);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page).not.toHaveURL(/tz=/);
  const box = (await page.locator('.wrap svg').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect(page).toHaveURL(/tz=/);
});

test('live updates wait behind an Update button when Charts are paused, and a Refresh pill elsewhere @live', async ({
  page,
}) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  await expect(page.locator('.focus .u-over').first()).toBeVisible();
  // the plot's offset inside its card (content above the card may still be loading); a live
  // redraw replaces the plot for a frame, so measure again until it is there
  const top = async () => {
    for (;;) {
      const plot = await page.locator('.focus .u-over').first().boundingBox();
      const card = await page.locator('.focus .main').first().boundingBox();
      if (plot && card) return plot.y - card.y;
      await page.waitForTimeout(50);
    }
  };
  const before = await top();
  await page.getByRole('switch', { name: 'Live' }).click();
  const update = page.getByRole('button', { name: 'New data · Update' });
  await expect(update).toBeVisible({ timeout: 20_000 }); // the demo's live run keeps logging
  expect(await top()).toBe(before); // the button sits in the fixed-height header, so the chart does not move
  await update.click();
  await expect(update).toHaveCount(0);
  expect(await top()).toBe(before);
  await page.getByRole('switch', { name: 'Live' }).click();
  await page.goto('/#/sweeps?project=llm-pretrain');
  const refresh = page.getByRole('button', { name: /New results · Refresh/ });
  await expect(refresh).toBeVisible({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveCount(0);
});

test('scalar baselines are drawn, listed in the inspector and can be turned off', async ({ page }) => {
  await page.goto('/#/charts?project=speech-denoise&metric=val%2Fsi_sdr');
  const rows = page.locator('.irow.base');
  await expect(rows).toHaveCount(2); // two runs share 4.6, convtasnet has 3.9
  await expect(rows.filter({ hasText: '4.6' })).toContainText('unet-l1');
  await expect(rows.filter({ hasText: '3.9' })).toContainText('convtasnet');
  const toggle = page.getByRole('switch', { name: 'Baseline' });
  await toggle.click();
  await expect(page).toHaveURL(/base=0/);
  await expect(rows).toHaveCount(0);
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  await expect(page.locator('.u-over').first()).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Baseline' })).toHaveCount(0);
});

test('an artifact version is added from a path, unlinked and restored', async ({ page }) => {
  await page.goto('/#/artifacts');
  await page.getByRole('button', { name: 'New', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'New artifact version' });
  await form.getByLabel('Name', { exact: true }).fill('demo-folder');
  await form.getByLabel('Path', { exact: true }).fill('does/not/exist');
  await expect(form.getByText(/Nothing exists at/)).toBeVisible();
  await expect(form.getByRole('button', { name: 'Review' })).toBeDisabled();
  // a project folder holds artifact versions of its own: refused before the review
  await form.getByLabel('Path', { exact: true }).fill('vit-ablations');
  await expect(form.getByText(/contains artifact versions/)).toBeVisible();
  await expect(form.getByRole('button', { name: 'Review' })).toBeDisabled();
  await form.getByLabel('Path', { exact: true }).fill('ppo-atari');
  await expect(form.getByText(/Folder · [\d,]+ files/)).toBeVisible();
  await form.getByRole('button', { name: 'Add metadata' }).click();
  await form.getByLabel('Key 1', { exact: true }).fill('note');
  await form.getByLabel('Value of note').fill('from the viewer');
  await form.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('dialog', { name: 'Review the new version' })).toContainText('new artifact');
  await page.getByRole('button', { name: 'Add version' }).click();
  await expect(page.locator('.head h2')).toHaveText('demo-folder:v1');
  await expect(page.getByText('from the viewer')).toBeVisible();
  // its files load when it is opened, and the filter searches them on the server
  const paths = page.locator('td.path');
  await expect(paths.first()).toBeVisible();
  await page.getByLabel('Filter files by path').fill('run.json');
  await expect(paths.first()).toContainText('run.json');
  await expect(paths.filter({ hasNotText: 'run.json' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Unlink version' }).click();
  await page.getByRole('button', { name: 'Unlink', exact: true }).click();
  await expect(page.locator('.ver', { hasText: 'v1' }).filter({ hasText: 'Unlinked' })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Show unlinked' }).click();
  await page.locator('.ver.gone').first().click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('switch', { name: 'Show unlinked' })).toHaveCount(0);
});

test('a helper job shows on its run, and storage is measured only on request', async ({ page }) => {
  await page.goto('/#/runs?project=speech-denoise');
  const row = page.locator('.row', { hasText: 'convtasnet' }).first();
  await expect(page.locator('.job', { hasText: 'eval' }).first()).toBeVisible();
  await expect(row).toBeVisible();

  await page.getByRole('button', { name: 'Storage' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Storage' });
  await expect(dlg.getByText(/Not measured yet|Measured/)).toBeVisible();
  await dlg.getByRole('button', { name: /Measure|Refresh/ }).click();
  await expect(dlg.getByText(/Measured .* in /)).toBeVisible();
  await expect(dlg.getByText('speech-denoise')).toBeVisible();
  await dlg.getByRole('tab', { name: 'Artifacts' }).click();
  await expect(dlg.getByText('stored in this folder')).toBeVisible();
  await dlg.getByRole('button', { name: 'Close' }).click();

  await page.goto('/#/artifacts');
  await page.locator('.sidehead').getByRole('button', { name: 'Storage' }).click();
  await expect(page.getByRole('tab', { name: 'Artifacts' })).toHaveAttribute('aria-selected', 'true');
});

// A 2×1 PNG, built by hand so the test needs no image files
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAOAAH/1i4hAAAAAElFTkSuQmCC',
  'base64',
);

async function openReport(page: import('@playwright/test').Page, name: string, text: string) {
  await page.request.post('/api/reports', { data: { project: 'vit-ablations', name, text } });
  await page.goto(`/#/reports?rproject=vit-ablations&report=${name}&rview=split`);
  const box = page.getByRole('textbox', { name: 'Report text' });
  await expect(box).toHaveValue(text);
  return box;
}
const select = (box: import('@playwright/test').Locator, from: number, to: number) =>
  box.evaluate((el: HTMLTextAreaElement, [a, b]) => (el.focus(), el.setSelectionRange(a, b)), [from, to]);

test('the report toolbar writes Markdown, shows what is active, toggles off and undoes', async ({ page }) => {
  const box = await openReport(page, 'e2e-toolbar', '# Toolbar\n\nhello world');
  const bold = page.getByRole('button', { name: 'Bold' });
  await select(box, 17, 22); // "world"
  await bold.click();
  await expect(box).toHaveValue('# Toolbar\n\nhello **world**');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await bold.click();
  await expect(box).toHaveValue('# Toolbar\n\nhello world');
  await expect(bold).toHaveAttribute('aria-pressed', 'false');

  await select(box, 11, 16); // "hello"
  await box.press('Control+u');
  await expect(box).toHaveValue('# Toolbar\n\n<u>hello</u> world');
  await expect(page.locator('.preview u')).toHaveText('hello');
  await page.getByRole('button', { name: 'Heading 2' }).click();
  await expect(box).toHaveValue('# Toolbar\n\n## <u>hello</u> world');
  await expect(page.getByRole('button', { name: 'Heading 2' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(box).toHaveValue('# Toolbar\n\n<u>hello</u> world');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(box).toHaveValue('# Toolbar\n\n## <u>hello</u> world');

  await select(box, 32, 32);
  await page.getByRole('button', { name: 'Table' }).click();
  await page.getByRole('button', { name: '2 rows by 3 columns' }).click();
  await expect(box).toHaveValue(
    /\| Column 1 \| Column 2 \| Column 3 \|\n\| --- \| --- \| --- \|\n(\| +\| +\| +\|\n){2}/,
  );
  await expect(page.locator('.preview table th')).toHaveCount(3);
});

test('images are uploaded from the Insert menu, by paste and by drop, and go into the zip and HTML exports', async ({
  page,
}) => {
  const box = await openReport(page, 'e2e-images', '# Images\n');
  await select(box, 9, 9);
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: /Image/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Insert an image' });
  await dlg.getByLabel('Choose an image').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
  await dlg.getByLabel('Caption').fill('Two pixels');
  await dlg.getByRole('button', { name: 'Insert' }).click();
  await expect(box).toHaveValue(/!\[dot\]\(files\/[0-9a-f]{16}\.png\)\n\n\*Two pixels\*/);
  const path = (await box.inputValue()).match(/files\/[0-9a-f]{16}\.png/)![0];
  await expect(page.locator(`.preview img[src$="${path}"]`)).toBeVisible();

  // a renamed HTML page is refused with a clear message
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: /Image/ }).click();
  await dlg.getByLabel('Choose an image').setInputFiles({
    name: 'evil.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<html><script>alert(1)</script></html>'),
  });
  await dlg.getByRole('button', { name: 'Insert' }).click();
  await expect(dlg.getByRole('alert')).toContainText('not a PNG, JPEG, GIF or WebP image');
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  // a pasted screenshot goes straight in
  await box.evaluate((el: HTMLTextAreaElement, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG.toString('base64'));
  await expect(box).toHaveValue(new RegExp(`!\\[Pasted image\\]\\(${path.replace('.', '\\.')}\\)`));

  // a text file dropped on the text box opens its panel; an image goes straight in
  const drop = (name: string, type: string, b64: string) =>
    box.evaluate(
      (el: HTMLTextAreaElement, [n, t, b]) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n, { type: t }));
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      },
      [name, type, b64],
    );
  await drop('notes.md', 'text/markdown', Buffer.from('**dropped**').toString('base64'));
  const textPanel = page.getByRole('dialog', { name: 'Insert a text file' });
  await expect(textPanel).toContainText('notes.md');
  await textPanel.getByRole('button', { name: 'Insert' }).click();
  await expect(box).toHaveValue(/\*\*dropped\*\*/);
  await drop('dot.png', 'image/png', PNG.toString('base64'));
  await expect(box).toHaveValue(new RegExp(`!\\[dot\\]\\(${path.replace('.', '\\.')}\\)[^]*!\\[dot\\]`));

  await page.waitForTimeout(900); // saved a moment after the last change
  const zip = await page.request.get('/api/reports/vit-ablations/e2e-images/export');
  expect((await zip.body()).includes(Buffer.from(path))).toBe(true);
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const out = test.info().outputPath('e2e-images.html');
  await (await exported).saveAs(out);
  const html = readFileSync(out, 'utf8');
  expect(html).toContain(`<img src="data:image/png;base64,${PNG.toString('base64')}`);
  expect(html).not.toContain('/api/reports/');
});

test('text files go in inline as code or a table, or attached as a collapsible block', async ({ page }) => {
  const box = await openReport(page, 'e2e-texts', '# Texts\n');
  const insertText = async (name: string, body: string, attach = false) => {
    await select(box, (await box.inputValue()).length, (await box.inputValue()).length);
    await page.getByRole('button', { name: 'Insert', exact: true }).click();
    await page.getByRole('menuitem', { name: /Text file/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Insert a text file' });
    await dlg
      .getByLabel('Choose a text file')
      .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
    if (attach) await dlg.getByRole('button', { name: 'Attached' }).click();
    await dlg.getByRole('button', { name: 'Insert' }).click();
  };
  await insertText('train.py', 'print("hi")\n');
  await expect(box).toHaveValue(/\*train\.py\*\n\n```python\nprint\("hi"\)\n```/);
  await insertText('scores.csv', 'run,acc\na,0.8\n');
  await expect(box).toHaveValue(/\| run \| acc \|\n\| --- \| --- \|\n\| a \| 0\.8 \|/);
  await insertText('train.log', 'epoch 1 loss 0.9\n', true);
  await expect(box).toHaveValue(/\[train\.log\]\(files\/[0-9a-f]{16}\.log "attachment"\)/);
  const attached = page.locator('.preview .nb-attachment');
  await attached.locator('summary').click();
  await expect(attached.locator('pre')).toHaveText('epoch 1 loss 0.9\n');
  await expect(attached.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'train.log');

  await page.waitForTimeout(900);
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export as HTML' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
  const out = test.info().outputPath('e2e-texts.html');
  await (await exported).saveAs(out);
  const html = readFileSync(out, 'utf8');
  expect(html).toMatch(/<details class="nb-attachment"><summary><b>train\.log<\/b>[^]*<pre>epoch 1 loss 0\.9\n<\/pre>/);
  expect(html).toContain('download="train.log"');
});

/** A short mono 16-bit WAV: a 440 Hz tone. */
function wav(seconds = 0.2, rate = 8000): Buffer {
  const n = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + 2 * n);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + 2 * n, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(2 * rate, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + 2 * i);
  return out;
}

test('audio is uploaded from the Insert menu and by drop, plays in the preview and exports', async ({ page }) => {
  const box = await openReport(page, 'e2e-audio', '# Audio\n');
  const sound = wav();
  await select(box, 8, 8);
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: /Audio/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Insert audio' });
  await dlg
    .getByLabel('Choose an audio file')
    .setInputFiles({ name: 'take-1.wav', mimeType: 'audio/wav', buffer: sound });
  await expect(dlg.getByLabel('Caption')).toHaveValue('take 1');
  await dlg.getByLabel('Caption').fill('First take');
  await dlg.getByRole('button', { name: 'Insert' }).click();
  await expect(box).toHaveValue(/\[First take\]\(files\/[0-9a-f]{16}\.wav\)/);
  const path = (await box.inputValue()).match(/files\/[0-9a-f]{16}\.wav/)![0];
  const player = page.locator('.preview .nb-audio');
  await expect(player.locator('iframe')).toBeVisible();
  await expect(player.locator('figcaption')).toContainText('First take');
  const served = await page.request.get(`/api/reports/vit-ablations/${path}`);
  expect(served.headers()['content-type']).toBe('audio/wav');

  // text renamed to .wav is refused
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: /Audio/ }).click();
  await dlg.getByLabel('Choose an audio file').setInputFiles({
    name: 'fake.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from('not audio'),
  });
  await dlg.getByRole('button', { name: 'Insert' }).click();
  await expect(dlg.getByRole('alert')).toContainText('not a WAV, FLAC, MP3');
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  // dropped on the text box, it goes straight in
  await box.evaluate((el: HTMLTextAreaElement, b64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'room_tone.wav', { type: '' }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, sound.toString('base64'));
  await expect(box).toHaveValue(new RegExp(`\\[room tone\\]\\(${path.replace('.', '\\.')}\\)`));

  await page.waitForTimeout(900);
  const zip = await page.request.get('/api/reports/vit-ablations/e2e-audio/export');
  expect((await zip.body()).includes(Buffer.from(path))).toBe(true);
  for (const player of ['Simple', 'Waveform']) {
    const exported = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export as HTML' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: player, exact: true }).click();
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const out = test.info().outputPath(`e2e-audio-${player}.html`);
    await (await exported).saveAs(out);
    const html = readFileSync(out, 'utf8');
    if (player === 'Simple')
      expect(html).toMatch(
        new RegExp(`<audio controls(="")? src="data:audio/wav;base64,${sound.toString('base64').slice(0, 40)}`),
      );
    else expect(html).toContain('class="nbwave"');
    expect(html).toContain('First take');
    expect(html).not.toContain('/api/reports/');
  }
});

test('the report picker lists reports by title, narrows as you type and makes new ones', async ({ page }) => {
  for (let i = 0; i < 60; i++) {
    const n = String(i).padStart(2, '0');
    await page.request.post('/api/reports', {
      data: { project: 'vit-ablations', name: `e2e-pick-${n}`, text: `# Pick ${n}\n` },
    });
  }
  const openPicker = async () => {
    await page.goto('/#/media?project=vit-ablations&mfind=%5Esamples');
    await page.getByRole('button', { name: 'Add to a report' }).first().click();
    return page.getByRole('dialog');
  };
  let dlg = await openPicker();
  const field = dlg.getByRole('combobox', { name: 'Report' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  const options = dlg.getByRole('option');
  await expect(options).toHaveCount(50); // the newest 50; typing reaches the rest
  await expect(dlg.locator('.more')).toHaveText(/^and \d+ more, type to narrow$/);
  await expect(dlg.getByRole('option', { name: /Pick 59/ })).toContainText('e2e-pick-59.md');
  await field.fill('pick 03');
  await expect(options.first()).toContainText('e2e-pick-03.md'); // beyond the first 50

  await field.fill('pick 1');
  await expect(options).toHaveCount(11); // Pick 10 to Pick 19, then New report
  await expect(options.first().locator('mark').first()).toHaveText(/pick 1/i);
  await field.press('ArrowDown');
  await field.press('Enter'); // the second match
  await expect(field).toHaveValue(/^e2e-pick-1\d$/);
  const picked = await field.inputValue();
  await expect(options).toHaveCount(0);
  await field.press('Enter'); // the list is closed: Enter submits
  await expect(dlg).toBeHidden();
  await expect
    .poll(async () => (await (await page.request.get(`/api/reports/vit-ablations/${picked}`)).json()).text)
    .toMatch(/media:.*samples\//);

  // a name that does not exist is offered as a new report
  dlg = await openPicker();
  await expect(dlg.getByRole('option', { name: new RegExp(picked) })).toContainText('last used');
  await field.fill('e2e-pick-fresh');
  await expect(dlg.getByRole('option', { name: 'New report “e2e-pick-fresh”' })).toBeVisible();
  await field.press('Enter');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect
    .poll(async () => (await page.request.get('/api/reports/vit-ablations/e2e-pick-fresh')).status())
    .toBe(200);
});

test('toolbar buttons use theme icons, and Media item is on when the project has media', async ({ page }) => {
  await openReport(page, 'e2e-icons', '# Icons\n');
  for (const name of ['Link', 'Bulleted list', 'Quote', 'Code block', 'Horizontal rule', 'Table', 'Undo'])
    await expect(page.getByRole('button', { name, exact: true }).locator('svg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Link', exact: true })).not.toContainText('🔗');
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  const media = page.getByRole('menuitem', { name: /Media item/ });
  await expect(media).toBeEnabled();
  await expect(media).toContainText('Opens Media');
});

test('selected runs open in Charts, Media, Sweeps, Shortlist and Timeline, with a banner that shows all again', async ({
  page,
}) => {
  await page.goto('/#/runs?project=vit-ablations');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.locator('.selbar').getByRole('button', { name: 'Charts' }).click();
  await expect(page).toHaveURL(/#\/charts\?.*sel=/);
  const banner = page.getByRole('status').filter({ hasText: 'selected run' });
  await expect(banner).toContainText('Showing 2 selected runs');
  await expect(page.locator('.legend-chip')).toHaveCount(2);

  // switching page keeps the selection
  await banner.getByRole('button', { name: 'Media' }).click();
  await expect(page).toHaveURL(/#\/media\?.*sel=/);
  await expect(banner).toContainText('Showing 2 selected runs');
  await banner.getByRole('button', { name: 'Sweeps' }).click();
  await expect(page).toHaveURL(/#\/sweeps\?.*sel=/);
  await banner.getByRole('button', { name: 'Timeline' }).click();
  await expect(page).toHaveURL(/#\/timeline\?.*sel=/);
  await expect(page.locator('.bar')).toHaveCount(2);
  await banner.getByRole('button', { name: 'Shortlist' }).click();
  await expect(page).toHaveURL(/#\/select\?.*sel=/);
  await banner.getByRole('button', { name: 'Charts' }).click();
  await expect(page.locator('.legend-chip')).toHaveCount(2);

  await banner.getByRole('button', { name: 'Show all' }).click();
  await expect(page).not.toHaveURL(/sel=/);
  await expect(banner).toHaveCount(0);
  await expect.poll(() => page.locator('.legend-chip').count()).toBeGreaterThan(2);
});

test('a run opened for inspection jumps to Charts, Media, Sweeps, Shortlist or Timeline with only that run', async ({
  page,
}) => {
  await page.goto('/#/runs?project=vit-ablations');
  await page.locator('.body .row input[type=checkbox]').nth(0).check();
  await page.getByRole('button', { name: 'Details' }).click();
  await page.locator('.selbar').getByRole('button', { name: 'Clear selection' }).click();
  // in the ⋮ menu of the tab row
  const jump = async (name: string) => {
    await page.getByRole('button', { name: 'More tabs' }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  await jump('Charts');
  await expect(page).toHaveURL(/#\/charts\?.*sel=/);
  await expect(page).not.toHaveURL(/cmp=/);
  await expect(page.getByRole('status').filter({ hasText: 'selected run' })).toContainText('Showing 1 selected run');
  await expect(page.locator('.legend-chip')).toHaveCount(1);

  await page.goBack();
  await jump('Media');
  await expect(page).toHaveURL(/#\/media\?.*sel=/);
  await page.goBack();
  await jump('Sweeps');
  await expect(page).toHaveURL(/#\/sweeps\?.*sel=/);
  await page.goBack();
  await jump('Shortlist');
  await expect(page).toHaveURL(/#\/select\?.*sel=/);
  await page.goBack();
  await jump('Timeline');
  await expect(page).toHaveURL(/#\/timeline\?.*sel=/);
  await expect(page.locator('.bar')).toHaveCount(1);
});

test('the Runs selection bar opens Shortlist and Timeline with only the ticked runs', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations');
  const boxes = page.locator('.body .row input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await boxes.nth(2).check();
  const bar = page.locator('.selbar');
  await bar.getByRole('button', { name: 'Shortlist', exact: true }).click();
  await expect(page).toHaveURL(/#\/select\?.*sel=/);
  await expect(page.getByRole('status').filter({ hasText: 'selected run' })).toContainText('Showing 3 selected runs');
  // the scalars the Shortlist page offers are counted over the selected runs only
  await page.goto(`${page.url()}&m=val%2Facc`);
  await expect(page.getByText('3 of 3 runs')).toBeVisible();

  // back on Runs the ticks are kept; leave one
  await page.goto('/#/runs?project=vit-ablations');
  await boxes.nth(1).uncheck();
  await boxes.nth(2).uncheck();
  await expect(bar).toContainText('1 selected');
  await page.locator('.selbar').getByRole('button', { name: 'Timeline', exact: true }).click();
  await expect(page).toHaveURL(/#\/timeline\?.*sel=/);
  await expect(page.locator('.bar')).toHaveCount(1);
});

/**
 * Open the demo's live run on the Files tab, showing `file`. A live run lasts about 125 s
 * (25,000 steps) before the next seed starts, so this first waits for one with a minute or
 * more to go: a run that finishes mid-test stops growing its files.
 */
async function openLiveFile(page: Page, file: string) {
  test.setTimeout(150_000);
  await expect
    .poll(
      async () => {
        const res = await page.request.get('/api/runs?project=llm-pretrain');
        const runs = (await res.json()).runs as { status: string; summary: Record<string, { step: number }> }[];
        const live = runs.find((r) => r.status === 'running');
        return live ? (live.summary['train/loss']?.step ?? 0) : Infinity;
      },
      { timeout: 130_000, intervals: [1000] },
    )
    .toBeLessThan(13_000);
  await page.goto('/#/runs?project=llm-pretrain');
  await page
    .locator('.body .row')
    .filter({ hasText: 'running' })
    .locator('button.name', { hasText: /live-s\d+$/ })
    .click();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByRole('treeitem', { name: new RegExp(file.replace('.', '\\.')) }).click();
  const pre = page.locator('.files pre.file');
  await expect(pre).toBeVisible();
  return pre;
}

test('live updates of a running run keep the open file and its scroll @live', async ({ page }) => {
  const pre = await openLiveFile(page, 'progress.log');
  // the demo's live run adds a line about every 0.25 s; wait until the file scrolls
  await expect
    .poll(() => pre.evaluate((el) => el.scrollHeight > el.clientHeight + 100), { timeout: 20_000 })
    .toBe(true);
  await pre.evaluate((el) => {
    el.scrollTop = 60;
    el.dataset.kept = '1';
    const w = window as unknown as { flashed: boolean };
    w.flashed = false;
    new MutationObserver(() => {
      if (document.querySelector('.files .view')?.textContent?.includes('Loading…')) w.flashed = true;
    }).observe(document.querySelector('.files .view')!, { childList: true, subtree: true });
  });
  const lines = (await pre.textContent())!.split('\n').length;
  const scrollY = await page.evaluate(() => window.scrollY);
  // heartbeats and logged data arrive, and the file grows under the reader
  await expect
    .poll(async () => (await pre.textContent())!.split('\n').length, { timeout: 20_000 })
    .toBeGreaterThan(lines + 4);
  expect(await pre.evaluate((el) => el.dataset.kept)).toBe('1'); // the same element, never rebuilt
  expect(await pre.evaluate((el) => el.scrollTop)).toBe(60);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  expect(await page.evaluate(() => (window as unknown as { flashed: boolean }).flashed)).toBe(false);

  // scrolled to the end, the view follows new lines
  await pre.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const end = await pre.evaluate((el) => el.scrollHeight);
  await expect.poll(() => pre.evaluate((el) => el.scrollHeight), { timeout: 20_000 }).toBeGreaterThan(end);
  await expect.poll(() => pre.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 4)).toBe(true);
});

test('typing a property of a running run survives its live updates, and saves @live', async ({ page, request }) => {
  const fields = (await (await request.get('/api/fields?project=llm-pretrain')).json()).fields as { name: string }[];
  if (!fields.some((f) => f.name === 'description'))
    await request.post('/api/fields', {
      data: { project: 'llm-pretrain', fields: [...fields, { name: 'description', type: 'text' }] },
    });
  await page.goto('/#/runs?project=llm-pretrain');
  await page
    .locator('.body .row')
    .filter({ hasText: 'running' })
    .locator('button.name', { hasText: /live-s\d+$/ })
    .click();
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  const box = page.locator('#prop-description');
  await box.fill('');
  const text = `typed slowly ${Date.now()}`;
  await box.pressSequentially(text.slice(0, 6));
  // the demo's live run sends a heartbeat every 3 s; type across a few of them
  for (const ch of text.slice(6)) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(400);
  }
  await expect(box).toHaveValue(text);
  await expect(box).toBeFocused();
  await page.getByRole('button', { name: 'Save 1 change' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.waitForTimeout(3500); // a heartbeat after the save keeps the saved value
  await expect(box).toHaveValue(text);
});

test('Full screen shows a long run file on the whole screen, and Esc brings it back @live', async ({ page }) => {
  const pre = await openLiveFile(page, 'progress.log');
  await expect
    .poll(() => pre.evaluate((el) => el.scrollHeight > el.clientHeight + 100), { timeout: 20_000 })
    .toBe(true);
  const boxed = await pre.evaluate((el) => el.clientHeight);
  await page.getByRole('button', { name: 'Full screen' }).click();
  // taller than the box, within the screen, still scrolling inside
  await expect.poll(() => pre.evaluate((el) => el.clientHeight)).toBeGreaterThan(boxed);
  expect(await pre.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(await pre.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Full screen' })).toBeVisible();
  await expect.poll(() => pre.evaluate((el) => el.clientHeight)).toBe(boxed);
});

test('a text file that fits its box has no Full screen button @live', async ({ page }) => {
  const pre = await openLiveFile(page, 'config.yaml');
  await expect.poll(() => pre.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await expect(page.getByRole('button', { name: /full screen/i })).toHaveCount(0);
});

test("the Timing tab shows where a run's time went, per rank", async ({ page }) => {
  const runs = (await (await page.request.get('/api/runs?project=vit-ablations')).json()).runs;
  const run = runs.find((r: { name: string }) => r.name === 'cutmix-s1');
  await page.goto(`/#/runs?project=vit-ablations&cmp=${run.key}`);
  await page.getByRole('button', { name: 'Timing', exact: true }).click();
  // findings, then the timers in tree order with a summed child under train/epoch
  await expect(page.locator('.chip', { hasText: 'rank 2 slowest' })).toBeVisible();
  const rows = page.locator('tr.row');
  await expect(rows.first()).toContainText('train/epoch');
  await expect(rows.nth(1)).toContainText('data/wait');
  await expect(rows.nth(1)).toContainText('summed');
  await expect(page.getByText('waiting for other ranks')).toBeVisible();
  await expect(page.getByText('not under a timer')).toBeVisible();
  // every cell of a row ends at the row's bottom, so the dividers run straight across
  const offsets = await page.locator('tr.row, tr.extra').evaluateAll((trs) =>
    trs.flatMap((tr) => {
      const bottom = tr.getBoundingClientRect().bottom;
      return [...tr.children].map((td) => Math.abs(td.getBoundingClientRect().bottom - bottom));
    }),
  );
  expect(Math.max(...offsets)).toBeLessThan(1);
  // a lane per rank in the timeline
  await expect(page.locator('svg text', { hasText: /^rank 3$/ })).toBeVisible();
  // a row opens its chart, which jumps to Charts on that scalar
  await rows.first().click();
  await page.getByRole('button', { name: /Open in Charts/ }).click();
  await expect(page).toHaveURL(/#\/charts\?.*metric=timing(%2F|\/)train(%2F|\/)epoch/);
  await expect(page.locator('.stat .big').first()).toContainText(/\d s$/);
  // on Charts, the timing section comes last and starts folded
  const last = page.locator('.sect .fold').last();
  await expect(last).toContainText('timing');
  await expect(last).toHaveAttribute('aria-expanded', 'false');
});

test.describe('time zone', () => {
  // the browser is in Santiago; the viewer is set to Tokyo (UTC+9, no daylight saving)
  test.use({ timezoneId: 'America/Santiago', locale: 'en-US' });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('timeZone', JSON.stringify('Asia/Tokyo')));
  });

  test('every view writes the same moment in the chosen zone', async ({ page }) => {
    const res = await page.request.get('/api/runs?project=vit-ablations');
    const run = (await res.json()).runs.find((r: { status: string }) => r.status === 'finished');
    const fmt = (t: number, zone: string, opts: Intl.DateTimeFormatOptions) =>
      page.evaluate(
        ([t, zone, opts]) =>
          new Intl.DateTimeFormat(undefined, { ...(opts as object), timeZone: zone as string }).format(
            new Date((t as number) * 1000),
          ),
        [t, zone, opts] as const,
      );
    const full = await fmt(run.started, 'Asia/Tokyo', { dateStyle: 'medium', timeStyle: 'medium' });
    const short = await fmt(run.started, 'Asia/Tokyo', { dateStyle: 'medium', timeStyle: 'short' });
    expect(full).not.toBe(await fmt(run.started, 'America/Santiago', { dateStyle: 'medium', timeStyle: 'medium' }));

    // header chip, with the dot that says it differs from the browser
    await page.goto('/#/runs?project=vit-ablations');
    const chip = page.locator('button.zone');
    await expect(chip).toContainText('GMT+9');
    await expect(chip.locator('.dot')).toBeVisible();

    // run table hover
    const row = page.locator('.body .row', { hasText: run.name }).first();
    await expect(row.locator(`span[title="${full} GMT+9"]`)).toHaveCount(1);

    // run details
    await page.goto(`/#/runs?project=vit-ablations&cmp=${run.key}`);
    await expect(page.locator('.srow', { hasText: 'started' }).first()).toContainText(`${short} GMT+9`);
    await expect(page.locator('.srow', { hasText: 'machine_zone' }).first()).toContainText('UTC');

    // timeline hover card
    await page.goto('/#/timeline?project=vit-ablations');
    await page.locator(`.bar[data-tip*="${run.id}"]`).first().hover();
    await expect(page.locator('.tip')).toContainText(`Started ${short}`);

    // chart read-out on a wall-time x axis
    await page.goto(`/#/charts?project=vit-ablations&sel=${run.key}&x=time`);
    const plot = page.locator('.u-over').first();
    await plot.waitFor();
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByText(/\d{1,2}:\d{2}:\d{2}\s?[AP]M GMT\+9/).first()).toBeVisible();
  });
});

test.describe('time zone picker', () => {
  test.use({ timezoneId: 'America/Santiago', locale: 'en-US' });

  test("Machine time shows a run's times on its machine's clock, not the browser's", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('timeZone', JSON.stringify('machine')));
    const res = await page.request.get('/api/runs?project=vit-ablations');
    const run = (await res.json()).runs.find((r: { status: string }) => r.status === 'finished');
    const offset = run.sessions[0].utc_offset as number; // the demo is written on this machine
    const expected = await page.evaluate(
      ([t, off]) => {
        const f = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
        return f.format(new Date((t + off) * 1000));
      },
      [run.started, offset] as const,
    );
    await page.goto('/#/runs?project=vit-ablations');
    const row = page.locator('.body .row', { hasText: run.name }).first();
    await expect(
      row
        .locator('span[title]')
        .filter({ hasText: /ago|just now/ })
        .first(),
    ).toHaveAttribute('title', new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (UTC|GMT)`));
  });

  test('the zone is picked from the header and kept', async ({ page }) => {
    await page.goto('/#/runs');
    // nothing to choose by default: times are shown as before, in the browser's zone
    await expect(page.locator('button.zone')).toHaveText('Local time');
    await expect(page.locator('button.zone .dot')).toHaveCount(0);
    await page.locator('button.zone').click();
    await page.locator('#nb-dialog-in-0').fill('UTC');
    await page.getByRole('option', { name: /^UTC$/ }).click();
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.locator('button.zone')).toContainText('UTC');
    await page.reload();
    await expect(page.locator('button.zone')).toContainText('UTC');
    expect(await page.evaluate(() => localStorage.getItem('timeZone'))).toBe('"UTC"');
  });
});

test('the hypotheses page shows the demo board, a run panel, the timeline and a new board', async ({ page }) => {
  await page.goto('/#/hypotheses');
  await expect(page.getByRole('heading', { name: 'Augmentations on ViT-S/16' })).toBeVisible();
  await expect(page.locator('.hcard')).toHaveCount(5);
  // each card marks its top run's number; Last ranks by val/acc's direction (higher, from its name)
  const tops = async () => (await page.locator('.chiprow:has(.m.top) .n').allInnerTexts()).join(',');
  await expect(page.locator('.chiprow .m.top').first()).toBeVisible();
  const summary = page.getByRole('group', { name: 'Statistic' }).first();
  const highest = await tops(); // the demo board starts on Max
  await summary.getByRole('button', { name: 'Min' }).click();
  await expect.poll(tops).not.toBe(highest);
  await summary.getByRole('button', { name: 'Last' }).click();
  await expect(page.locator('.chiprow .m.top').first()).toHaveAttribute(
    'title',
    'Top on this card: the highest val/acc (Last, higher is better)',
  );
  await expect(page.getByRole('button', { name: /^Direction of/ })).toHaveCount(0);
  await summary.getByRole('button', { name: 'Max' }).click();
  await page.locator('.chiprow', { hasText: 'cutmix-s0' }).click();
  await expect(page.locator('aside textarea')).toHaveValue('Best run of the study.');
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Timeline' }).click();
  await expect(page.locator('.tlrow')).toHaveCount(8);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Board' }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Loss choice');
  await page.getByRole('dialog').getByLabel('Project').fill('speech');
  await page
    .getByRole('dialog')
    .getByRole('option', { name: /speech-denoise/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/hboard=loss-choice/);
  await expect(page.locator('.item.child.on')).toHaveText(/Loss choice/);
});

test('media run chips fold past 12 runs, filter, and show only the matching runs', async ({ page }) => {
  await page.goto('/#/media?project=llm-pretrain');
  const legend = page.locator('.legend').first();
  await expect(legend.locator('.run-chip')).toHaveCount(10);
  await legend.getByLabel('Filter runs').fill('lr1e-3');
  await expect(legend.locator('.run-chip')).toHaveCount(3);
  await legend.getByRole('button', { name: 'Only these' }).click();
  await legend.getByLabel('Filter runs').fill('');
  await expect(legend.locator('.run-chip:not(.off)')).toHaveCount(3);
});

test('media by regex puts the keys a regex matches the same way side by side, one row per run', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2F&mby=regex');
  await expect(page.getByText('Type a regex next to')).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Group by regex' });
  await box.fill('(');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  // the part before the "/" is the same in every key: one group, the rest of each key titles its card
  await box.fill('^[^/]+');
  await expect(page).toHaveURL(/mrx=/);
  const section = page.locator('section.section');
  await expect(section).toHaveCount(1);
  await expect(section.locator('.stitle')).toHaveText('audio');
  await expect(section.locator('.name').first()).toHaveText(/^(clean|enhanced|noisy)$/);
  // a group the regex takes from the key: one section per key, in natural order
  await box.fill('/(\\w+)$');
  await expect(section.first().locator('.stitle')).toHaveText('clean');
  await page.getByRole('group', { name: 'Arrange by' }).getByRole('button', { name: 'By key' }).click();
  await expect(page).not.toHaveURL(/mby=/);
});

test('pinned media cards stay on top, whatever the filter and the arrangement', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mfind=%5Eaudio%2F&mby=run');
  await expect(page.locator('section.pinned')).toHaveCount(0);
  const first = page.locator('section.section:not(.pinned)').first();
  await first.getByRole('button', { name: 'Pin audio/clean' }).click();
  await first.getByRole('button', { name: 'Pin audio/noisy' }).click();
  const pinned = page.locator('section.pinned');
  await expect(pinned.locator('.name')).toHaveText(['clean', 'noisy']);
  await expect(first.getByRole('button', { name: 'Unpin audio/clean' })).toHaveAttribute('aria-pressed', 'true');
  // the filter and the arrangement leave the pins alone; the URL keeps them
  await page.getByRole('textbox', { name: 'Filter keys' }).fill('enhanced');
  await page.getByRole('group', { name: 'Arrange by' }).getByRole('button', { name: 'By key' }).click();
  await page.reload();
  await expect(pinned.locator('.name')).toHaveText(['clean', 'noisy']);
  await pinned.getByRole('button', { name: 'Unpin clean' }).click();
  await expect(pinned.locator('.name')).toHaveText(['audio/noisy']);
  await pinned.getByRole('button', { name: 'Unpin all' }).click();
  await expect(pinned).toHaveCount(0);
});

test("a hypothesis card's own number picks Min, Max or Last on a pill", async ({ page }) => {
  await page.goto('/#/hypotheses?hproject=vit-ablations&hboard=augmentations');
  await page
    .locator('.hcard')
    .first()
    .click({ position: { x: 20, y: 12 } });
  await page
    .locator('aside')
    .getByRole('button', { name: /^Scalar:/ })
    .click();
  // the list is wider than the side panel, which scrolls: it must float over it, not be cut by it
  const pop = page.getByRole('dialog', { name: 'Pick a scalar' });
  const box = (await pop.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vw);
  const onTop = await page.evaluate(
    ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[aria-label="Pick a scalar"]'),
    [box.x + 4, box.y + box.height / 2],
  );
  expect(onTop).toBe(true);
  await page.getByRole('listbox', { name: 'Scalars' }).getByRole('option', { name: 'val/acc', exact: true }).click();
  const stat = page.locator('aside').getByRole('group', { name: 'Statistic' });
  await stat.getByRole('button', { name: 'Last' }).click();
  await expect(stat.getByRole('button', { name: 'Last' })).toHaveAttribute('aria-pressed', 'true');
  await expect(stat.getByRole('button', { name: 'Max' })).toHaveAttribute('aria-pressed', 'false');
  await stat.getByRole('button', { name: 'Min' }).click();
  await expect(stat.getByRole('button', { name: 'Min' })).toHaveAttribute('aria-pressed', 'true');
});

test('runs show each result as its min, max or last value', async ({ page }) => {
  await page.goto('/#/runs?project=llm-pretrain&metric=train%2Floss');
  const result = page.getByRole('group', { name: 'Statistic' });
  // train/loss reads as a loss: Min is where it starts
  await expect(result.getByRole('button', { name: 'Min' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.result .mname').first()).toHaveText('train/loss · min');
  await result.getByRole('button', { name: 'Max' }).click();
  await expect(page).toHaveURL(/res=max/);
  await expect(page.locator('.result .mname').first()).toHaveText('train/loss · max');
  await result.getByRole('button', { name: 'Last' }).click();
  await expect(page.locator('.result .mname').first()).toHaveText('train/loss · last');
  // remembered for this scalar
  await page.goto('/#/runs?project=llm-pretrain&metric=train%2Floss');
  await expect(result.getByRole('button', { name: 'Last' })).toHaveAttribute('aria-pressed', 'true');
});

test('sweeps rank by min, max or last, in the direction of the direction arrow', async ({ page }) => {
  await page.goto('/#/sweeps?project=llm-pretrain&metric=train%2Floss&params=optim.lr');
  const stat = page.getByRole('group', { name: 'Statistic' });
  // a loss: ↓ lower is better, guessed from the name (dashed) until set; Min is where it starts
  const direction = page.getByRole('button', { name: /^Direction of train\/loss/ });
  await expect(direction).toHaveText('↓');
  await expect(direction).toHaveClass(/guess/);
  await expect(stat.getByRole('button', { name: 'Min' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.pc .metricaxis .sub')).toHaveText('min · lowest on top');
  const top = page.locator('section.best tbody tr td.right');
  const read = async () => (await top.allInnerTexts()).map(Number);
  await expect(top.first()).toBeVisible();
  const lows = await read();
  expect(lows).toEqual([...lows].sort((a, b) => a - b));
  await stat.getByRole('button', { name: 'Last' }).click();
  await expect(page.locator('.pc .metricaxis .sub')).toHaveText('last · lowest on top');
  await expect(page.getByText(/Each run's last value, lowest ranked first/)).toBeVisible();
  const lasts = await read();
  expect(lasts).toEqual([...lasts].sort((a, b) => a - b));
  // flipping the arrow changes this view only: the highest rank first, nothing saved yet
  await direction.click();
  await expect(direction).toHaveText('↑');
  await expect(page).toHaveURL(/dir=max/);
  await expect(page.locator('.pc .metricaxis .sub')).toHaveText('last · highest on top');
  const highs = await read();
  expect(highs).toEqual([...highs].sort((a, b) => b - a));
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(direction).toHaveText('↓');
  // Save for everyone keeps it in the project, where every screen reads it
  await direction.click();
  await page.getByRole('button', { name: 'Save for everyone' }).click();
  await expect(page).not.toHaveURL(/dir=/);
  await expect(direction).not.toHaveClass(/guess/);
  await expect(page.getByRole('button', { name: 'Save for everyone' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: /^Direction of train\/loss/ })).toHaveAttribute(
    'title',
    /as set in llm-pretrain/,
  );
  await page.goto('/#/runs?project=llm-pretrain&metric=train%2Floss');
  const runsDirection = page.getByRole('button', { name: /^Direction of train\/loss/ });
  await expect(runsDirection).toHaveText('↑');
  // put it back for the other tests
  await runsDirection.click();
  await page.getByRole('button', { name: 'Save for everyone' }).click();
  await expect(runsDirection).toHaveText('↓');
  await expect(page.getByRole('button', { name: 'Save for everyone' })).toHaveCount(0);
});

test('the Charts summary card shows the best last value, lower or higher', async ({ page }) => {
  await page.goto('/#/charts?project=vit-ablations&metric=val%2Facc');
  const card = page.locator('.stat').first();
  // val/acc does not read as a loss: higher is better where it starts
  await expect(card).toContainText('Best val/acc');
  const better = card.getByRole('button', { name: 'Higher is better' });
  await expect(better).toHaveText('↑');
  await better.click();
  await expect(card.getByRole('button', { name: 'Lower is better' })).toHaveText('↓');
  await expect(page).toHaveURL(/cstat=min/);
  await expect(page.locator('.inspector .im')).toContainText('Lowest first');
});

test('log x: ticks on powers of ten, zoom and pins in log space, off for wall time', async ({ page }) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  await page.getByRole('switch', { name: 'Log x' }).click();
  await expect(page).toHaveURL(/logx=1/);
  const over = page.locator('.focus .u-over').first();
  await expect(over).toBeVisible();
  // step 0 cannot be drawn on a log axis: the inspector says how many points were left out
  await expect(page.locator('.inspector .leftout')).toContainText('not shown on the log x-axis');
  // hovering near the left edge picks an early step: the cursor works in log space
  // (the chart is drawn again for the log axis: hover until it answers)
  let box = (await over.boundingBox())!;
  await expect(async () => {
    box = (await over.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.1 + Math.random(), box.y + box.height / 2);
    await expect(page.locator('.inspector .ix')).toHaveText(/Step\s+\d{1,3}$/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2);
  await expect(page.getByText('Pinned · click chart to release')).toBeVisible();
  const pinned = await page.locator('.inspector .ix').innerText();
  // Ctrl + wheel zooms around the cursor in log space; the pin stays on its step
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect(page).toHaveURL(/zoom=\d[\d.e+]*(~|%7E)[\d.e+]+/);
  const [a, b] = decodeURIComponent(new URL(page.url()).hash.match(/zoom=([^&]+)/)![1])
    .split('~')
    .map(Number);
  expect(a).toBeGreaterThan(0);
  expect(b / a).toBeGreaterThan(10); // zoomed by a factor in log space, not by a linear span
  await expect(page.locator('.inspector .ix')).toHaveText(pinned);
  await expect(page.locator('.focus .nb-dot').first()).toBeVisible();
  // wall time has no log scale
  await page.getByRole('button', { name: 'Wall time' }).click();
  await expect(page.getByRole('switch', { name: 'Log x' })).toBeDisabled();
  await expect(page.locator('.inspector .leftout')).toHaveCount(0);
});

test('the spectrogram frequency axis can be turned off', async ({ page }) => {
  await page.goto('/#/media?project=speech-denoise&mkinds=audio');
  const freq = page.getByRole('switch', { name: 'Frequency axis' });
  await expect(freq).toHaveAttribute('aria-checked', 'true');
  await freq.click();
  await expect(page).toHaveURL(/fax=0/);
  await expect(freq).toHaveAttribute('aria-checked', 'false');
  // it labels the spectrogram, so it goes away with it
  await page.getByRole('switch', { name: 'Spectrogram' }).click();
  await expect(freq).toHaveCount(0);
});

test('a live update refetches only the live run on the small charts @live', async ({ page }) => {
  await page.goto('/#/charts?project=llm-pretrain&metric=train%2Floss');
  const small = page.locator('.small').first();
  await small.scrollIntoViewIfNeeded();
  await expect(small.locator('canvas')).toBeVisible({ timeout: 15000 });
  const live = await page.evaluate(async () => {
    const res = await fetch('/api/runs?q=where%20tags%20has%20live&project=llm-pretrain');
    return (await res.json()).runs
      .filter((r: { status: string }) => r.status === 'running')
      .map((r: { key: string }) => r.key);
  });
  expect(live.length).toBe(1);
  const name = await small.locator('.name').textContent();
  // the next update of this small chart asks for the live run alone, not every run on the page
  const req = await page.waitForRequest(
    (r) => r.url().includes('/api/scalars') && r.url().includes(`metric=${encodeURIComponent(name!.trim())}`),
    { timeout: 15000 },
  );
  expect(new URL(req.url()).searchParams.get('runs')).toBe(live[0]);
  await expect(small.locator('canvas')).toBeVisible();
});

test('the query bar suggests fields, operators and values as you type', async ({ page }) => {
  let fetches = 0;
  page.on('request', (r) => {
    if (r.url().includes('/api/query-fields')) fetches++;
  });
  await page.goto('/#/runs');
  const query = page.getByLabel('Run query');
  const list = page.getByRole('listbox', { name: 'Query suggestions' });
  await query.click();
  await expect(list.getByRole('option').first()).toContainText('where status != crashed'); // examples first
  await query.pressSequentially('where stat');
  await expect(list.getByRole('option').first()).toContainText('status');
  await query.press('Tab');
  await expect(query).toHaveValue('where status ');
  await expect(list.getByRole('option', { name: /^!=/ })).toBeVisible();
  await query.pressSequentially('= cr');
  await expect(list.getByRole('option')).toHaveText([/crashed/]);
  await query.press('Tab');
  await expect(query).toHaveValue('where status = crashed ');
  await expect(list.getByRole('option', { name: /^and/ })).toBeVisible();
  // Enter runs the query unless the arrows chose a suggestion
  await query.press('Enter');
  await expect(page.locator('.body .row')).toHaveCount(1);
  await expect(page).toHaveURL(/q=where/);
  expect(fetches).toBe(1); // one request on focus, none per keystroke

  await query.press('End');
  await query.pressSequentially('order by ');
  await query.press('ArrowDown');
  await query.press('Enter');
  await expect(query).not.toHaveValue(/by $/);
  await query.press('Escape');
  await expect(list).toBeHidden();
});

test('live run updates leave the query suggestions and the caret alone @live', async ({ page }) => {
  await page.goto('/#/runs');
  const query = page.getByLabel('Run query');
  await query.click();
  await query.pressSequentially('where status = r');
  const list = page.getByRole('listbox', { name: 'Query suggestions' });
  await expect(list.getByRole('option').first()).toContainText('running');
  await query.press('ArrowLeft');
  await query.press('ArrowLeft');
  await list.evaluate((el) => (el.dataset.kept = '1'));
  const options = await list.getByRole('option').allTextContents();
  // a live run sends heartbeats and new points: wait for a few run list reloads
  let reloads = 0;
  page.on('response', (r) => {
    if (r.url().includes('/api/runs?')) reloads++;
  });
  await expect.poll(() => reloads, { timeout: 20_000 }).toBeGreaterThan(2);
  expect(await list.evaluate((el) => el.dataset.kept)).toBe('1'); // never closed or rebuilt
  expect(await list.getByRole('option').allTextContents()).toEqual(options);
  await expect(query).toBeFocused();
  expect(await query.evaluate((el: HTMLInputElement) => el.selectionStart)).toBe('where status = r'.length - 2);
  await expect(query).toHaveValue('where status = r');
});

test('shortlist compare ranks the steps by average place, orders by rank and widens the names', async ({ page }) => {
  await page.goto('/#/select?project=vit-ablations&m=val%2Facc,val%2Fcalibration_error');
  const boxes = page.getByRole('checkbox', { name: /^Compare / });
  await expect(boxes.first()).toBeVisible();
  for (let i = 0; i < 3; i++) await boxes.nth(i).check();
  await page.getByRole('button', { name: 'Compare side by side' }).click();

  const cmp = page.locator('.card.cmp');
  // a place per value, a rank per column, and the summary rows that explain it
  await expect(cmp.locator('.badge.rk')).toHaveCount(3);
  await expect(cmp.locator('.badge.rk.first').first()).toBeVisible();
  await expect(cmp.getByText(/^average place /)).toHaveCount(3);
  await expect(cmp.getByText('Worst place')).toBeVisible();
  await expect(cmp.locator('.gap', { hasText: '1st' }).first()).toBeVisible();

  // ordered by rank, the first column is #1, and the order is kept in the URL
  await cmp.getByRole('button', { name: 'Order by rank' }).click();
  await expect(page).toHaveURL(/corder=rank/);
  await expect(cmp.locator('.badge.rk').first()).toHaveText(/^#1/);

  // the names column widens from its edge, by keyboard here
  const resize = cmp.getByRole('button', { name: /Resize the names column/ });
  const before = (await cmp.locator('.rh').first().boundingBox())!.width;
  await resize.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await cmp.locator('.rh').first().boundingBox())!.width).toBeGreaterThan(before + 30);
});

test('shortlist says plainly when more scalars are chosen than it can rank', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/steps')) asked.push(r.url());
  });
  const ms = Array.from({ length: 14 }, (_, i) => encodeURIComponent(`val/s${i}`)).join(',');
  await page.goto(`/#/select?project=vit-ablations&m=${ms}`);
  await expect(
    page.getByText(/at most 12 scalars at once, and 14 are chosen\. Remove 2 under Better means/),
  ).toBeVisible();
  await expect(page.getByText(/send 1 to 12/)).toHaveCount(0);
  expect(asked).toHaveLength(0);
  // back at the limit, the candidates are scored again
  await page.getByRole('button', { name: 'Remove val/s13' }).click();
  await page.getByRole('button', { name: 'Remove val/s12' }).click();
  await expect(page.getByText(/at most 12 scalars/)).toHaveCount(0);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
});

test('shortlist adds every scalar a filter matches, and keeps the chosen steps for the next visit', async ({
  page,
}) => {
  await page.goto('/#/select?project=vit-ablations');
  await page.getByRole('button', { name: 'Add a scalar' }).click();
  await page.getByLabel('Filter the scalar list').fill('val/');
  const all = page.getByRole('button', { name: /^Add all \d+ matching$/ });
  const n = Number((await all.textContent())!.match(/\d+/)![0]);
  expect(n).toBeGreaterThan(1);
  await all.click();
  await expect(page).toHaveURL(/m=.*val%2Facc/);
  const m = new URL(page.url().replace('#/', '')).searchParams.get('m')!.split(',');
  expect(m).toHaveLength(n);
  expect(m.every((x) => x.includes('val/'))).toBe(true);

  // two steps chosen, then a link without them: the comparison comes back
  await page.goto('/#/select?project=vit-ablations&m=val%2Facc,val%2Fcalibration_error');
  const boxes = page.getByRole('checkbox', { name: /^Compare / });
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.goto('/#/runs');
  await page.goto('/#/select?project=vit-ablations&m=val%2Facc,val%2Fcalibration_error');
  await expect(page).toHaveURL(/rows=/);
  await expect(page.getByRole('button', { name: /^Compare\s*2$/ })).toBeVisible();
  // clearing them is kept too
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await page.goto('/#/runs');
  await page.goto('/#/select?project=vit-ablations&m=val%2Facc,val%2Fcalibration_error');
  await expect(page.getByRole('button', { name: /^Compare\s*0$/ })).toBeVisible();
});

test('shortlist picks are chosen with a checkbox and opened together in Compare and Media', async ({ page }) => {
  await page.goto('/#/select?project=vit-ablations&pane=picks');
  const box = page.getByRole('checkbox', { name: /^Choose the pick of / }).first();
  await box.check();
  const bar = page.getByRole('toolbar', { name: 'Chosen picks' });
  await expect(bar.getByText('1 pick selected')).toBeVisible();
  // the row keeps edit and remove only
  await expect(page.locator('.card.list td.actions').first().getByRole('button')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Remove pick' }).first()).toBeVisible();

  await bar.getByRole('button', { name: 'Compare side by side' }).click();
  await expect(page).toHaveURL(/pane=compare/);
  await expect(page).toHaveURL(/rows=[^&]+%40100/);
  await expect(page.locator('.card.cmp .ch', { hasText: 'step 100' })).toBeVisible();

  await page.getByRole('button', { name: /^Picks/ }).click();
  await page
    .getByRole('checkbox', { name: /^Choose the pick of / })
    .first()
    .check();
  await page.getByRole('toolbar', { name: 'Chosen picks' }).getByRole('button', { name: 'Media', exact: true }).click();
  await expect(page).toHaveURL(/#\/media\?.*mmode=picked/);
  await expect(page.getByRole('button', { name: 'At picked steps' })).toHaveAttribute('aria-pressed', 'true');
});

test('a Runs link sorted by Result keeps its order, and flipping the arrow re-sorts best first', async ({ page }) => {
  await page.goto('/#/runs?project=vit-ablations&metric=val%2Facc&sort=result');
  await expect(page.locator('.row').first()).toBeVisible();
  // asked for ascending (worst accuracy first): kept after everything loads
  await page.waitForTimeout(1500);
  expect(page.url()).not.toContain('desc=');
  await page.getByRole('button', { name: /^Direction of val\/acc/ }).click();
  // now lower is better: best first is ascending
  await expect(page).toHaveURL(/dir=min/);
  expect(page.url()).not.toContain('desc=');
  await page.getByRole('button', { name: /^Direction of val\/acc/ }).click();
  await expect(page).toHaveURL(/desc=1/);
});

test('shortlist arrows: Save and Reset as on Runs, header arrows sort only, a header checkbox selects', async ({
  page,
}) => {
  await page.goto('/#/select?project=vit-ablations&m=val%2Facc,val%2Fcalibration_error');
  const crit = page.locator('aside.crit');
  await expect(crit.getByRole('button', { name: 'Reset' })).toHaveCount(0);
  await crit.getByRole('button', { name: /^Direction of val\/acc/ }).click();
  await expect(page).toHaveURL(/dirs=min/);
  await expect(crit.getByRole('button', { name: 'Save for everyone' })).toBeVisible();
  await crit.getByRole('button', { name: 'Reset' }).click();
  await expect(page).not.toHaveURL(/dirs=/);
  await expect(crit.getByRole('button', { name: 'Reset' })).toHaveCount(0);
  // "better" is said in words under each scalar; the arrow marks the sorted column only
  const heads = page.locator('.list thead button.sort');
  await expect(heads.first()).toContainText('higher is better');
  await expect(heads.nth(1)).toContainText('lower is better');
  await expect(heads.first()).toContainText('↓');
  await expect(heads.nth(1)).not.toContainText(/[↑↓]/);
  await page.getByRole('checkbox', { name: /^Select every shown step/ }).check();
  const bar = page.getByRole('toolbar', { name: 'Chosen steps' });
  await expect(bar).toContainText(/\d+ steps selected/);
  await bar.getByRole('button', { name: 'Clear selection' }).click();
  await expect(bar).toBeHidden();
});
