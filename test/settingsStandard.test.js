// The Setup drawer's shared parts, as markup: a card's header, the ghost icon button, the tab bar and its icons, and
// a picker named by its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Use Vite's JSX transform so Node can import the same components as the app.
register(new URL(`data:text/javascript,${encodeURIComponent(`
  import { readFile } from 'node:fs/promises';
  import { fileURLToPath } from 'node:url';
  import { transformWithOxc } from ${JSON.stringify(import.meta.resolve('vite'))};

  export async function load(url, context, nextLoad) {
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { jsx: { runtime: 'automatic' } });
    return { format: 'module', source: code, shortCircuit: true };
  }
`)}`));

const { SettingGroup } = await import('../src/features/settings/SettingGroup.jsx');
const { SettingsDrawer, TABS } = await import('../src/features/settings/SettingsDrawer.jsx');
const { Button, IconButton } = await import('../src/components/ui/Button.jsx');
const { Icon } = await import('../src/components/ui/Icon.jsx');
const { Tabs } = await import('../src/components/ui/Tabs.jsx');
const { Picker } = await import('../src/components/ui/Picker.jsx');
const { Field } = await import('../src/components/ui/fields.jsx');
const { useJoint } = await import('../src/state/joint.js');

const render = (type, props, ...children) => renderToStaticMarkup(createElement(type, props, ...children));
const all = (html, re) => [...html.matchAll(re)];
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('a card header holds the title, info button, tag and actions in that order, then the rows', () => {
  const remove = createElement(IconButton, { variant: 'ghost', icon: 'trash', label: 'Remove load 1' });
  const html = render(SettingGroup, { title: 'Load 1', hint: 'What a load is.', tag: '2 kN', actions: remove }, createElement('p', null, 'Row'));
  const head = html.match(/<header class="setting-group__head">(.*)<\/header>/)[1];
  const at = ['<h3>Load 1</h3>', 'class="info"', '<span class="setting-group__tag">2 kN</span>', '<div class="setting-group__actions"><button'].map((s) => head.indexOf(s));
  assert.ok(at.every((i) => i >= 0), at.join());
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.match(head, /aria-label="Remove load 1"/);
  assert.match(html, /<\/header><p>Row<\/p><\/section>$/);
  // without a tag or actions, neither leaves an empty slot
  assert.doesNotMatch(render(SettingGroup, { title: 'Base' }), /setting-group__(tag|actions)/);
  assert.match(render(SettingGroup, { title: 'Plate 2', actions: remove }), /<h3>Plate 2<\/h3><div class="setting-group__actions">/);
});

test('the ghost icon button is borderless by its class, keeps its name and is disabled rather than hidden', () => {
  const ghost = render(IconButton, { variant: 'ghost', icon: 'trash', label: 'Remove source 1', disabled: true });
  assert.match(ghost, /^<button type="button" class="btn btn--icon btn--ghost" aria-label="Remove source 1" title="Remove source 1" disabled="">/);
  assert.equal(all(ghost, /<svg /g).length, 1);
  // the other variants are as they were
  assert.match(render(IconButton, { icon: 'close', label: 'Close' }), /^<button type="button" class="btn btn--icon" /);
  assert.match(render(IconButton, { variant: 'primary', icon: 'play', label: 'Run' }), /class="btn btn--icon btn--primary"/);
  // the full-width Add after a repeated group is a plain Button with the drawer's class
  assert.match(render(Button, { className: 'setting-add', icon: 'plus' }, 'Add load'), /^<button type="button" class="btn setting-add"><svg [^>]*>.*<\/svg>Add load<\/button>$/);
});

const OPTIONS = [
  { value: 'sink', label: 'Heat sink', icon: 'heatsink', id: 't-sink', controls: 'p-sink' },
  { value: 'load', label: 'Heat load', icon: 'heatSource', id: 't-load', controls: 'p-load' },
  { value: 'coolant', label: 'Coolant', icon: 'flow', id: 't-coolant', controls: 'p-coolant' },
];

test('the tab bar is a tab list: one selected tab in the Tab order, each with an icon and a label', () => {
  const html = render(Tabs, { label: 'Setup section', options: OPTIONS, value: 'load', onChange() {} });
  assert.match(html, /^<div class="tabs" role="tablist" aria-label="Setup section">/);
  const tabs = all(html, /<button type="button" role="tab" id="([^"]+)" aria-controls="([^"]+)" aria-selected="(true|false)" tabindex="(-?\d)">(.*?)<\/button>/g);
  assert.deepEqual(tabs.map((m) => m.slice(1, 5)), [
    ['t-sink', 'p-sink', 'false', '-1'], ['t-load', 'p-load', 'true', '0'], ['t-coolant', 'p-coolant', 'false', '-1'],
  ]);
  for (const [, , , , , inner] of tabs) assert.match(inner, /^<svg [^>]*aria-hidden="true">.+<\/svg><span class="tabs__label">[^<]+<\/span>$/);
  // a value that names no tab still leaves one tab to reach with Tab
  const none = render(Tabs, { label: 'x', options: OPTIONS, value: 'nope', onChange() {} });
  assert.equal(all(none, /tabindex="0"/g).length, 1);
  assert.match(none, /id="t-sink"[^>]*aria-selected="true" tabindex="0"/);
});

test('arrow keys move along the tabs and wrap, Home and End go to the ends, and the tab moved to is picked', () => {
  const picked = [], focused = [];
  const tree = Tabs({ label: 'Setup section', options: OPTIONS, value: 'sink', onChange: (v) => picked.push(v) });
  const buttons = tree.props.children, children = OPTIONS.map((_, i) => ({ focus: () => focused.push(i) }));
  const press = (i, key) => {
    let prevented = false;
    buttons[i].props.onKeyDown({ key, preventDefault: () => { prevented = true; }, currentTarget: { parentElement: { children } } });
    return prevented;
  };
  assert.equal(press(0, 'ArrowRight'), true);
  assert.equal(press(0, 'ArrowLeft'), true);
  assert.equal(press(0, 'End'), true);
  assert.equal(press(0, 'Home'), true);
  assert.equal(press(0, 'ArrowDown'), false);
  assert.equal(press(0, 'a'), false);
  assert.deepEqual(focused, [1, 2, 2, 0]);
  // Home on the tab already chosen moves no selection
  assert.deepEqual(picked, ['load', 'coolant', 'coolant']);
});

test('every tab named in the drawer has an icon drawn in Icon.jsx', () => {
  const names = new Set(Object.values(TABS).flat().map((t) => t.icon));
  assert.ok(names.size >= 8, [...names].join());
  for (const name of names) {
    const svg = render(Icon, { name });
    assert.match(svg, /^<svg viewBox="0 0 16 16" aria-hidden="true"><.+<\/svg>$/, name);
  }
  // (an unknown name draws nothing, so the check above would catch a misspelt one)
  assert.equal(render(Icon, { name: 'nope' }), '<svg viewBox="0 0 16 16" aria-hidden="true"></svg>');
});

test('the drawer shows a tab list on a page with tabs, each tab labelling its panel; one panel is shown', () => {
  const kind = useJoint.getState().design.kind;
  for (const page of ['thermal', 'beam', 'joint']) {
    const html = render(SettingsDrawer, { page }), tabs = TABS[page].filter((t) => !t.only || t.only === kind);
    assert.equal(all(html, /role="tablist"/g).length, 1, page);
    const ids = all(html, /role="tab" id="([^"]+)" aria-controls="([^"]+)"/g);
    assert.deepEqual(ids.map((m) => m[1]), tabs.map((t) => `settings-tab-${t.value}`), page);
    for (const [, id, panel] of ids) assert.match(html, new RegExp(`<div class="settings-drawer__panel" id="${panel}" role="tabpanel" aria-labelledby="${id}"`), page);
    const shown = all(html, /<div class="settings-drawer__panel" id="[^"]+" role="tabpanel" aria-labelledby="[^"]+"( hidden="")?/g).filter((m) => !m[1]);
    assert.equal(shown.length, 1, page);
    assert.equal(all(html, /role="tab"[^>]*><svg /g).length, tabs.length, page);
  }
  // the CFD drawer has one section: no tab bar and no tab panel
  const cfd = render(SettingsDrawer, { page: 'cfd' });
  assert.doesNotMatch(cfd, /role="tab(list|panel)?"/);
  assert.match(cfd, /class="settings-drawer__body">.*class="card setting-group"/);
});

test('a picker in a row takes the row label as its name and lists plain options, disabled ones marked', () => {
  const options = [{ value: 'x', label: '+X' }, { value: 'y', label: '+Y', disabled: true }, { value: 'z', label: 'A long option name' }];
  const html = render(Field, { row: true, label: 'Flow axis' }, createElement(Picker, { value: 'z', options, onChange() {} }));
  const label = literal(html.match(/<span class="field__label" id="([^"]+)">Flow axis<\/span>/)[1]);
  assert.match(html, new RegExp(`<button [^>]*class="ctl picker__button" role="combobox"[^>]*aria-labelledby="${label}"`));
  assert.match(html, new RegExp(`role="listbox" aria-labelledby="${label}"`));
  assert.match(html, /<span class="picker__label">A long option name<\/span><\/button>/);
  assert.deepEqual(all(html, /role="option" aria-selected="(true|false)"( aria-disabled="true")?/g).map((m) => [m[1], !!m[2]]),
    [['false', false], ['false', true], ['true', false]]);
  // with a label of its own, it is named by that, as on the Projects page
  const own = render(Picker, { label: 'Organization', value: 'x', options, onChange() {} });
  assert.match(own, /role="combobox"[^>]*aria-label="Organization"/);
  assert.doesNotMatch(own, /aria-labelledby/);
});
