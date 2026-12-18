import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = createRequire(import.meta.url).resolve(
  'storybook/internal/bin/dispatcher',
);
const eager = process.argv.includes('--eager');
const targetError = /Cannot find module ['"]\.\/Design\.stories\.js['"]/;
const designGroup = '[role="row"][aria-label^="Design."]';
const previewLink = '[role="row"][aria-label^="Preview."]';

async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) =>
    socket.close((err) => (err ? reject(err) : resolve())),
  );
  return port;
}

async function waitForIndex(base, server) {
  const deadline = Date.now() + 60_000;
  while (
    Date.now() < deadline &&
    server.exitCode === null &&
    server.signalCode === null
  ) {
    try {
      if (
        (
          await fetch(base + '/index.json', {
            signal: AbortSignal.timeout(1000),
          })
        ).ok
      )
        return;
    } catch {
      /* Server has not bound the port yet. */
    }
    await delay(100);
  }
  throw new Error('Storybook did not become ready');
}

async function run() {
  const runs = path.join(root, '.runs');
  await mkdir(runs, { recursive: true });
  const app = await mkdtemp(path.join(runs, 'app-'));
  let server,
    closed,
    browser,
    serverLog = '';
  try {
    await cp(path.join(root, 'app'), app, { recursive: true });
    await copyFile(
      path.join(root, 'package.json'),
      path.join(app, 'package.json'),
    );
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    server = spawn(
      process.execPath,
      [
        cli,
        'dev',
        '--ci',
        '--exact-port',
        '--host',
        '127.0.0.1',
        '-p',
        String(port),
      ],
      {
        cwd: app,
        env: {
          ...process.env,
          CI: 'true',
          STORYBOOK_DISABLE_TELEMETRY: '1',
          DEMO_COMPILATION: eager ? 'eager' : 'default',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    closed = once(server, 'exit');
    for (const stream of [server.stdout, server.stderr])
      stream.on('data', (chunk) => {
        serverLog = (serverLog + chunk).slice(-6000);
      });
    await waitForIndex(base, server);
    browser = await puppeteer.launch({
      headless: !process.argv.includes('--headed'),
      args: process.env.DEMO_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
    });
    const page = await browser.newPage();
    const errors = [];
    const rejections = [];
    await page.exposeFunction('recordDemoRejection', (message) =>
      rejections.push(message),
    );
    await page.evaluateOnNewDocument(() => {
      window.addEventListener('unhandledrejection', (event) => {
        void window.recordDemoRejection(
          String(event.reason?.message ?? event.reason),
        );
      });
    });
    page.on('pageerror', (error) => {
      errors.push(error.message);
      console.log('Browser pageerror:', error.message);
    });
    await page.goto(`${base}/?path=/story/existing--example`);
    const frame = await page.waitForFrame((f) =>
      f.url().includes('/iframe.html'),
    );
    await frame.waitForSelector('::-p-aria(Existing story[role="button"])', {
      visible: true,
    });

    // Keep the current preview bundle on screen while Storybook indexes the new file.
    // Only hold real HMR traffic. Do not change responses, fabricate errors or reload.
    const cdp = await page.createCDPSession();
    const held = [];
    const firstUpdate = Promise.withResolvers();
    cdp.on('Fetch.requestPaused', ({ requestId }) => {
      held.push(requestId);
      firstUpdate.resolve();
    });
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*hot-update*' }],
    });
    const newIndex = page.waitForResponse(async (response) => {
      if (
        new URL(response.url()).pathname !== '/index.json' ||
        response.frame() !== frame
      )
        return false;
      return Boolean((await response.json()).entries?.['design--preview']);
    });
    await copyFile(
      path.join(root, 'new-story/Design.stories.js'),
      path.join(app, 'src/Design.stories.js'),
    );
    await Promise.all([
      newIndex,
      page.waitForSelector(designGroup, { visible: true }),
      Promise.race([
        firstUpdate.promise,
        delay(30_000, null, { ref: false }).then(() => {
          throw Error('No HMR update observed');
        }),
      ]),
    ]);
    console.log('New story indexed; preview HMR response held.');
    // Hover requests a speculative preload just as using the sidebar with a mouse does.
    await page.locator(designGroup).hover();
    await page.locator(designGroup).click();
    await page.locator(previewLink).click();
    // Keep HMR unavailable during the user's selection. The error must come from
    // the page, not from a wait or an HTTP failure manufactured by this script.
    await delay(1200);
    console.log(
      `Selected Design → Preview; releasing ${held.length} held HMR request(s).`,
    );
    await cdp.send('Fetch.disable');
    await frame.waitForSelector('::-p-aria(New preview[role="button"])', {
      visible: true,
    });
    for (const [channel, messages] of Object.entries({
      pageerror: errors,
      unhandledrejection: rejections,
    })) {
      assert.deepEqual(
        messages.filter((message) => !targetError.test(message)),
        [],
        `Unexpected ${channel}`,
      );
      if (eager)
        assert.equal(
          messages.length,
          0,
          `The eager control also reported a ${channel}`,
        );
      else assert.ok(messages.length, `NOT REPRODUCED: no matching ${channel}`);
    }
    console.log(
      eager
        ? 'CONTROL PASSED: preview rendered without a pageerror.'
        : 'REPRODUCED: real pageerror, then preview rendered after HMR.',
    );
  } catch (error) {
    console.error(serverLog);
    throw error;
  } finally {
    try {
      await browser?.close();
    } finally {
      if (server && server.exitCode === null && server.signalCode === null)
        server.kill('SIGTERM');
      if (closed) await closed;
      await rm(app, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }
}

await run();
