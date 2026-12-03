#!/usr/bin/env node
'use strict';
// Writes tests/fixtures/ebs-export.sample.json: a SYNTHETIC stand-in for the academy export
// (reading_passages_export.php?mode=export&table=ebs_passages_simplified). Every sentence is made up
// here from a small phrase bank with a seeded generator, so the file is the same on every run and
// holds no real or copyrighted text. Besides good passages for every level it carries the bad cases
// the importer must drop or clean (see tests/import-passages.test.js).
//   node tests/fixtures/make-ebs-export-sample.js
const fs = require('node:fs');
const path = require('node:path');

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EASY = {
  who: ['우리 마을 사람들은', '작은 개미들은', '바닷가 어부들은', '학교 도서관 선생님은', '숲속의 다람쥐는', '옆집 할머니는',
    '우리 반 친구들은', '시장 상인들은', '동물원 사육사는', '빵집 주인은', '공원의 비둘기들은', '농장의 농부는'],
  when: ['매일 아침', '비가 오는 날에도', '계절이 바뀔 때마다', '해가 지기 전에', '주말이 되면', '날씨가 추워지면', '봄이 오면'],
  what: ['서로 돕는 방법을 찾아냅니다', '물을 아껴 쓰려고 노력합니다', '작은 변화를 공책에 적어 둡니다', '먹이를 차곡차곡 모아 둡니다',
    '길가의 쓰레기를 줍습니다', '새로운 노래를 함께 부릅니다', '나무에 물을 듬뿍 줍니다', '이웃에게 반갑게 인사합니다',
    '창문을 열어 바람을 들입니다', '오래된 물건을 고쳐서 씁니다', '하늘의 구름 모양을 살펴봅니다', '씨앗을 조심스럽게 심습니다'],
  why: ['그래서 모두의 하루가 조금 더 즐거워집니다.', '그 덕분에 마을이 깨끗하게 유지됩니다.', '이런 습관은 작은 일에서 시작됩니다.',
    '사람들은 그 모습을 보고 고개를 끄덕입니다.', '이렇게 하면 모두가 편하게 지낼 수 있습니다.', '처음에는 어려웠지만 지금은 익숙합니다.'],
};

const HARD = {
  topic: ['도시의 교통 체계는', '바다의 해류는', '옛 마을의 장터는', '태양광 발전 기술은', '도서관의 분류 방식은', '식물의 광합성은',
    '지역 축제의 전통은', '기상 관측 자료는', '화폐의 쓰임새는', '로봇 청소기의 센서는', '숲의 생태계는', '공공 미술 작품은'],
  claim: ['사람들의 생활 방식과 깊이 연결되어 있다', '오랜 시간에 걸쳐 조금씩 모습을 바꾸어 왔다', '여러 요소가 서로 영향을 주고받으며 움직인다',
    '겉으로 보이는 것보다 훨씬 복잡한 원리를 품고 있다', '공동체가 함께 지켜 온 약속의 결과이다', '새로운 기술이 등장할 때마다 다시 해석되었다'],
  because: ['자료를 꼼꼼히 비교해 보면', '현장을 직접 관찰한 기록에 따르면', '여러 지역의 사례를 살펴보면', '오래된 문헌을 다시 읽어 보면',
    '실험 결과를 차근차근 정리하면', '주민들의 이야기를 들어 보면'],
  result: ['그 변화의 흐름을 비교적 분명하게 확인할 수 있다', '작은 차이가 큰 결과로 이어진다는 점이 드러난다',
    '한 가지 원인만으로는 설명하기 어렵다는 사실을 알게 된다', '사람들의 선택이 환경을 바꾸어 왔음을 짐작할 수 있다',
    '이전의 생각을 고쳐야 할 근거가 생긴다', '서로 다른 관점을 함께 고려해야 한다는 결론에 이른다'],
  tail: ['따라서 우리는 익숙한 대상도 새로운 눈으로 바라볼 필요가 있다.', '이러한 관점은 앞으로의 계획을 세우는 데에도 도움이 된다.',
    '결국 중요한 것은 꾸준히 질문하고 확인하는 태도이다.', '그렇기 때문에 한쪽의 주장만 받아들이는 것은 위험하다.',
    '이 점을 이해하면 주변의 현상을 더 깊이 설명할 수 있다.'],
};

const pick = (r, list) => list[Math.floor(r() * list.length)];

function easySentence(r) {
  return r() < 0.3 ? pick(r, EASY.why) : `${pick(r, EASY.who)} ${pick(r, EASY.when)} ${pick(r, EASY.what)}.`;
}
function hardSentence(r) {
  if (r() < 0.25) return pick(r, HARD.tail);
  return `${pick(r, HARD.because)} ${pick(r, HARD.topic)} ${pick(r, HARD.claim)}는 점에서 ${pick(r, HARD.result)}.`
    .replace('결과이다는', '결과라는');
}

// A passage of about `target` characters for a level, made of whole sentences.
function passage(seed, level, target) {
  const r = rng(seed);
  const hard = level.startsWith('mid') || level.startsWith('high');
  const out = [];
  let len = 0;
  while (len < target) {
    const s = hard ? hardSentence(r) : easySentence(r);
    if (out.length && out[out.length - 1] === s) continue;
    out.push(s);
    len += s.length + 1;
  }
  return out.join(' ');
}

// Inside the importer's default per-level windows (DEFAULT_WINDOWS), with room for the last sentence.
const TARGET = { elem_13: [260, 520], elem_45: [410, 700], elem_6: [410, 780], mid_12: [610, 960], mid3_high1: [710, 1150], high_23: [710, 1500] };
const COUNT = { elem_13: 12, elem_45: 12, elem_6: 3, mid_12: 10, mid3_high1: 10, high_23: 3 };

function build() {
  const items = [];
  let id = 1000;
  // Like the real export: id, grade_level, simplified_content, char_count (no original_id, no title).
  const add = (level, text) => {
    id += 1;
    items.push({ id, grade_level: level, simplified_content: text, char_count: text.length });
    return items[items.length - 1];
  };
  for (const [level, n] of Object.entries(COUNT)) {
    const [lo, hi] = TARGET[level];
    for (let k = 0; k < n; k++) add(level, passage(id * 7919 + k, level, lo + Math.round(((hi - lo) * k) / Math.max(1, n - 1))));
  }
  const good = (level, seed, target) => passage(seed, level, target);

  // ---- bad and edge cases (the importer test names each by its id order below) ----
  add('elem_13', '아주 짧은 글입니다. 두 문장뿐입니다.'); // too short
  add('mid_12', good('mid_12', 11, 1400)); // too long
  const dupSource = items.find((it) => it.grade_level === 'elem_45');
  add('elem_45', `  ${dupSource.simplified_content.replace(/ /g, '  ')}  `); // exact duplicate after whitespace normalisation
  add('elem_45', `${dupSource.simplified_content.slice(0, 60)} ${good('elem_45', 12, 450)}`); // near duplicate: same opening
  add('mid_12', `① ${good('mid_12', 13, 200)} ② ${good('mid_12', 14, 200)} ③ ${good('mid_12', 15, 200)} ④ 끝.`); // option markers
  add('mid3_high1', `(가) ${good('mid3_high1', 16, 220)} (나) ${good('mid3_high1', 17, 220)} (다) ${good('mid3_high1', 18, 220)}`);
  add('elem_45', `[A] ${good('elem_45', 19, 150)} [B] ${good('elem_45', 20, 150)} [C] ${good('elem_45', 21, 150)}`);
  add('elem_45', `<p>${good('elem_45', 22, 260)}</p><p>${good('elem_45', 23, 260)}&nbsp;&quot;작은 약속&quot;을 지켰습니다.</p>`); // HTML: cleaned, kept
  add('elem_13', `① ${good('elem_13', 24, 320)}`); // one marker: stripped, kept
  add('elem_13', ['봄바람 살랑살랑', '꽃잎이 춤추네', '나비도 날아와', '함께 노래하네', '햇살은 반짝반짝', '들판을 비추네',
    '아이들 웃음소리', '하늘까지 닿네', '저녁노을 물들면', '집으로 돌아가네', '내일 또 만나자', '손을 흔드네',
    '봄바람 살랑살랑', '꽃잎이 춤추네 다시', '나비도 날아와 다시', '함께 노래하네 다시', '여름비 주룩주룩', '우산이 춤추네',
    '개구리 개굴개굴', '연못이 노래하네', '가을 잎 바스락', '길 위에 쌓이네', '겨울눈 소복소복', '마당을 덮었네',
    '별빛이 반짝반짝', '창가에 앉았네', '달님이 웃으며', '잘 자라 말하네', '바람이 쉬쉬', '나무를 재우네'].join('\n')); // verse
  add('mid_12', Array.from({ length: 10 }, (_, k) => `${k % 2 ? '민수' : '지아'}: ${good('mid_12', 30 + k, 30)}`).join('\n')); // dialogue
  add('mid_12', Array.from({ length: 18 }, (_, k) => `${2010 + k}년 | 인구 ${1200 + k * 37}명 | 학교 ${3 + k}곳 | 비율 ${(k * 1.7).toFixed(1)}%`).join('\n')); // table
  add('high_23', ''); // empty
  add('high_23', '   \n  '); // blank
  add('college', good('mid_12', 41, 500)); // unknown level
  add('mid3_high1', 'The quick experiment showed that water boils sooner on a mountain. '.repeat(12)); // not Korean
  add('elem_6', `<div>${good('elem_6', 42, 300)}<script>x</script> 페이지 주소는 https://example.test 입니다. ${good('elem_6', 43, 100)}</div>`); // markup left
  return { table: 'ebs_passages_simplified', items, count: items.length };
}

if (require.main === module) {
  const out = path.join(__dirname, 'ebs-export.sample.json');
  fs.writeFileSync(out, `${JSON.stringify(build(), null, 1)}\n`);
  console.log(`wrote ${out}`);
}

module.exports = { build };
