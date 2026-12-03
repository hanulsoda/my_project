'use strict';
// Design rule (owner, 2026-12-03): only designs that exist in the Figma file may be used.
// docs/figma-map.json says which Figma node each page, style sheet and added UI block comes from.
// A new page or style sheet without an entry fails here, and the list of known gaps may only shrink.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'figma-map.json'), 'utf8'));
const NODE = /^\d+:\d+$/;
// Every gap known on 2026-12-03 was drawn in Figma that day (0). Later the same day a comparison of the
// setup screen with its frames found two older blocks that had never been listed (the pool picker and
// the student's title line). They are not new UI: the list was incomplete. Lower this when they are drawn;
// never raise it for something newly built.
const MAX_GAPS = 2;
const hasNodes = (v) => Array.isArray(v) && v.length > 0 && v.every((id) => NODE.test(id));
const ls = (dir, ext) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(ext)).sort();

test('every page and style sheet names the Figma frames it was built from', () => {
  assert.deepEqual(Object.keys(map.pages).sort(), ls('public', '.html'));
  assert.deepEqual(Object.keys(map.styles).sort(), ls('public/css', '.css'));
  for (const [file, nodes] of [...Object.entries(map.pages), ...Object.entries(map.styles)]) {
    assert.ok(hasNodes(nodes), `${file}: needs at least one Figma node id`);
  }
});

test('every mapped block and every known gap points at code that exists', () => {
  for (const b of [...map.blocks, ...map.gaps]) {
    assert.ok(b.name && b.code, 'name and code are required');
    const [file, anchor] = b.code.split('#');
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    if (anchor) assert.ok(src.includes(anchor), `${b.code}: "${anchor}" is not in ${file}`);
  }
  for (const b of map.blocks) assert.ok(hasNodes(b.figma), `${b.name}: needs Figma node ids`);
});

test('UI without a Figma design is listed, and the list only shrinks', () => {
  assert.ok(map.gaps.length <= MAX_GAPS, `gaps grew to ${map.gaps.length}: design the new UI in Figma first`);
  for (const g of map.gaps) assert.ok(!('figma' in g), `${g.name}: once it has Figma frames, move it to blocks`);
});

test('the blocks added on 2026-12-03 are in Figma, and the rule is written down', () => {
  const codes = map.blocks.map((b) => b.code);
  for (const code of ['public/report.html#aid-banner', 'public/children.html#backup-download']) assert.ok(codes.includes(code), code);
  const doc = fs.readFileSync(path.join(root, 'docs', 'design-source.md'), 'utf8');
  assert.match(doc, /피그마에 있는 디자인만/);
  assert.match(doc, /figma-map\.json/);
});
