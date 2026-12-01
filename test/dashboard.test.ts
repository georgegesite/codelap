import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { SKRSContext2D } from '@napi-rs/canvas';

import { cli, fixture } from './fixture.ts';

async function withDashboard(
  workspace: ReturnType<typeof fixture>,
  useDashboard: (address: string) => Promise<void>,
): Promise<void> {
  const child = spawn(process.execPath, [cli, 'dashboard', '--no-open'], {
    cwd: workspace.repo, env: workspace.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  try {
    const address = await new Promise<string>((resolve, reject) => {
      let output = '';
      let errors = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
        const address = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
        if (address) resolve(address);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors += chunk; });
      child.once('error', reject);
      child.once('close', () => reject(new Error(`Dashboard exited: ${errors}`)));
    });
    await useDashboard(address);
  } finally {
    child.kill();
    await closed;
  }
}

function dashboardLinkAddress(html: string, pattern: RegExp, address: string): URL {
  const href = html.match(pattern)?.[1];
  assert.ok(href, 'Expected a dashboard link matching ' + pattern);
  return new URL(href.replaceAll('&amp;', '&'), address);
}

function recapAddress(history: string, dashboard: string): URL {
  return dashboardLinkAddress(history, /href="(\/sessions\/[a-f0-9-]+(?:\?[^"]+)?)"/, dashboard);
}

function recapBackAddress(recap: string, dashboard: string): URL {
  return dashboardLinkAddress(recap, /class="back-link" href="([^"]+)"/, dashboard);
}

const lineTotalBands = [[263, 371, 'green'], [437, 538, 'red']] as const;

function assertForeground(
  context: SKRSContext2D, top: number, bottom: number, foreground: 'green' | 'red' | 'white',
): void {
  const pixels = context.getImageData(0, top, context.canvas.width, bottom - top).data;
  let visiblePixels = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] !== 255) continue;
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    if (foreground === 'green' && green > red + 40 && green > blue + 40) visiblePixels++;
    if (foreground === 'red' && red > green + 40 && red > blue + 40) visiblePixels++;
    if (foreground === 'white' && red > 220 && green > 220 && blue > 220) visiblePixels++;
  }
  assert.ok(visiblePixels > 100, `Expected ${foreground} lettering between ${top} and ${bottom}`);
}

test('the dashboard lists saved sessions and shows each changed file in its recap', async (t) => {
  const workspace = fixture(t, 'checkout & payments');
  workspace.run('start');
  writeFileSync(join(workspace.repo, 'checkout & tax.ts'), 'const tax = 0;\n');
  workspace.run('stop');

  await withDashboard(workspace, async (address) => {
    const history = await fetch(address);
    assert.equal(history.status, 200);
    const html = await history.text();
    assert.match(html, /Activity history/);
    assert.match(html, /checkout &amp; payments/);
    const recap = await fetch(recapAddress(html, address));
    assert.equal(recap.status, 200);
    assert.match(await recap.text(), /checkout &amp; tax\.ts/);
  });
});

test('a session recap shows when recording started and ended and what the changes measure', async (t) => {
  const workspace = fixture(t);
  const startedAt = '2026-06-15T08:15:00.000Z';
  const endedAt = '2026-06-15T08:45:00.000Z';
  const setClock = (timestamp: string) => {
    workspace.env.NODE_OPTIONS = '--import=' + clockImport(timestamp);
  };

  setClock(startedAt);
  workspace.run('start');
  writeFileSync(join(workspace.repo, 'saved.txt'), 'new content\n');
  setClock(endedAt);
  workspace.run('stop');

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const html = await (await fetch(recapAddress(history, address))).text();
    const timestamps = [...html.matchAll(/(Started|Ended) <time datetime="([^"]+)">[^<]+<\/time>/g)]
      .map(([, label, datetime]) => [label, datetime]);
    assert.deepEqual(timestamps, [['Started', startedAt], ['Ended', endedAt]]);
    assert.match(html, /Session Changes show the differences in saved file contents between the start and end of the session\./);
  });
});

test('a pure rename and a binary addition appear in the recap without changing the line totals', async (t) => {
  const workspace = fixture(t);
  writeFileSync(join(workspace.repo, 'original.txt'), 'original content\n');
  workspace.run('start');
  renameSync(join(workspace.repo, 'original.txt'), join(workspace.repo, 'renamed.txt'));
  writeFileSync(join(workspace.repo, 'image.bin'), Buffer.from([0, 255, 1, 0]));
  assert.match(workspace.run('stop'), /2 files changed · \+0 lines · −0 lines/);

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const html = await (await fetch(recapAddress(history, address))).text();
    assert.match(html, /original\.txt .*renamed to.*renamed\.txt/);
    assert.match(html, /image\.bin/);
    assert.match(html, /aria-label="Unavailable"/);

    const download = html.match(/href="([^"]+\.png\?download=1)"/)?.[1];
    assert.ok(download);
    const response = await fetch(new URL(download, address));
    assert.equal(response.status, 200);
    const image = await loadImage(Buffer.from(await response.arrayBuffer()));
    const context = createCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    for (const [top, bottom, foreground] of lineTotalBands) {
      assertForeground(context, top, bottom, foreground);
    }
  });
});

test('Git attributes identify binary files even when their bytes resemble text', async (t) => {
  const workspace = fixture(t);
  writeFileSync(join(workspace.repo, '.gitattributes'), '*.dat binary\n');
  writeFileSync(join(workspace.repo, 'asset.dat'), 'before\n');
  workspace.run('start');
  writeFileSync(join(workspace.repo, 'asset.dat'), 'after\nalso after\n');
  assert.match(workspace.run('stop'), /1 file changed · \+0 lines · −0 lines/);

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const html = await (await fetch(recapAddress(history, address))).text();
    assert.match(html, /asset\.dat/);
    assert.match(html, /aria-label="Unavailable"/);
  });
});

test('a developer can delete a mistaken recording from its recap', async (t) => {
  const workspace = fixture(t);
  workspace.run('start');
  workspace.run('stop');

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const recap = recapAddress(history, address);
    const html = await (await fetch(recap)).text();
    const action = html.match(/action="([^"]+\/delete)"/)?.[1];
    const token = html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
    assert.ok(action && token);
    const deletion = new URL(action, address);

    const rejected = await fetch(deletion, { method: 'POST', body: new URLSearchParams({ token: 'invalid' }) });
    assert.equal(rejected.status, 403);
    assert.equal((await fetch(recap)).status, 200);

    const response = await fetch(deletion, { method: 'POST', body: new URLSearchParams({ token }) });
    const empty = await response.text();
    assert.match(empty, /No sessions yet/);
    assert.match(empty, /codelap start/);
    assert.match(empty, /codelap stop/);
    assert.equal((await fetch(recap)).status, 404);
  });
});

test('a saved recap previews and downloads the same transparent portrait PNG', async (t) => {
  const repositoryName = 'payments-api-with-a-long-repository-name-for-a-shared-session-card';
  const workspace = fixture(t, repositoryName);
  writeFileSync(join(workspace.repo, 'old.txt'), 'old line\n'.repeat(9367));
  workspace.run('start');
  unlinkSync(join(workspace.repo, 'old.txt'));
  writeFileSync(join(workspace.repo, 'tax.txt'), 'new line\n'.repeat(12845));
  workspace.run('stop');

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const html = await (await fetch(recapAddress(history, address))).text();
    assert.match(html, /\+12,845</);
    assert.match(html, /−9,367</);
    const preview = html.match(/src="([^"]+\.png)"[^>]* width="540" height="960"/)?.[1];
    const download = html.match(/href="([^"]+\.png\?download=1)"/)?.[1];
    assert.ok(preview, 'Expected portrait dimensions on the recap preview');
    assert.ok(download);

    const response = await fetch(new URL(preview, address));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('content-disposition'), null);
    const png = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const image = await loadImage(png);
    assert.equal(image.width, 540);
    assert.equal(image.height, 960);
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    for (const [x, y, width, height] of [
      [0, 0, 540, 32], [0, 928, 540, 32], [0, 0, 32, 960], [508, 0, 32, 960],
      [0, 196, 540, 20], [0, 371, 540, 20], [0, 538, 540, 20], [0, 715, 540, 40],
    ]) {
      const pixels = context.getImageData(x, y, width, height).data;
      assert.ok(pixels.every((value, index) => index % 4 !== 3 || value === 0),
        `Expected transparency in the margins and gaps at (${x}, ${y})`);
    }
    for (const [top, bottom, foreground] of [
      [32, 196, 'white'], [216, 263, 'white'], [391, 437, 'white'],
      [558, 610, 'white'], [610, 715, 'white'], [755, 928, 'white'],
      ...lineTotalBands,
    ] as const) {
      assertForeground(context, top, bottom, foreground);
    }

    const attachment = await fetch(new URL(download, address));
    assert.equal(attachment.status, 200);
    assert.equal(attachment.headers.get('content-type'), 'image/png');
    assert.match(attachment.headers.get('content-disposition') ?? '',
      /^attachment; filename="activity-payments-api-with-a-long-repository-name-for-a-shared-sessio-[a-f0-9]{8}\.png"$/);
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), png);
  });
});

test('Activity History applies repository and inclusive local start date filters and restores them after a recap', async (t) => {
  const workspace = fixture(t, 'checkout-api');
  const second = fixture(t, 'docs');
  second.env.CODELAP_DATA_DIR = workspace.data;
  workspace.env.TZ = 'America/New_York';
  second.env.TZ = workspace.env.TZ;
  const record = (checkout: typeof workspace, started: string, ended: string) => {
    const start = runAt(checkout, 'start', started);
    assert.match(start, /Started/);
    const stop = runAt(checkout, 'stop', ended);
    assert.match(stop, /Stopped/);
  };

  record(workspace, '2026-03-08T04:59:00Z', '2026-03-08T05:01:00Z');
  record(workspace, '2026-03-08T05:00:00Z', '2026-03-08T05:25:00Z');
  record(second, '2026-03-08T16:00:00Z', '2026-03-08T16:17:00Z');
  record(workspace, '2026-03-09T03:59:00Z', '2026-03-09T04:23:00Z');
  record(workspace, '2026-03-09T04:00:00Z', '2026-03-09T04:30:00Z');

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    assert.deepEqual(historyStartTimes(history), [
      '2026-03-09T04:00:00.000Z', '2026-03-09T03:59:00.000Z', '2026-03-08T16:00:00.000Z',
      '2026-03-08T05:00:00.000Z', '2026-03-08T04:59:00.000Z',
    ]);
    const repository = history.match(/<option value="([^"]+)">checkout-api<\/option>/)?.[1];
    assert.ok(repository, 'Expected a Session Repository option');
    assert.match(history, /<form[^>]*method="get"[^>]*action="\/"/);
    assert.match(history, /type="date" name="from"/);
    assert.match(history, /type="date" name="to"/);

    const selection = new URLSearchParams({ repository, from: '2026-03-08', to: '2026-03-08' });
    const url = new URL('?' + selection, address);
    const filtered = await (await fetch(url)).text();
    assert.deepEqual(historyStartTimes(filtered), ['2026-03-09T03:59:00.000Z', '2026-03-08T05:00:00.000Z']);
    assert.ok(filtered.includes('value="' + repository + '" selected'));
    assert.match(filtered, /name="from" value="2026-03-08"/);
    assert.match(filtered, /name="to" value="2026-03-08"/);

    const recap = await (await fetch(recapAddress(filtered, address))).text();
    const returned = await (await fetch(recapBackAddress(recap, address))).text();
    assert.deepEqual(historyStartTimes(returned), historyStartTimes(filtered));

    const clearHref = filtered.match(/href="([^"]+)">Clear filters<\/a>/)?.[1];
    assert.ok(clearHref);
    const cleared = await (await fetch(new URL(clearHref, address))).text();
    assert.deepEqual(historyStartTimes(cleared), historyStartTimes(history));

    url.searchParams.set('to', '2026-03-07');
    const noMatches = await (await fetch(url)).text();
    assert.match(noMatches, /No sessions match these filters/);
    assert.doesNotMatch(noMatches, /No sessions yet/);
  });
});

function clockImport(timestamp: string): string {
  return 'data:text/javascript,' + encodeURIComponent('Date.now = () => Date.parse(' + JSON.stringify(timestamp) + ');');
}

function runAt(workspace: ReturnType<typeof fixture>, command: 'start' | 'stop', timestamp: string): string {
  return execFileSync(process.execPath, ['--import', clockImport(timestamp), cli, command], {
    cwd: workspace.repo, env: workspace.env, encoding: 'utf8',
  }).trim();
}

function historyStartTimes(html: string): string[] {
  return [...html.matchAll(/<time datetime="([^"]+)"/g)].map((match) => match[1]);
}

test('legacy recaps stay browsable and distinct from same-named checkouts after an upgrade', async (t) => {
  const workspace = fixture(t, 'checkout');
  const second = fixture(t, 'checkout');
  workspace.env.TZ = 'UTC';
  second.env.TZ = workspace.env.TZ;
  second.env.CODELAP_DATA_DIR = workspace.data;
  workspace.env.NODE_OPTIONS = '--import=' + clockImport('2026-03-11T12:00:00Z');
  const legacyId = 'a1234567-abcd-1234-dead-123456789abc';
  mkdirSync(workspace.data);
  {
    using legacyData = new DatabaseSync(join(workspace.data, 'activity.sqlite'));
    legacyData.exec(`
      CREATE TABLE session_recaps (
        id TEXT PRIMARY KEY,
        repository_name TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        stopped_at INTEGER NOT NULL,
        files_changed INTEGER NOT NULL,
        lines_added INTEGER NOT NULL,
        lines_removed INTEGER NOT NULL,
        files TEXT NOT NULL
      ) STRICT;
      INSERT INTO session_recaps VALUES ('${legacyId}', 'checkout', 1772827200000, 1772827260000, 0, 0, 0, '[]');
    `);
  }

  await withDashboard(workspace, async (address) => {
    const legacyUrl = new URL('sessions/' + legacyId, address);
    const legacyBefore = await fetch(legacyUrl);
    assert.equal(legacyBefore.status, 200);
    assert.match(await legacyBefore.text(), /<h1>checkout<\/h1>/);

    runAt(workspace, 'start', '2026-03-07T16:00:00Z');
    runAt(workspace, 'stop', '2026-03-07T16:21:00Z');
    runAt(second, 'start', '2026-03-08T16:00:00Z');
    runAt(second, 'stop', '2026-03-08T16:09:00Z');

    const history = await (await fetch(address)).text();
    assert.deepEqual(historyStartTimes(history), [
      '2026-03-08T16:00:00.000Z', '2026-03-07T16:00:00.000Z', '2026-03-06T20:00:00.000Z',
    ]);
    const options = [...history.matchAll(/<option value="([^"]+)">checkout — ([^<]+)<\/option>/g)];
    const checkouts = [
      [realpathSync.native(workspace.repo), '2026-03-07T16:00:00.000Z'],
      [realpathSync.native(second.repo), '2026-03-08T16:00:00.000Z'],
      ['Checkout unknown', '2026-03-06T20:00:00.000Z'],
    ];
    assert.equal(options.length, checkouts.length);
    for (const [context, startTime] of checkouts) {
      const id = options.find(([, , label]) => label === context)?.[1];
      assert.ok(id, `Expected a repository option labeled checkout — ${context}`);
      const query = new URLSearchParams({ repository: id });
      assert.ok(!decodeURIComponent(query.toString()).includes(context));
      const filtered = await (await fetch(new URL('?' + query, address))).text();
      assert.deepEqual(historyStartTimes(filtered), [startTime]);
    }
    assert.equal((await fetch(legacyUrl)).status, 200);

    const currentWeek = await (await fetch(historyLink(history, 'Weekly review', address))).text();
    const weekUrl = historyLink(currentWeek, 'Previous week', address);
    const week = await (await fetch(weekUrl)).text();
    assert.match(week, /<dt>Recorded time<\/dt><dd>31m 0s<\/dd>/);
    assert.match(week, /<dt>Sessions<\/dt><dd>3<\/dd>/);
    assert.deepEqual(historyStartTimes(week), historyStartTimes(history));
    const breakdown = weeklyBreakdown(week);
    assert.deepEqual(breakdown.sort(), [
      ['checkout', realpathSync.native(workspace.repo), '21m 0s', '1'],
      ['checkout', realpathSync.native(second.repo), '9m 0s', '1'],
      ['checkout', 'Checkout unknown', '1m 0s', '1'],
    ].sort());

    const checkout = options.find(([, , context]) => context === realpathSync.native(second.repo))?.[1];
    assert.ok(checkout);
    const filteredUrl = historyFormAddress(week, { repository: checkout }, address);
    const filtered = await (await fetch(filteredUrl)).text();
    assert.deepEqual(historyStartTimes(filtered), ['2026-03-08T16:00:00.000Z']);
    assert.match(filtered, /<dt>Recorded time<\/dt><dd>9m 0s<\/dd>/);
    assert.match(filtered, /<dt>Sessions<\/dt><dd>1<\/dd>/);
    assert.deepEqual(weeklyBreakdown(filtered), [['checkout', realpathSync.native(second.repo), '9m 0s', '1']]);
    assert.ok(filtered.includes('value="' + checkout + '" selected'));

    const recap = await (await fetch(recapAddress(filtered, address))).text();
    const backAddress = recapBackAddress(recap, address);
    assert.equal(backAddress.href, filteredUrl.href);
    assert.equal(await (await fetch(backAddress)).text(), filtered);

    const earlier = await (await fetch(historyLink(filtered, 'Previous week', address))).text();
    assert.ok(earlier.includes('value="' + checkout + '" selected'));
    assert.match(earlier, /No sessions for this repository this week/);
    assert.equal(historyLink(earlier, 'Next week', address).href, filteredUrl.href);
    assert.equal(historyLink(filtered, 'Clear filters', address).href, weekUrl.href);
  });
});

function weeklyBreakdown(html: string): string[][] {
  const table = html.match(/<table[^>]+aria-label="Weekly breakdown by repository"[^>]*>([\s\S]*?)<\/table>/)?.[1];
  assert.ok(table, 'Expected a weekly repository breakdown');
  return [...table.matchAll(/<th scope="row">([^<]+)\s*(?:<span class="repo-context">([^<]*)<\/span>)?\s*<\/th>\s*<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>([^<]+)<\/td>/g)]
    .map(([, name, context, time, count]) => [name.trim(), context ?? '', time, count]);
}

function historyLink(html: string, label: string, address: string): URL {
  return dashboardLinkAddress(html, new RegExp('<a[^>]+href="([^"]+)"[^>]*>' + label + '</a>'), address);
}

function historyFormAddress(html: string, values: Record<string, string>, address: string): URL {
  const form = html.match(/<form[^>]+method="get" action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/);
  assert.ok(form, 'Expected an Activity History filter form');
  const url = new URL(form[1], address);
  const fields = new URLSearchParams(values);
  for (const [, name, value] of form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]+)">/g)) {
    fields.set(name, value);
  }
  url.search = fields.toString();
  return url;
}

test('weekly Activity History totals the listed sessions by their local start week and keeps empty weeks browsable', async (t) => {
  const workspace = fixture(t, 'checkout-api');
  const second = fixture(t, 'docs');
  workspace.env.TZ = 'America/New_York';
  second.env.TZ = workspace.env.TZ;
  second.env.CODELAP_DATA_DIR = workspace.data;
  workspace.env.NODE_OPTIONS = '--import=' + clockImport('2026-03-09T03:59:59Z');

  runAt(workspace, 'start', '2026-03-02T05:00:00Z');
  writeFileSync(join(workspace.repo, 'new.txt'), 'saved change\n');
  runAt(workspace, 'stop', '2026-03-02T05:25:00Z');
  runAt(workspace, 'start', '2026-03-09T03:55:00Z');
  assert.match(runAt(workspace, 'stop', '2026-03-09T04:25:00Z'), /0 files changed/);
  runAt(second, 'start', '2026-03-09T04:00:00Z');
  runAt(second, 'stop', '2026-03-09T04:10:00Z');

  await withDashboard(workspace, async (address) => {
    const history = await (await fetch(address)).text();
    const weekUrl = historyLink(history, 'Weekly review', address);
    const week = await (await fetch(weekUrl)).text();
    assert.match(week, /2026-03-02 to 2026-03-08/);
    assert.match(week, /<dt>Recorded time<\/dt><dd>55m 0s<\/dd>/);
    assert.match(week, /<dt>Sessions<\/dt><dd>2<\/dd>/);
    assert.match(week, /full recorded time.*local start date/i);
    assert.deepEqual(historyStartTimes(week), ['2026-03-09T03:55:00.000Z', '2026-03-02T05:00:00.000Z']);
    assert.deepEqual(weeklyBreakdown(week), [['checkout-api', '', '55m 0s', '2']]);

    const previous = await (await fetch(historyLink(week, 'Previous week', address))).text();
    assert.match(previous, /2026-02-23 to 2026-03-01/);
    assert.match(previous, /<dt>Recorded time<\/dt><dd>0s<\/dd>/);
    assert.match(previous, /<dt>Sessions<\/dt><dd>0<\/dd>/);
    assert.match(previous, /No sessions this week/);
    assert.deepEqual(historyStartTimes(previous), []);
    assert.equal(historyLink(previous, 'Next week', address).href, weekUrl.href);

    const next = await (await fetch(historyLink(week, 'Next week', address))).text();
    assert.match(next, /2026-03-09 to 2026-03-15/);
    assert.match(next, /<dt>Recorded time<\/dt><dd>10m 0s<\/dd>/);
    assert.match(next, /<dt>Sessions<\/dt><dd>1<\/dd>/);
    assert.deepEqual(historyStartTimes(next), ['2026-03-09T04:00:00.000Z']);
  });
});

test('Activity History remembers the selected dates and week when switching views and opening recaps', async (t) => {
  const workspace = fixture(t);
  workspace.env.TZ = 'UTC';
  workspace.env.NODE_OPTIONS = '--import=' + clockImport('2026-03-11T12:00:00Z');
  runAt(workspace, 'start', '2026-03-04T16:00:00Z');
  runAt(workspace, 'stop', '2026-03-04T16:30:00Z');
  runAt(workspace, 'start', '2026-03-10T16:00:00Z');
  runAt(workspace, 'stop', '2026-03-10T16:15:00Z');

  await withDashboard(workspace, async (address) => {
    const filtered = await (await fetch(new URL('?from=2026-03-10&to=2026-03-10', address))).text();
    assert.deepEqual(historyStartTimes(filtered), ['2026-03-10T16:00:00.000Z']);
    const week = await (await fetch(historyLink(filtered, 'Weekly review', address))).text();
    const previousUrl = historyLink(week, 'Previous week', address);
    const previous = await (await fetch(previousUrl)).text();
    assert.deepEqual(historyStartTimes(previous), ['2026-03-04T16:00:00.000Z']);
    assert.match(previous, /<dt>Recorded time<\/dt><dd>30m 0s<\/dd>/);
    assert.doesNotMatch(previous, /Clear filters/);
    const weeklyRecap = await (await fetch(recapAddress(previous, address))).text();
    assert.equal(recapBackAddress(weeklyRecap, address).href, previousUrl.href);

    const restoredUrl = historyLink(previous, 'Session history', address);
    const restored = await (await fetch(restoredUrl)).text();
    assert.deepEqual(historyStartTimes(restored), ['2026-03-10T16:00:00.000Z']);
    assert.match(restored, /type="date" name="from" value="2026-03-10"/);
    assert.match(restored, /type="date" name="to" value="2026-03-10"/);
    assert.equal(historyLink(restored, 'Weekly review', address).href, previousUrl.href);
    const historyRecap = await (await fetch(recapAddress(restored, address))).text();
    assert.equal(recapBackAddress(historyRecap, address).href, restoredUrl.href);

    const repository = previous.match(/<option value="([a-f0-9]{64})">/)?.[1];
    assert.ok(repository, 'Expected a Session Repository option');
    const narrowedWeek = await (await fetch(historyFormAddress(previous, { repository }, address))).text();
    assert.ok(narrowedWeek.includes('value="' + repository + '" selected'));
    assert.equal(historyLink(narrowedWeek, 'Clear filters', address).href, previousUrl.href);

    const editedDates = historyFormAddress(restored, { repository: '', from: '2026-03-04', to: '2026-03-04' }, address);
    const edited = await (await fetch(editedDates)).text();
    assert.deepEqual(historyStartTimes(edited), ['2026-03-04T16:00:00.000Z']);
    const cleared = await (await fetch(historyLink(edited, 'Clear filters', address))).text();
    assert.deepEqual(historyStartTimes(cleared), ['2026-03-10T16:00:00.000Z', '2026-03-04T16:00:00.000Z']);
    assert.match(await (await fetch(historyLink(cleared, 'Weekly review', address))).text(), /2026-03-02 to 2026-03-08/);
  });
});
