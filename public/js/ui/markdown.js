import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { el, icon, copyText } from './dom.js';

let hljs;
import('highlight.js').then((m) => { hljs = m.default; document.querySelectorAll('pre code:not(.hljs)').forEach(paint); }).catch(() => {});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
});
marked.setOptions({ gfm: true, breaks: false });

const cache = new Map();
function paint(code) {
  if (!hljs) return;
  const lang = /language-([\w+#-]+)/.exec(code.className)?.[1];
  const src = code.textContent;
  const key = `${lang}|${src}`;
  let out = cache.get(key);
  if (out == null) {
    if (!lang || !hljs.getLanguage(lang)) return;
    out = hljs.highlight(src, { language: lang, ignoreIllegals: true }).value;
    if (cache.size > 200) cache.clear();
    cache.set(key, out);
  }
  code.innerHTML = out;
  code.classList.add('hljs');
}

export function renderMarkdown(target, text, { onPreview } = {}) {
  target.innerHTML = DOMPurify.sanitize(marked.parse(text || ''), { FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style'] });
  for (const pre of target.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const lang = /language-([\w+#-]+)/.exec(code.className)?.[1] || '';
    paint(code);
    const copy = el('button', { type: 'button', class: 'code-copy', html: `${icon('copy', 16)}<span>Copy</span>` });
    copy.onclick = async () => {
      await copyText(code.textContent);
      copy.innerHTML = `${icon('check', 16)}<span>Copied</span>`;
      setTimeout(() => { copy.innerHTML = `${icon('copy', 16)}<span>Copy</span>`; }, 1600);
    };
    const bar = el('div', { class: 'code-bar' }, el('span', {}, lang || 'text'));
    if (onPreview && (lang === 'html' || lang === 'svg')) {
      bar.append(el('button', { type: 'button', class: 'code-copy push', html: `${icon('play', 16)}<span>Preview</span>`, onclick: () => onPreview(lang, code.textContent) }));
    }
    bar.append(copy);
    const wrap = el('div', { class: 'code' }, bar);
    pre.replaceWith(wrap);
    wrap.append(pre);
  }
  for (const table of target.querySelectorAll('table')) {
    const wrap = el('div', { class: 'table-wrap' });
    table.replaceWith(wrap);
    wrap.append(table);
  }
}

export function plainText(markdown) {
  const box = document.createElement('div');
  box.innerHTML = DOMPurify.sanitize(marked.parse(markdown || ''));
  box.querySelectorAll('pre').forEach((p) => p.remove());
  return box.textContent.replace(/\n{2,}/g, '\n').trim();
}
