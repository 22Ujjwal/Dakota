// Turns a stream of markdown into speakable sentences.

const ABBREV = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'inc', 'ltd', 'co', 'corp', 'no', 'fig', 'approx', 'mt', 'ft', 'gen', 'sen', 'rep', 'gov', 'lt', 'col', 'sgt', 'dept', 'est', 'min', 'max', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);

export function speakable(raw) {
  let t = String(raw)
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/\(?\b(?:https?:\/\/|www\.)[^\s)]+\)?/gi, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/^\s{0,3}(#{1,6}|>)\s*/gm, '')
    .replace(/^\s*(?:[-*+•]|\d{1,2}[.)])\s+/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/\*\*|__|~~|[*`#|]/g, '')
    .replace(/(^|\s)_|_(?=\s|[.,!?]|$)/g, '$1')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s*(?:->|→)\s*/g, ' to ')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,!?;:])/g, '$1')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

/** Index just past the first sentence end in `s`, or -1 if not complete yet. */
function boundary(s) {
  const re = /\n|[.!?…]+["'”’)\]*_]*(?=\s)|[。！？]/g;
  let m;
  while ((m = re.exec(s))) {
    const end = m.index + m[0].length;
    if (m[0] === '\n') { if (s.slice(0, m.index).trim()) return end; continue; }
    if (m[0][0] === '.' && !m[0].startsWith('..')) {
      const before = s.slice(0, m.index);
      const word = (before.match(/[\p{L}\p{N}.]*$/u) || [''])[0];
      const lower = word.toLowerCase();
      if (ABBREV.has(lower) && (lower !== 'no' || /^\s+\d/.test(s.slice(end)))) continue;
      if (/^(?:\p{L}\.)*\p{Lu}$/u.test(word) && word !== 'I') continue; // initials, U.S.
      if (/^(?:\p{L}\.)+\p{L}$/u.test(word)) continue; // e.g, i.e, p.m
      if (/(^|\n)\s*\d{1,2}$/.test(before)) continue; // "1." list marker
    }
    return end;
  }
  return -1;
}

export class SentenceSplitter {
  constructor() { this.reset(); }
  reset() { this.buf = ''; this.fence = false; this.count = 0; }

  push(chunk) {
    this.buf += chunk || '';
    const out = [];
    for (;;) {
      if (this.fence) {
        const close = this.buf.indexOf('```');
        if (close < 0) { this.buf = this.buf.slice(-2); break; }
        this.buf = this.buf.slice(close + 3); this.fence = false; continue;
      }
      const open = this.buf.indexOf('```');
      const head = open < 0 ? this.buf : this.buf.slice(0, open);
      let cut = boundary(head);
      if (cut < 0 && open >= 0) {
        this._emit(head, out);
        this.buf = this.buf.slice(open + 3); this.fence = true; continue;
      }
      if (cut < 0) cut = this._early(head);
      if (cut < 0) break;
      this._emit(this.buf.slice(0, cut), out);
      this.buf = this.buf.slice(cut);
    }
    return out;
  }

  // Start talking at a clause break rather than wait out a long opening sentence.
  _early(s) {
    if (this.count === 0 && s.length > 45) {
      const m = /[,;:—]\s/.exec(s.slice(18));
      if (m) return 18 + m.index + m[0].length;
    }
    if (s.length > 240) {
      const at = Math.max(s.lastIndexOf(', ', 220), s.lastIndexOf('; ', 220));
      const cut = at > 60 ? at + 2 : s.lastIndexOf(' ', 220) + 1;
      return cut > 0 ? cut : -1;
    }
    return -1;
  }

  _emit(raw, out) {
    const t = speakable(raw);
    if (t) { out.push(t); this.count++; }
  }

  flush() {
    const out = [];
    if (!this.fence) this._emit(this.buf, out);
    this.reset();
    return out;
  }
}
