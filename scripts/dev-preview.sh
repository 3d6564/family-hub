#!/usr/bin/env bash
set -euo pipefail

# Run inside the offline development browser container.
: "${FAMILY_HUB_TEST_BROWSER:?Run this in the development browser container}"
export DATABASE_PATH=:memory: PORT=3100 SITE_URL=http://127.0.0.1:3100
node src/server.js &
server=$!
trap 'kill "$server"; wait "$server"' EXIT

node --input-type=module <<'JS'
const url = `${process.env.SITE_URL}/health/ready`;
for (let attempt = 0; attempt < 50; attempt++) {
  try {
    if ((await fetch(url, { signal: AbortSignal.timeout(100) })).ok) process.exit(0);
  } catch {
    // The server might not be listening yet.
  }
  await new Promise(resolve => setTimeout(resolve, 100));
}
throw new Error('Local Family Hub did not become ready.');
JS

node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const profile = await mkdtemp('/tmp/family-hub-preview-');
const browser = spawn(process.env.FAMILY_HUB_TEST_BROWSER, [
  '--headless', '--no-sandbox', '--disable-dev-shm-usage',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, process.env.SITE_URL
], { stdio: 'ignore' });
let socket;
const exited = once(browser, 'close');
// Bound the browser check even if Chromium stops responding.
const deadline = AbortSignal.timeout(10000);
try {
  let target;
  while (!target) {
    deadline.throwIfAborted();
    const port = await readFile(`${profile}/DevToolsActivePort`, 'utf8')
      .then(text => text.split('\n')[0], () => null);
    if (port) {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: deadline });
      target = (await response.json()).find(page => page.url === `${process.env.SITE_URL}/`);
    }
    if (!target) await delay(50, undefined, { signal: deadline });
  }
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open', { signal: deadline });
  socket.send(JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: {
      expression: `(async () => {
        while (!document.querySelector('#setup-new')?.onclick) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        document.querySelector('#setup-new').click();
        return document.querySelector('#setup-account').getClientRects().length > 0;
      })()`,
      awaitPromise: true,
      returnByValue: true
    }
  }));
  const [event] = await once(socket, 'message', { signal: deadline });
  assert.equal(JSON.parse(event.data).result?.result?.value, true,
    'Start new must show the setup account form.');
  console.log('First launch: Start new opened the account form.');
} finally {
  socket?.close();
  browser.kill();
  await exited;
  await rm(profile, { recursive: true, force: true });
}
JS
