// An app's commands (commands.js, link-commands.sh): the config's
// `commands` as read (a plain name and a path inside the page, each
// name once; a malformed entry refused, so a build never ships a command
// that cannot run), the bin script package.mjs writes for one (it follows
// the link it was run through back to the bundle and runs the launcher as
// Node on the command's script), and link-commands.sh on a bundle made
// here: a link per command in the folder named, the same again on a
// second run, a file of the same name that is not a link left alone and
// said, the folder made when it is not there, and a bundle with no
// commands nothing to do.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Commands = require('../commands.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const linker = path.join(here, '..', 'link-commands.sh');

test('the config: a plain name and a path inside the page, each once', () => {
  assert.deepEqual(Commands.read({}), []);
  assert.deepEqual(Commands.read({ commands: null }), []);
  assert.deepEqual(Commands.read({ commands: [{ name: ' plass ', main: './cli/plass.mjs' }, { name: 'knuth-run', main: 'bin/run.mjs' }] }), [
    { name: 'plass', main: 'cli/plass.mjs' },
    { name: 'knuth-run', main: 'bin/run.mjs' },
  ]);
  for (const commands of ['plass', {}, [{ main: 'x.mjs' }], [{ name: 'a b', main: 'x.mjs' }], [{ name: '-x', main: 'x.mjs' }], [{ name: 'x' }], [{ name: 'x', main: '/x.mjs' }], [{ name: 'x', main: '../x.mjs' }], [{ name: 'x', main: 'a/../../x.mjs' }], [{ name: 'x', main: 'x.mjs' }, { name: 'x', main: 'y.mjs' }]]) {
    assert.throws(() => Commands.read({ commands }), JSON.stringify(commands));
  }
});

test('the fixture names a command', () => {
  const config = JSON.parse(fs.readFileSync(path.join(here, 'fixture', 'app.json'), 'utf8'));
  assert.deepEqual(Commands.read(config), [{ name: 'fixture-hello', main: 'hello.mjs' }]);
  assert.ok(fs.existsSync(path.join(here, 'fixture', 'web', 'hello.mjs')));
});

test('the bin script runs the launcher as Node on the script, from wherever it is linked', () => {
  const script = Commands.script({ appName: 'Plass', name: 'plass', main: 'cli/plass.mjs', pageDir: 'web' });
  assert.ok(script.startsWith('#!/bin/bash\n'));
  assert.ok(script.includes(`ELECTRON_RUN_AS_NODE=1 exec "$contents/MacOS/"'Plass' "$contents/Resources/"'web/cli/plass.mjs' "$@"`), script);
  assert.ok(script.includes('while [ -L "$self" ]'), script);
  const python = Commands.script({ appName: "Knuth's", name: 'knuth', main: 'bin/run.mjs', pageDir: 'python/knuth/web' });
  assert.ok(python.includes(`"$contents/MacOS/"'Knuth'\\''s' "$contents/Resources/"'python/knuth/web/bin/run.mjs'`), python);
  // Run for real: a bundle whose "launcher" is a script printing what it
  // was given, reached through a link to the bin script.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'claerbout-commands-'));
  const contents = path.join(work, 'Fixture.app', 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(contents, 'MacOS', 'Fixture'), '#!/bin/bash\necho "node=${ELECTRON_RUN_AS_NODE:-} args=$*"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(contents, 'Resources', 'bin', 'fixture-hello'), Commands.script({ appName: 'Fixture', name: 'fixture-hello', main: 'hello.mjs', pageDir: 'web' }), { mode: 0o755 });
  fs.mkdirSync(path.join(work, 'bin'));
  fs.symlinkSync(path.join(contents, 'Resources', 'bin', 'fixture-hello'), path.join(work, 'bin', 'fixture-hello'));
  const out = execFileSync(path.join(work, 'bin', 'fixture-hello'), ['export', 'a b.md'], { encoding: 'utf8' });
  // The script resolves the bundle's real path (macOS's /var is /private/var).
  assert.equal(out, `node=1 args=${path.join(fs.realpathSync(contents), 'Resources', 'web', 'hello.mjs')} export a b.md\n`);
  fs.rmSync(work, { recursive: true, force: true });
});

test('link-commands.sh links each command into the folder, once, leaving a file of the name alone', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'claerbout-link-'));
  const app = path.join(work, 'Fixture.app');
  const bin = path.join(app, 'Contents', 'Resources', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ['fixture-hello', 'fixture-other']) fs.writeFileSync(path.join(bin, name), '#!/bin/bash\n', { mode: 0o755 });
  const target = path.join(work, 'on-path', 'bin');
  const run = (env = {}) => spawnSync('bash', [linker, app], { encoding: 'utf8', env: { ...process.env, CLAERBOUT_BIN: target, ...env } });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.lstatSync(path.join(target, 'fixture-hello')).isSymbolicLink());
  assert.equal(fs.readlinkSync(path.join(target, 'fixture-hello')), path.join(bin, 'fixture-hello'));
  assert.equal(fs.readlinkSync(path.join(target, 'fixture-other')), path.join(bin, 'fixture-other'));
  assert.ok(result.stdout.includes(`Fixture: the fixture-hello command is ${path.join(target, 'fixture-hello')}`), result.stdout);
  assert.ok(result.stdout.includes(`${target} is not on PATH`), result.stdout);
  // Again, with the folder on PATH: the same links, no PATH advice.
  result = run({ PATH: `${target}:${process.env.PATH}` });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(path.join(target, 'fixture-hello')), path.join(bin, 'fixture-hello'));
  assert.ok(!result.stdout.includes('not on PATH'), result.stdout);
  // A file of the name that is not a link is left alone and said.
  fs.unlinkSync(path.join(target, 'fixture-other'));
  fs.writeFileSync(path.join(target, 'fixture-other'), 'mine\n');
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(target, 'fixture-other'), 'utf8'), 'mine\n');
  assert.ok(result.stderr.includes('fixture-other') && result.stderr.includes('left alone'), result.stderr);
  // An app with no commands: nothing to do.
  const bare = path.join(work, 'Bare.app');
  fs.mkdirSync(path.join(bare, 'Contents', 'Resources'), { recursive: true });
  result = spawnSync('bash', [linker, bare], { encoding: 'utf8', env: { ...process.env, CLAERBOUT_BIN: path.join(work, 'never') } });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!fs.existsSync(path.join(work, 'never')));
  fs.rmSync(work, { recursive: true, force: true });
});
