import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import '../extension/state.js';

const { applyControl, restoreState, hasAudio } = globalThis.SC01;
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const act = (state, type, params = {}) => applyControl(state, { type, ...params }, 1234);

test('MV3 has only the expected permissions and local entry points', () => {
  const m = JSON.parse(read('extension/manifest.json'));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.permissions.toSorted(), ['alarms', 'offscreen', 'storage']);
  for (const field of ['host_permissions', 'optional_host_permissions', 'optional_permissions', 'content_scripts']) {
    assert.equal(m[field], undefined);
  }
  assert.equal(m.action.default_popup, 'popup.html');
  assert.equal(m.background.service_worker, 'background.js');
  for (const icons of [m.icons, m.action.default_icon]) {
    for (const [size, path] of Object.entries(icons)) {
      const png = readFileSync(new URL('../extension/' + path, import.meta.url));
      assert.equal(png.toString('ascii', 1, 4), 'PNG');
      assert.equal(png.readUInt32BE(16), Number(size));
      assert.equal(png.readUInt32BE(20), Number(size));
    }
  }
});

for (const page of ['docs/index.html', 'extension/popup.html', 'extension/offscreen.html']) {
  test(page + ' loads local assets and parsable scripts', () => {
    const html = read(page);
    // Only a deliberate click in the web console can take the visitor to the repository.
    const link = '<a class="repo-link" href="https://github.com/MiraPhase/stillroom" target="_blank" rel="noopener noreferrer"';
    assert.equal(html.split(link).length - 1, page === 'docs/index.html' ? 1 : 0);
    const refs = [...html.replace(link, '').matchAll(/\b(?:src|href)="([^"]+)"/g)].map(m => m[1]);
    assert.ok(refs.includes(page.endsWith('offscreen.html') ? './offscreen.js' : './app.js'));
    for (const ref of refs) {
      if (ref === 'data:,' && page === 'docs/index.html') continue;
      if (ref === './icons/icon-32.png' && page === 'extension/popup.html') {
        assert.ok(readFileSync(new URL('../extension/' + ref, import.meta.url)).length);
        continue;
      }
      assert.match(ref, /^\.\/[\w-]+\.(js|css)$/);
      const code = read(page.split('/')[0] + '/' + ref);
      if (ref.endsWith('.js')) new Script(code, { filename: ref });
      else assert.doesNotMatch(code, /@import|url\(\s*['"]?(?:https?:)?\/\//i);
    }
  });
}
test('background loads the shared state and offscreen document', () => {
  const code = read('extension/background.js');
  new Script(code);
  assert.match(code, /importScripts\("state\.js"\)/);
  assert.match(code, /getURL\("offscreen\.html"\)/);
});

test('muting preserves the selected mix', () => {
  const state = act(restoreState(), 'select-preset', { id: 1 });
  assert.equal(hasAudio(state), true);
  const muted = act(state, 'toggle-mute');
  assert.equal(hasAudio(muted), false);
  assert.deepEqual(act(muted, 'toggle-mute'), state);
});

test('saved faders survive serialization and further edits', () => {
  const mix = act(restoreState(), 'channel-level', { name: 'rain', value: 0.37 });
  const saved = act(act(mix, 'toggle-store'), 'select-preset', { id: 2 });
  assert.equal(saved.storing, false);
  const edited = act(saved, 'channel-level', { name: 'rain', value: 0.99 });
  const loaded = restoreState(JSON.parse(JSON.stringify(edited)));
  assert.equal(act(loaded, 'select-preset', { id: 2 }).currentMix.rain.level, 0.37);
});

test('timer cycles through four settings and power off clears its deadline', () => {
  let state = restoreState();
  for (const minutes of [15, 30, 60, 0]) {
    state = act(state, 'cycle-timer');
    assert.equal(state.timerMinutes, minutes);
    assert.equal(state.endTimestamp, minutes ? 1234 + minutes * 60000 : 0);
    assert.equal(state.powered, true);
    assert.equal(act(state, 'toggle-power').endTimestamp, 0);
  }
});

test('invalid settings cannot create out-of-range levels or a stray timer', () => {
  const state = restoreState({ version: 1, masterVolume: 2, currentMix: { rain: { level: -1 } },
    timerMinutes: 15, endTimestamp: 123456, powered: false });
  assert.equal(state.masterVolume, 1);
  assert.equal(state.currentMix.rain.level, 0);
  assert.equal(state.timerMinutes, 0);
  assert.equal(state.endTimestamp, 0);
  assert.deepEqual(restoreState({ version: 99 }), restoreState());
});

