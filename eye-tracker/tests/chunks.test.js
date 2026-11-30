'use strict';
// 끊어 읽기 표시 (public/js/chunks.js): which words get a "/" after them, and the guarantee that
// drawing it never moves a word box (pure visual overlay in read.css).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CHUNK, chunkEnds, applyChunkMarks } = require('../public/js/chunks.js');

const split = (text) => text.split(/\s+/).filter(Boolean);
const marked = (text) => { const w = split(text); return chunkEnds(w).map((i) => w[i]); };
const passages = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'passages.json'), 'utf8'));
const referenceTexts = Object.values(passages).flat().filter((p) => p.kind === 'reference').map((p) => p.text);

test('marks after a comma word and after a multi-syllable connective ending', () => {
  assert.deepEqual(marked('문을 열면 종이 냄새가 은은하게 풍기고, 창가에는 늘 따뜻한 햇살이 머문다.'), ['풍기고,']);
  assert.deepEqual(marked('도서관은 오래된 건물이지만 나는 그곳을 무척 좋아한다.'), ['건물이지만']);
  assert.deepEqual(marked('빛이 닿지 않는 곳에서 빛나는데 우리는 그것을 아직 모른다.'), ['빛나는데']);
  assert.deepEqual(marked('선생님이 오셨으니까 우리는 모두 자리에 앉아서 기다렸다.'), ['오셨으니까']);
  assert.deepEqual(marked('아이들은 노래를 부르면서 천천히 학교 운동장을 걸었다.'), ['부르면서']);
  assert.deepEqual(marked('동생은 환하게 웃으며 학교 앞 문구점으로 달려갔다.'), ['웃으며']);
  assert.deepEqual(marked('우리는 책을 읽거나 그림을 그리면서 오후를 보냈다.'), ['읽거나']);
  assert.deepEqual(marked('민수는 일찍 일어나 청소해서 방이 아주 깨끗해졌다.'), ['청소해서']);
});

test('does not mark one-syllable endings (고/서/면) or words shorter than 3 characters', () => {
  for (const one of ['먹고', '가서', '열면', '자고', '와서', '하면']) {
    assert.deepEqual(marked(`아이는 ${one} 그리고 나서 다시 한참 뛰어다녔다.`).filter((w) => w === one), [], one);
  }
  // Two-character words never qualify as an ending word even when they end like one.
  for (const short of ['하고', '해서', '하며', '니까', '지만']) {
    assert.deepEqual(chunkEnds(['우리는', short, '함께', '오랫동안', '놀았다.']), [], short);
  }
  // A longer word with the same ending does qualify.
  assert.deepEqual(chunkEnds(['우리는', '공부해서', '함께', '오랫동안', '놀았다.']), [1]);
  // One-syllable endings are not in the list at all.
  for (const e of CHUNK.ENDINGS) assert.ok([...e].length >= 2, `${e} is a multi-character ending`);
  for (const bad of ['고', '서', '면', '며']) assert.ok(!CHUNK.ENDINGS.includes(bad), bad);
});

test('does not mark sentence-final words or the last two words of a sentence', () => {
  // The comma / connective words sit exactly on the second-to-last word (or the last one).
  assert.deepEqual(chunkEnds(['오늘은', '비가', '내일은', '오지만', '맑습니다.']), []);
  assert.deepEqual(chunkEnds(['오늘은', '비가', '많이', '내일은', '오지만', '맑습니다.']), []);
  assert.deepEqual(chunkEnds(['나는', '책을', '많이', '그림도', '그렸고,', '좋았습니다.']), []);
  assert.deepEqual(chunkEnds(['나는', '책을', '많이', '그림도', '좋았습니다,', '그렇게.']), [], 'comma on the second-to-last word');
  assert.deepEqual(chunkEnds(['아이는', '밤새', '오래오래', '기다렸지만.']), [], 'a sentence-final word with an ending');
  // Third from last is allowed.
  assert.deepEqual(chunkEnds(['나는', '책을', '읽었지만', '그림은', '그리지', '않았다.']), [2]);
  // A sentence's end resets the rule for the next one, and a final word is never marked.
  const words = ['비가', '왔다.', '하지만', '우리는', '밖에서', '오랫동안', '놀았다.'];
  const ends = chunkEnds(words);
  for (const i of ends) assert.ok(!/[.?!]$/.test(words[i]));
  assert.deepEqual(ends, [2]);
  for (const text of referenceTexts) {
    const w = split(text);
    for (const i of chunkEnds(w)) {
      assert.ok(!/[.?!]["'”’)\]]*$/.test(w[i]), `${w[i]} ends a sentence`);
      assert.ok(i + 1 < w.length, 'not the last word of the passage');
      assert.ok(!/[.?!]["'”’)\]]*$/.test(w[i + 1] || ''), `${w[i]} is the second-to-last word of its sentence`);
    }
  }
});

test('respects min gap 2 and at most one mark per 3 words', () => {
  assert.equal(CHUNK.MIN_GAP, 2);
  assert.equal(CHUNK.MAX_PER_WORDS, 3);
  // Many candidates in a row: marks are at least 3 indexes apart (2 words between).
  const dense = ['가나지만', '다라지만', '마바지만', '사아지만', '자차지만', '카타지만', '파하지만', '거너지만', '더러지만', '모든', '것이', '끝났다.'];
  const ends = chunkEnds(dense);
  assert.deepEqual(ends, [0, 3, 6]);
  for (let k = 1; k < ends.length; k++) assert.ok(ends[k] - ends[k - 1] - 1 >= CHUNK.MIN_GAP);
  // Never more than one mark per 3 words overall (also for short inputs).
  for (let n = 1; n <= 12; n++) {
    const w = Array.from({ length: n }, () => '그러나,');
    w.push('끝났다.');
    assert.ok(chunkEnds(w).length <= Math.floor(w.length / CHUNK.MAX_PER_WORDS), `n=${w.length}`);
  }
});

test('marks after a conjunction word', () => {
  for (const c of ['그러나', '그래서', '하지만', '그리고', '따라서', '또한', '그런데']) {
    assert.deepEqual(chunkEnds([c, '우리는', '내일', '다시', '만나서', '이야기했다.']), [0], c);
  }
  // Only the whole word counts, and a sentence-ending conjunction does not.
  assert.deepEqual(chunkEnds(['그리고서', '우리는', '내일', '다시', '만나서', '이야기했다.']), []);
  assert.deepEqual(chunkEnds(['모든', '일이', '끝났다.', '그리고', '또한']), [], 'last two words');
  for (const c of CHUNK.CONJUNCTIONS) assert.equal(typeof c, 'string');
});

test('returns sorted unique indexes and handles empty and one-word input', () => {
  assert.deepEqual(chunkEnds([]), []);
  assert.deepEqual(chunkEnds(['하지만']), []);
  assert.deepEqual(chunkEnds(['하지만', '그러나']), []);
  assert.deepEqual(chunkEnds(undefined), []);
  assert.deepEqual(chunkEnds(null), []);
  assert.deepEqual(chunkEnds('가나다'), []);
  assert.deepEqual(chunkEnds([null, 3, undefined, '하지만', '우리는', '내일', '다시', '만난다.']), [3]);
  for (const text of referenceTexts) {
    const ends = chunkEnds(split(text));
    assert.deepEqual(ends, [...new Set(ends)].sort((a, b) => a - b));
  }
  const input = ['하지만', '우리는', '내일', '다시', '만난다.'];
  const copy = input.slice();
  chunkEnds(input);
  assert.deepEqual(input, copy, 'input is not changed');
});

test('CHUNK is frozen', () => {
  assert.ok(Object.isFrozen(CHUNK));
  assert.ok(Object.isFrozen(CHUNK.ENDINGS));
  assert.ok(Object.isFrozen(CHUNK.CONJUNCTIONS));
  for (const k of ['ENDINGS', 'CONJUNCTIONS', 'MIN_GAP', 'MAX_PER_WORDS', 'MIN_ENDING_WORD_CHARS', 'MIN_TAIL_WORDS']) {
    assert.ok(k in CHUNK, k);
  }
});

test('applyChunkMarks adds only the class chunk-end to the listed spans', () => {
  const made = () => { const s = new Set(); return { classList: { add: (c) => s.add(c) }, set: s }; };
  const spans = [made(), made(), made(), made()];
  applyChunkMarks(spans, [1, 3]);
  assert.deepEqual([...spans[0].set], []);
  assert.deepEqual([...spans[1].set], ['chunk-end']);
  assert.deepEqual([...spans[3].set], ['chunk-end']);
  applyChunkMarks(spans, [9, -1]); // out of range is ignored
  applyChunkMarks([], [0]);
  applyChunkMarks(null, [0]);
  applyChunkMarks(spans, null);
});

test('read.css adds no layout properties to .chunk-end', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'read.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/([^{}]*\.chunk-end[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(blocks.length >= 2, 'a .chunk-end rule and its ::after rule exist');
  const forbidden = /(^|[;\s])(margin[\w-]*|padding[\w-]*|width|min-width|max-width|height|display|float|border[\w-]*|letter-spacing|word-spacing|text-indent|flex[\w-]*|inset|left)\s*:/;
  for (const [, sel, body] of blocks) {
    assert.doesNotMatch(body, forbidden, `${sel.trim()} must not change layout`);
  }
  const after = blocks.find(([, sel]) => /::after/.test(sel));
  assert.ok(after, '::after rule');
  assert.match(after[2], /position:\s*absolute/);
  assert.match(after[2], /pointer-events:\s*none/);
  assert.match(after[2], /content:\s*"\/"/);
  assert.match(after[2], /color:\s*var\((--[\w-]+)\)/);
  const token = after[2].match(/color:\s*var\((--[\w-]+)\)/)[1];
  const tokens = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'tokens.css'), 'utf8');
  assert.match(tokens, new RegExp(`${token}\\s*:`), `${token} exists in tokens.css`);
  const host = blocks.find(([, sel]) => !/::after/.test(sel));
  assert.match(host[2], /position:\s*relative/);
});

test('read.html loads chunks.js right after layout.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'read.html'), 'utf8');
  const a = html.indexOf('/js/layout.js');
  const b = html.indexOf('/js/chunks.js');
  assert.ok(a > 0 && b > a);
  assert.match(html, /<script src="\/js\/layout\.js"><\/script>\s*<script src="\/js\/chunks\.js"><\/script>/);
});

test('on the reference passages marks stay sparse and the sentence rules hold', () => {
  assert.equal(referenceTexts.length, 3);
  for (const text of referenceTexts) {
    const w = split(text);
    const ends = chunkEnds(w);
    assert.ok(ends.length >= 1, 'at least one mark in a full passage');
    assert.ok(ends.length <= w.length / CHUNK.MAX_PER_WORDS, `${ends.length} marks in ${w.length} words`);
    for (let k = 1; k < ends.length; k++) assert.ok(ends[k] - ends[k - 1] - 1 >= CHUNK.MIN_GAP);
  }
});
