import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

function recapAddress(history: string, dashboard: string): URL {
  const path = history.match(/href="(\/sessions\/[a-f0-9-]+)"/)?.[1];
  assert.ok(path);
  return new URL(path, dashboard);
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
    const script = encodeURIComponent(`Date.now = () => Date.parse('${timestamp}');`);
    Object.assign(workspace.env, { NODE_OPTIONS: `--import=data:text/javascript,${script}` });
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
    assert.match(await response.text(), /No sessions yet/);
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
