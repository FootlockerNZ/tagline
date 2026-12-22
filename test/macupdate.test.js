const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const mu = require('../src/macupdate');

const mac = { skip: process.platform !== 'darwin' };
const makeApp = (root, version) => {
  const bundle = path.join(root, 'Tagline.app');
  fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Contents', 'MacOS', 'Tagline'), version, { mode: 0o755 });
  return bundle;
};
const versionOf = (bundle) => fs.readFileSync(path.join(bundle, 'Contents', 'MacOS', 'Tagline'), 'utf8');
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tagline-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const apps = path.join(root, 'Applications');
  const next = path.join(root, 'next');
  fs.mkdirSync(apps);
  fs.mkdirSync(next);
  return { root, apps, next, bundle: makeApp(apps, 'old') };
}

test('bundleOf finds the .app from its executable', () => {
  assert.equal(mu.bundleOf('/Applications/Tagline.app/Contents/MacOS/Tagline'), '/Applications/Tagline.app');
});

test('stage, swap and cleanup replace the app and leave nothing behind', mac, async (t) => {
  const { root, apps, next, bundle } = setup(t);
  const zip = path.join(root, 'update.zip');
  execFileSync('/usr/bin/ditto', ['-ck', '--keepParent', makeApp(next, 'new'), zip]);
  const staged = await mu.stage(zip, bundle, 'Tagline');
  assert.equal(versionOf(bundle), 'old');
  mu.swap(staged);
  assert.equal(versionOf(bundle), 'new');
  await mu.cleanup(bundle);
  assert.deepEqual(fs.readdirSync(apps), ['Tagline.app']);
});

test('stage clears up after a bad download and leaves the app alone', mac, async (t) => {
  const { root, apps, bundle } = setup(t);
  const zip = path.join(root, 'update.zip');
  fs.writeFileSync(zip, 'not a zip');
  await assert.rejects(mu.stage(zip, bundle, 'Tagline'));
  assert.deepEqual(fs.readdirSync(apps), ['Tagline.app']);
  assert.equal(versionOf(bundle), 'old');
});

test('swap puts the old app back when the new one is missing', (t) => {
  const { apps, bundle } = setup(t);
  const dir = path.join(apps, '.tagline-update-x');
  fs.mkdirSync(dir);
  assert.throws(() => mu.swap({ dir, fresh: path.join(dir, 'Tagline.app'), bundle }));
  assert.equal(versionOf(bundle), 'old');
});

test('canReplace says no when the folder is read-only', mac, (t) => {
  const { apps, bundle } = setup(t);
  assert.equal(mu.canReplace(bundle), true);
  fs.chmodSync(apps, 0o555);
  assert.equal(mu.canReplace(bundle), false);
  fs.chmodSync(apps, 0o755);
});
