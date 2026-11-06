// Build a Claerbout app (README.md) with @electron/packager from its config,
// and install it or zip it.
//
//   node package.mjs --config app/knuth.json            # your own copy, into /Applications
//   node package.mjs --config app/knuth.json --install ~/K.app
//   node package.mjs --config app/knuth.json --zip out/ --arch arm64,x64
//                                                       # the deploy: download zips
//   node package.mjs --config app/knuth.json --web dist ...
//                                                       # the page from a site build
//   node package.mjs --config app/knuth.json --install-script public/install
//                                                       # render the install line only
//
// The app leaves Electron's framework out (286 of its 288 MB), so a zip is
// a few megabytes, one per processor. Whoever gets it completes it with
// complete.sh, which clones the framework from an installed Claerbout app
// on the same Electron version or downloads Electron's release: the
// install line before moving it into place, or the app itself on its first
// launch (launcher.swift), when it came from a page's download button.
// Needs swiftc (Apple's command-line tools). An installed copy from here
// is complete.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { compileLauncher } from './launcher.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const electronVersion = require('electron/package.json').version;
const Commands = require('./commands.js');

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return fallback;
  const value = process.argv[at + 1];
  return value && !value.startsWith('--') ? value : true;
}

function fail(message) {
  console.error(`package.mjs: ${message}`);
  process.exit(1);
}

const configPath = option('config', null);
if (typeof configPath !== 'string') fail('--config <app.json> names the app to build');
const configDir = path.dirname(path.resolve(configPath));
const config = JSON.parse(readFileSync(configPath, 'utf8'));
for (const key of ['name', 'id', 'envPrefix', 'scheme', 'icon']) {
  if (!config[key]) fail(`the config needs "${key}"`);
}
if (!config.package && !config.web) fail('the config needs "package" (a Python package holding the page) or "web" (the page)');
// The app's commands (commands.js): each a script inside the page.
let commands = [];
try {
  commands = Commands.read(config);
} catch (error) {
  fail(error.message);
}

// The build this is: CLAERBOUT_BUILD, else the commit (the deploy's
// GITHUB_SHA, or the working directory's HEAD), else "local". It is the
// identity an installed app compares with the site's latest.json
// (update.js): the site's build differs → an update. The time is for
// people.
function buildId() {
  if (process.env.CLAERBOUT_BUILD) return process.env.CLAERBOUT_BUILD;
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'local';
  } catch {
    return 'local';
  }
}
const buildStamp = buildId();
const built = new Date().toISOString();

// The app's version: the environment's, else the package.json beside the
// config or in its parent (an app repository's own).
const version =
  process.env.APP_VERSION ||
  [configDir, path.dirname(configDir)]
    .map((dir) => path.join(dir, 'package.json'))
    .filter(existsSync)
    .map((file) => JSON.parse(readFileSync(file, 'utf8')).version)
    .find(Boolean) ||
  '0.0.0';

// MARK: - The install line, rendered from its template

const installScriptTo = option('install-script', null);
if (installScriptTo) {
  if (typeof installScriptTo !== 'string') fail('--install-script <file> names where to write it');
  if (!config.site) fail('the config needs "site" (the URL the install line downloads from)');
  const elsewhere = config.elsewhere ? ` ${config.elsewhere}` : '';
  const rendered = readFileSync(path.join(here, 'install.template'), 'utf8')
    .replaceAll('@NAME@', config.name)
    .replaceAll('@PREFIX@', config.envPrefix)
    .replaceAll('@SITE@', config.site)
    .replaceAll('@ELSEWHERE@', elsewhere);
  mkdirSync(path.dirname(path.resolve(installScriptTo)), { recursive: true });
  writeFileSync(installScriptTo, rendered, { mode: 0o755 });
  console.log(`wrote ${installScriptTo}`);
  if (!option('zip', null) && !option('install', null)) process.exit(0);
}

// MARK: - What to build, and where

// The page: a site build named with --web (a command-line path, so relative
// to the working directory), else the config's `web` folder (relative to
// the config), else the package's own web/ folder.
const devPython = path.resolve(configDir, config.devPython ?? '.');
const packageDir = config.package ? path.join(devPython, config.package) : null;
const webOption = option('web', null);
const web = typeof webOption === 'string'
  ? path.resolve(webOption)
  : path.resolve(configDir, config.web ?? (packageDir ? path.join(packageDir, 'web') : ''));
// What the page folder must hold follows the Pythons offered: the page
// itself where it is served from the bundle ("browser"), the setup page
// where uv's first launch shows it ("uv"). An app whose engine serves
// its pages (ManimLive, uv alone) carries only the setup page; one with
// no Python (Plass, browser alone) carries only the page.
const pythonsOffered = Array.isArray(config.pythons) && config.pythons.length > 0 ? config.pythons : ['uv', 'browser'];
if (pythonsOffered.includes('browser') && !existsSync(path.join(web, 'index.html'))) fail(`no page at ${web}`);
if (pythonsOffered.includes('uv') && !existsSync(path.join(web, config.setupPage ?? 'setup.html'))) {
  fail(`no setup page at ${web}`);
}
// Top-level entries of the site that are not part of the page (the
// install line and the app download live beside it).
const webExclude = Array.isArray(config.webExclude) ? config.webExclude : ['install', 'app'];
for (const command of commands) {
  if (!existsSync(path.join(web, command.main))) fail(`the ${command.name} command's script is not in the page: ${path.join(web, command.main)}`);
}

const archs = String(option('arch', process.arch)).split(',');
const zipTo = option('zip', null);
let installTo = option('install', null);
if (!zipTo && !installTo) installTo = true;
if (installTo === true) {
  installTo = existsSync('/Applications') && isWritable('/Applications')
    ? `/Applications/${config.name}.app`
    : path.join(os.homedir(), 'Applications', `${config.name}.app`);
}
if (installTo && !installTo.endsWith('.app')) fail(`the install target must end in .app (got ${installTo})`);
if (installTo && archs.length !== 1) fail('install one architecture at a time');

function isWritable(dir) {
  try {
    execFileSync('test', ['-w', dir]);
    return true;
  } catch {
    return false;
  }
}

const build = path.join(configDir, 'build');
const stage = path.join(build, 'stage');
rmSync(stage, { recursive: true, force: true });

// The shell, with the app's config beside it as app.json.
const appDir = path.join(stage, 'app');
mkdirSync(appDir, { recursive: true });
for (const file of ['main.js', 'preload.js', 'update.js', 'autosave.js', 'history.js', 'close-guard.js', 'default-for.js']) cpSync(path.join(here, file), path.join(appDir, file));
// The shell's own pages (the history view), served under /_claerbout/.
cpSync(path.join(here, 'history'), path.join(appDir, 'history'), { recursive: true });
cpSync(configPath, path.join(appDir, 'app.json'));
// The engine's requirements file (an exact export of the app's lockfile,
// say) rides beside the config; main.js reads it there when packaged.
if (config.engine?.requirementsFile) {
  const requirements = path.resolve(configDir, config.engine.requirementsFile);
  if (!existsSync(requirements)) fail(`no requirements file at ${requirements}`);
  cpSync(requirements, path.join(appDir, 'requirements.txt'));
}
writeFileSync(
  path.join(appDir, 'package.json'),
  JSON.stringify({ name: config.package ?? config.name.toLowerCase(), productName: config.name, version, build: buildStamp, built, main: 'main.js' }, null, 2),
);

// The bundle's resources: a Python package (the engine's code, with the
// page inside it), or just the page. No Python does — the first launch
// installs one (uv) or the page runs without (Pyodide, or nothing).
const extraResource = [];
const notCompiled = (source) => !/(__pycache__|\.pyc$)/.test(source);
const notExcluded = (root) => (source) => !webExclude.includes(path.relative(root, source).split(path.sep)[0]);
if (packageDir) {
  const python = path.join(stage, 'python');
  const packageWeb = path.join(packageDir, 'web');
  cpSync(packageDir, path.join(python, config.package), {
    recursive: true,
    filter: (source) => notCompiled(source) && source !== packageWeb && !source.startsWith(packageWeb + path.sep),
  });
  cpSync(web, path.join(python, config.package, 'web'), { recursive: true, filter: notExcluded(web) });
  extraResource.push(python);
} else {
  const pageDir = path.join(stage, 'web');
  cpSync(web, pageDir, { recursive: true, filter: notExcluded(web) });
  extraResource.push(pageDir);
}

// The app icon, from a PNG (512 px or larger).
const iconSource = path.resolve(configDir, config.icon);
const iconset = path.join(stage, 'AppIcon.iconset');
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  execFileSync('sips', ['-z', `${size}`, `${size}`, iconSource, '--out', path.join(iconset, `icon_${size}x${size}.png`)]);
  if (size * 2 <= 512) {
    execFileSync('sips', ['-z', `${size * 2}`, `${size * 2}`, iconSource, '--out', path.join(iconset, `icon_${size}x${size}@2x.png`)]);
  }
}
execFileSync('sips', ['-z', '1024', '1024', iconSource, '--out', path.join(iconset, 'icon_512x512@2x.png')]);
const icon = path.join(stage, 'AppIcon.icns');
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', icon]);

// Document types as the config declares them; an app is an alternate
// handler unless its config says otherwise, so installing never takes a
// type from the user's editor.
const documentTypes = (config.documentTypes ?? []).map((type) => ({
  CFBundleTypeName: type.name,
  CFBundleTypeRole: type.role ?? 'Editor',
  LSHandlerRank: type.rank ?? 'Alternate',
  ...(type.contentTypes ? { LSItemContentTypes: type.contentTypes } : { CFBundleTypeExtensions: type.extensions }),
}));

const frameworkName = 'Electron Framework.framework';
// What the zips are, for an installed app checking for an update
// (update.js): written as latest.json beside them once every arch is zipped.
const published = { name: config.name, version, build: buildStamp, built, electron: electronVersion, zips: {}, sha256: {} };
for (const arch of archs) {
  const [bundleDir] = await packager({
    dir: appDir,
    out: path.join(build, 'out'),
    overwrite: true,
    platform: 'darwin',
    arch,
    electronVersion,
    name: config.name,
    appBundleId: config.id,
    appVersion: version,
    buildVersion: version,
    appCopyright: config.copyright ?? '',
    icon,
    // No asar: packager writes an asar's integrity digest into Electron's
    // framework binary (Electron 41+) and re-signs it, and a framework
    // changed per app cannot be cloned from a sibling. The same goes for
    // fuses, which are also bits in that binary: none are flipped.
    asar: false,
    extraResource,
    extendInfo: {
      CFBundleDocumentTypes: documentTypes,
      // What the install line reads to find a sibling to clone from.
      ClaerboutElectronVersion: electronVersion,
    },
    quiet: true,
  });
  const bundle = path.join(bundleDir, `${config.name}.app`);
  // The framework's exact bytes, which a sibling's must match to be cloned
  // and Electron's release must match when downloaded.
  const frameworkBinary = path.join(bundle, 'Contents', 'Frameworks', frameworkName, 'Versions', 'A', 'Electron Framework');
  const frameworkHash = createHash('sha256').update(readFileSync(frameworkBinary)).digest('hex');
  execFileSync('/usr/libexec/PlistBuddy', [
    '-c',
    `Add :ClaerboutFrameworkSHA256 string ${frameworkHash}`,
    path.join(bundle, 'Contents', 'Info.plist'),
  ]);
  // The app ships without the framework: take it out, and put the
  // launcher in front of Electron's own executable. A launch that finds no
  // framework completes the app first (launcher.swift).
  const contents = path.join(bundle, 'Contents');
  const frameworkDir = path.join(contents, 'Frameworks', frameworkName);
  const framework = path.join(build, `framework-${arch}`, frameworkName);
  rmSync(path.dirname(framework), { recursive: true, force: true });
  mkdirSync(path.dirname(framework), { recursive: true });
  renameSync(frameworkDir, framework);
  // Every regular file of the framework with its SHA-256, for complete.sh
  // to check a clone or a download against before placing it: the main
  // binary's hash in Info.plist says which Electron; this says the whole
  // framework is that one (Knuth's SHELL_STABILITY.md, item 8). Symbolic
  // links (Versions/Current and the top-level names) are left to the copy.
  const manifest = [];
  for (const entry of readdirSync(framework, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    manifest.push(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${path.relative(framework, file)}`);
  }
  writeFileSync(path.join(contents, 'Resources', 'framework.sha256'), `${manifest.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n')}\n`);
  renameSync(path.join(contents, 'MacOS', config.name), path.join(contents, 'MacOS', `${config.name} Electron`));
  compileLauncher({ arch, out: path.join(contents, 'MacOS', config.name), scratch: build });
  cpSync(path.join(here, 'complete.sh'), path.join(contents, 'Resources', 'complete.sh'));
  // The app's commands: a bin script each, and the script that links them
  // onto PATH (the install line runs it; so does --install below).
  if (commands.length) {
    const pageDir = packageDir ? path.join('python', config.package, 'web') : 'web';
    const binDir = path.join(contents, 'Resources', 'bin');
    mkdirSync(binDir);
    for (const command of commands) {
      writeFileSync(path.join(binDir, command.name), Commands.script({ appName: config.name, name: command.name, main: command.main, pageDir }), { mode: 0o755 });
    }
    cpSync(path.join(here, 'link-commands.sh'), path.join(contents, 'Resources', 'link-commands.sh'));
  }
  // Signatures for what the packager renamed (the helper apps) and the
  // outer bundle, as it ships: without the framework, which keeps
  // Electron's own signature wherever it comes from. Only on Apple
  // silicon, which refuses unsigned code: Electron's x64 release ships
  // unsigned, and an Intel Mac runs it so.
  //
  // Ad hoc unless CLAERBOUT_SIGN names a code-signing certificate in the
  // keychain (a self-signed one will do). An ad-hoc app is known to macOS
  // by its hash, so each build is a new app to its privacy settings and
  // loses what the last one was allowed (a OneDrive folder, say); signed
  // with one certificate, every build is the same app.
  if (arch === 'arm64') {
    const sign = process.env.CLAERBOUT_SIGN || '-';
    const frameworks = path.join(contents, 'Frameworks');
    // Electron's three small frameworks (Mantle, ReactiveObjC, Squirrel)
    // ship with signatures that fail a deep check, which a browser
    // download's Gatekeeper makes: it calls the app "damaged", with no
    // Open Anyway. They are never shared, so they are signed afresh too.
    for (const entry of readdirSync(frameworks).filter((name) => name.endsWith('.app') || name.endsWith('.framework'))) {
      execFileSync('codesign', ['--force', '--sign', sign, path.join(frameworks, entry)]);
    }
    execFileSync('codesign', ['--force', '--sign', sign, bundle]);
    // Deep, as Gatekeeper checks a download.
    execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  }
  console.log(`built ${bundle} (Electron ${electronVersion}, ${arch}, without its framework${arch === 'arm64' && process.env.CLAERBOUT_SIGN ? `, signed by ${process.env.CLAERBOUT_SIGN}` : ''})`);

  if (zipTo) {
    mkdirSync(zipTo, { recursive: true });
    const zip = path.resolve(zipTo, `${config.name}-${arch}.zip`);
    rmSync(zip, { force: true });
    execFileSync('ditto', ['-c', '-k', '--keepParent', bundle, zip]);
    console.log(`zipped ${zip}`);
    published.zips[arch] = path.basename(zip);
    published.sha256[arch] = createHash('sha256').update(readFileSync(zip)).digest('hex');
    // A page's download button: the same app under the plain name, for
    // Apple silicon (Intel Macs use the install line).
    if (arch === 'arm64') {
      const download = path.resolve(zipTo, `${config.name}.app.zip`);
      cpSync(zip, download);
      console.log(`zipped ${download} (the page's download)`);
    }
  }

  if (installTo) {
    // Replacing the bundle of a running app pulls it out from under the
    // windows it opens next.
    let running = false;
    try {
      // macOS may report a path under /private without that prefix.
      const plain = installTo.replace(/^\/private/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      execFileSync('pgrep', ['-f', `^(/private)?${plain}/Contents/MacOS/`], { stdio: 'ignore' });
      running = true;
    } catch {
      // pgrep exits 1 when nothing matches.
    }
    if (running) fail(`${config.name} is open (${installTo}); quit it, then install again`);
    // Replaced wholesale, through a sibling path so a failed copy never
    // leaves no app at all. The framework goes in as a clone of the one
    // this build set aside, as the install line would put it.
    const incoming = `${installTo}.incoming`;
    rmSync(incoming, { recursive: true, force: true });
    mkdirSync(path.dirname(installTo), { recursive: true });
    execFileSync('ditto', [bundle, incoming]);
    execFileSync('cp', ['-Rc', framework, path.join(incoming, 'Contents', 'Frameworks', frameworkName)]);
    rmSync(installTo, { recursive: true, force: true });
    renameSync(incoming, installTo);
    console.log(`installed ${installTo}`);
    if (commands.length) execFileSync(path.join(installTo, 'Contents', 'Resources', 'link-commands.sh'), [installTo], { stdio: 'inherit' });
  }
}


if (zipTo) {
  const latest = path.resolve(zipTo, 'latest.json');
  writeFileSync(latest, `${JSON.stringify(published, null, 2)}\n`);
  console.log(`wrote ${latest} (build ${buildStamp})`);
}
