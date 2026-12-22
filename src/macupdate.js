// Updating Tagline in place on a Mac. Apple's own updater only accepts apps signed with an Apple certificate,
// which Tagline doesn't have, so electron-updater downloads and checksums the new version and this swaps it in.
// original-fs: Electron's fs treats app.asar as a folder, which breaks deleting an old copy of the app.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);

const PREFIX = '.tagline-update-';

// /Applications/Tagline.app/Contents/MacOS/Tagline -> /Applications/Tagline.app
const bundleOf = (exe) => path.resolve(exe, '..', '..', '..');

// Replacing the app needs write access to it and its folder. That's missing when it's opened straight from the
// .dmg, when macOS runs a fresh download from a read-only copy, or when another user installed it.
function canReplace(bundle) {
  try {
    if (!bundle.endsWith('.app')) return false;
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    fs.accessSync(bundle, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// Unpack the downloaded zip next to the app (same disk, so the swap is two quick renames).
async function stage(zip, bundle, exeName) {
  const dir = fs.mkdtempSync(path.join(path.dirname(bundle), PREFIX));
  try {
    await execFile('/usr/bin/ditto', ['-xk', zip, dir]);
    const name = fs.readdirSync(dir).find((f) => f.endsWith('.app'));
    if (!name) throw new Error('No app in the downloaded update.');
    const fresh = path.join(dir, name);
    fs.accessSync(path.join(fresh, 'Contents', 'MacOS', exeName), fs.constants.X_OK);
    return { dir, fresh, bundle };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

// Put the new app where the old one is. If that fails, the old one goes back.
function swap({ dir, fresh, bundle }) {
  const old = path.join(dir, 'old.app');
  fs.renameSync(bundle, old);
  try {
    fs.renameSync(fresh, bundle);
  } catch (err) {
    fs.renameSync(old, bundle);
    throw err;
  }
}

const discard = (staged) => fs.rmSync(staged.dir, { recursive: true, force: true });

// Clear what earlier updates left behind (the replaced app, or an update that never got installed).
async function cleanup(bundle) {
  const parent = path.dirname(bundle);
  const names = await fs.promises.readdir(parent).catch(() => []);
  for (const n of names.filter((f) => f.startsWith(PREFIX)))
    await fs.promises.rm(path.join(parent, n), { recursive: true, force: true }).catch(() => {});
}

module.exports = { bundleOf, canReplace, stage, swap, discard, cleanup };
