'use strict';
// 끊어 읽기 표시: which words get a "/" after them (pure, Node-testable) and the one-line DOM step
// that tags them. The "/" itself is drawn by read.css as an absolutely positioned ::after in the
// gap to the right of the word, so no word box moves with the marks on or off.
//
// Conservative on purpose: a wrong "/" is worse than a missing one. Every list and number is in
// CHUNK below; they are ESTIMATES (design 2026-11-30, section 5.1) to be tuned on real passages.
(function (root) {
  const CHUNK = Object.freeze({
    // Multi-character connective endings only. One-syllable endings (-고, -서, -면) are left out
    // because plain nouns end like that, and so are -하고 / -와서 style words that double as the
    // particle "하고" (친구하고). -으니까 / -으면서 are covered by -니까 / -면서.
    // -는데도 / -은데도 come before -는데 / -은데 (a longer ending is tried first). -니까 is skipped
    // after a batchim ㅂ (-ㅂ니까 is a polite question: 가십니까, 합니까).
    ENDINGS: Object.freeze(['는데도', '은데도', '지만', '는데', '은데', '인데', '니까', '면서', '으며', '하며', '거나', '해서', '므로', '다가', '려고', '으나', '라서']),
    // Whole words (punctuation ignored) that start a new thought: mark after them, but only when
    // the word starts its sentence or directly follows a comma word (mid-sentence 따라서 / 그러면 /
    // 그리고 / 또한 are postpositions, adverbs or noun coordination, not a new thought).
    CONJUNCTIONS: Object.freeze(['그러나', '그래서', '하지만', '그리고', '따라서', '또한', '그런데', '그러므로', '그러면', '그렇지만', '그러자', '반면에', '그러니까']),
    // Exact words (all punctuation ignored) that are never marked by the ending rule: nouns that end
    // like -다가 (바다가, 판다가, 사이다가) and adverbial -해서 words used right before their own verb
    // (계속해서 읽는다). A comma after one still marks it (the comma rule is checked first). The owner
    // can add more here when a pool passage shows another awkward mark.
    EXCLUDE: Object.freeze(['바다가', '판다가', '사이다가', '계속해서', '조심해서', '집중해서', '반복해서', '대신해서', '통해서']),
    MIN_ENDING_WORD_CHARS: 3, // an ending only counts on a word of at least 3 characters
    MIN_TAIL_WORDS: 2, // the last 2 words of every sentence are never marked
    MIN_GAP: 2, // at least 2 unmarked words between two marks
    MAX_PER_WORDS: 3, // at most 1 mark per 3 words
  });

  const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
  const COMMA_END = /[,，]["'”’)\]]*$/;
  const TRAILING_NON_WORD = /[^\p{L}\p{N}]+$/u;
  const NON_WORD = /[^\p{L}\p{N}]/gu;

  // True when the syllable before the ending has a batchim ㅂ (Hangul syllable arithmetic).
  function beforeEndingHasBieup(core, ending) {
    const chars = [...core];
    const code = chars[chars.length - [...ending].length - 1].codePointAt(0);
    return code >= 0xAC00 && code <= 0xD7A3 && (code - 0xAC00) % 28 === 17;
  }

  function hasEnding(core) {
    if ([...core].length < CHUNK.MIN_ENDING_WORD_CHARS) return false;
    const e = CHUNK.ENDINGS.find((x) => core.endsWith(x));
    if (!e) return false;
    return !(e === '니까' && beforeEndingHasBieup(core, e));
  }

  // prevWord is the word before this one in the same sentence, or null at a sentence start.
  function isCandidate(word, prevWord) {
    if (COMMA_END.test(word)) return true;
    const core = word.replace(TRAILING_NON_WORD, '');
    const initialOrAfterComma = prevWord === null || COMMA_END.test(prevWord);
    // A conjunction word is judged by its position only (따라서 / 하지만 / 그러니까 also end like
    // connective endings, which must not bypass the position rule).
    const bare = core.replace(NON_WORD, '');
    if (CHUNK.CONJUNCTIONS.includes(bare)) return initialOrAfterComma;
    if (CHUNK.EXCLUDE.includes(bare)) return false;
    return hasEnding(core);
  }

  // Indexes (ascending, unique) of the words a "/" is drawn after.
  function chunkEnds(words) {
    if (!Array.isArray(words)) return [];
    const ends = [];
    const cap = Math.floor(words.length / CHUNK.MAX_PER_WORDS);
    let last = -Infinity;
    let sentenceStart = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const text = typeof w === 'string' ? w : '';
      const isEnd = SENTENCE_END.test(text) || i === words.length - 1;
      if (!isEnd) continue;
      // Sentence = words[sentenceStart..i]; the last MIN_TAIL_WORDS of it are never candidates.
      for (let k = sentenceStart; k <= i - CHUNK.MIN_TAIL_WORDS; k++) {
        const t = typeof words[k] === 'string' ? words[k] : '';
        if (!t || !isCandidate(t, k === sentenceStart ? null : String(words[k - 1]))) continue;
        if (k - last - 1 < CHUNK.MIN_GAP || ends.length >= cap) continue;
        ends.push(k);
        last = k;
      }
      sentenceStart = i + 1;
    }
    return ends;
  }

  // Tags the listed word spans; read.css draws the "/". Adds a class only: no text, no style.
  function applyChunkMarks(spans, ends) {
    if (!spans || !Array.isArray(ends)) return;
    for (const i of ends) if (spans[i]) spans[i].classList.add('chunk-end');
  }

  const exported = { CHUNK, chunkEnds, applyChunkMarks };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
