// File › New Document, Open… and Open Recent, with and without a window:
// a Mac app stays up after its last window closes, and its menu bar must
// still open things. The shell keeps the recent files itself (preferences),
// so the list is there with no page to ask. Since 0.2.23.
//
//   node test/recent.mjs
import { _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shellDir = path.join(here, '..');
const fixture = path.join(here, 'fixture');
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claerbout-recent-')));
const docs = path.join(work, 'docs');
fs.mkdirSync(path.join(docs, 'other'), { recursive: true });
const note = path.join(docs, 'note.txt');
const twin = path.join(docs, 'other', 'note.txt');
const gone = path.join(docs, 'gone.txt');
for (const file of [note, twin, gone]) fs.writeFileSync(file, 'note\n');

const base = JSON.parse(fs.readFileSync(path.join(fixture, 'app.json'), 'utf8'));
const configFile = path.join(work, 'app.json');
fs.writeFileSync(configFile, JSON.stringify({ ...base, web: path.join(fixture, base.web), icon: path.join(fixture, base.icon) }));

let failed = false;
const check = (ok, message) => {
  if (!ok) {
    failed = true;
    console.error(`recent: FAIL ${message}`);
  }
};

const env = {
  ...process.env,
  CLAERBOUT_APP: configFile,
  FIXTURE_CONFIG_DIR: path.join(work, 'config'),
  FIXTURE_CHOOSE: 'browser',
  FIXTURE_AUTOSAVE_INTERVAL: '3600',
  CLAERBOUT_UV_DIR: path.join(work, 'uv-claerbout'),
  CLAERBOUT_PRESENCE_DIR: path.join(work, 'presence'),
};

async function launch(args) {
  const app = await electron.launch({ args: [shellDir, ...args], env, timeout: 120_000 });
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  // Past the launch's own look for "no window yet" (300 ms after the app
  // is ready, becomeReady), which would open one behind a fast closeAll.
  await page.waitForTimeout(600);
  return app;
}

const fileMenu = (app) =>
  app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((item) => item.label === 'File');
    return file.submenu.items.filter((item) => item.type !== 'separator').map((item) => ({ label: item.label, accelerator: item.accelerator ?? null }));
  });
const recents = (app) =>
  app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((item) => item.label === 'File');
    const recent = file.submenu.items.find((item) => item.label === 'Open Recent');
    return recent.submenu.items.filter((item) => item.type !== 'separator').map((item) => ({ label: item.label, enabled: item.enabled }));
  });
/** Click File › <label>, or File › Open Recent › <label>, with no window given. */
const click = (app, label, inRecent = false) =>
  app.evaluate(
    ({ Menu }, { label, inRecent }) => {
      let menu = Menu.getApplicationMenu().items.find((item) => item.label === 'File').submenu;
      if (inRecent) menu = menu.items.find((item) => item.label === 'Open Recent').submenu;
      menu.items.find((item) => item.label === label).click();
    },
    { label, inRecent },
  );
const urls = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.webContents.getURL()));
const opened = async (app) => (await urls(app)).map((url) => new URL(url).searchParams.get('open'));
async function until(app, count) {
  for (let tries = 0; tries < 100; tries += 1) {
    if ((await urls(app)).filter(Boolean).length === count) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  check(false, `waited for ${count} window(s), there are ${JSON.stringify(await urls(app))}`);
}
async function closeAll(app) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.close()));
  await until(app, 0);
}

// First run: three files opened, then every window closed.
let app = await launch([gone, twin, note]);
try {
  await until(app, 3);
  const items = await fileMenu(app);
  const labels = items.map((item) => item.label);
  check(JSON.stringify(labels.slice(0, 3)) === '["New Document","Open…","Open Recent"]', `the File menu starts ${JSON.stringify(labels.slice(0, 3))}`);
  check(items[0].accelerator === 'CmdOrCtrl+N' && items[1].accelerator === 'CmdOrCtrl+O', `the shortcuts are ${items[0].accelerator} and ${items[1].accelerator}`);
  let list = (await recents(app)).map((item) => item.label);
  check(JSON.stringify([...list].sort()) === JSON.stringify(['Clear Menu', 'gone.txt', 'note.txt — docs', 'note.txt — other']), `Open Recent lists ${JSON.stringify(list)}`);

  await closeAll(app);
  if (process.platform === 'darwin') {
    await click(app, 'New Document');
    await until(app, 1);
    check(JSON.stringify(await opened(app)) === '[null]', `New Document with no window opened ${JSON.stringify(await opened(app))}`);
    await closeAll(app);

    await click(app, 'note.txt — other', true);
    await until(app, 1);
    check(JSON.stringify(await opened(app)) === JSON.stringify([twin]), `Open Recent with no window opened ${JSON.stringify(await opened(app))}, not ${twin}`);
    list = (await recents(app)).map((item) => item.label);
    check(list[0] === 'note.txt — other', `the file just opened is not first: ${JSON.stringify(list)}`);

    // With a window open, another.
    await click(app, 'New Document');
    await until(app, 2);
    await click(app, 'note.txt — docs', true);
    await until(app, 3);
    check((await opened(app)).includes(note), `Open Recent with windows open opened ${JSON.stringify(await opened(app))}`);
    console.log('recent: with no window open, New Document and Open Recent each open one; with windows open, another');
  }
} finally {
  await app.close().catch(() => {});
}

// A relaunch has the list; a file gone since is left out; Clear Menu empties it.
if (process.platform === 'darwin') {
  fs.rmSync(gone);
  app = await launch([]);
  try {
    let list = await recents(app);
    check(JSON.stringify(list.map((item) => item.label)) === '["note.txt — docs","note.txt — other","Clear Menu"]', `after a relaunch Open Recent lists ${JSON.stringify(list)}`);
    await click(app, 'Clear Menu', true);
    list = await recents(app);
    check(JSON.stringify(list) === '[{"label":"Clear Menu","enabled":false}]', `after Clear Menu, Open Recent lists ${JSON.stringify(list)}`);
    console.log('recent: the list outlives a relaunch, drops a file that is gone, and Clear Menu empties it');
  } finally {
    await app.close().catch(() => {});
  }
}

fs.rmSync(work, { recursive: true, force: true });
if (failed) process.exit(1);
console.log('recent: ok');
