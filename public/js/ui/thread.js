/* The message column: rendering, streaming, message actions and scroll behaviour. */
import { $, el, icon, iconButton, copyText, host, menu } from './dom.js';
import { renderMarkdown, plainText } from './markdown.js';

export const NAMES = { dakota: 'Dakota', scout: 'Scout', pilot: 'Pilot', forge: 'Forge', analyst: 'Analyst', artist: 'Artist', scribe: 'Scribe', eye: 'Eye', critic: 'Critic' };
const KINDS = { html: 'App', svg: 'Drawing', image: 'Picture', chart: 'Chart', document: 'Document', code: 'Code' };

let api = {};
let chat = null;
let stick = true;
const nodes = new Map();
const scroller = () => $('#scroll');
const list = () => $('#messages');

export function initThread(handlers) {
  api = handlers;
  const box = scroller();
  let lastTop = 0;
  box.addEventListener('scroll', () => {
    const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (box.scrollTop < lastTop - 2 && gap > 40) stick = false;
    else if (gap < 60) stick = true;
    lastTop = box.scrollTop;
    $('#jump').hidden = gap < 160;
  }, { passive: true });
  $('#jump').addEventListener('click', () => { stick = true; box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); });
  new ResizeObserver(() => follow()).observe(list());
  new ResizeObserver(() => follow()).observe(box);

  const ask = $('#quote-ask');
  document.addEventListener('selectionchange', () => {
    const sel = getSelection();
    const body = sel.anchorNode?.parentElement?.closest('.assistant .md');
    if (!body || sel.isCollapsed || !sel.toString().trim() || document.body.dataset.view !== 'chat') { ask.hidden = true; return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    ask.hidden = false;
    ask.style.left = `${r.left + r.width / 2}px`;
    ask.style.top = `${Math.max(60, r.top - 46)}px`;
  });
  ask.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    api.quote(getSelection().toString().trim().slice(0, 600));
    getSelection().removeAllRanges();
    ask.hidden = true;
  });
}

export function follow(force) {
  if (force) stick = true;
  const box = scroller();
  if (stick) box.scrollTop = box.scrollHeight;
}

export function showChat(next) {
  chat = next;
  nodes.clear();
  list().replaceChildren();
  for (const m of chat?.messages || []) add(m);
  follow(true);
}

export function add(m) {
  const node = el('div', { class: `msg ${m.role}`, 'data-id': m.id });
  nodes.set(m.id, node);
  list().append(node);
  if (m.role === 'user') drawUser(m);
  else {
    node.append(el('div', { class: 'work' }), el('p', { class: 'note memory' }), el('div', { class: 'md body', 'aria-live': 'polite' }),
      el('div', { class: 'arts' }), el('p', { class: 'note sources' }), el('div', { class: 'error', role: 'alert' }),
      el('div', { class: 'actions' }), el('div', { class: 'suggest' }));
    update(m);
  }
  const prev = node.previousElementSibling;
  if (prev && chat) { const pm = chat.messages.find((x) => x.id === prev.dataset.id); if (pm?.role === 'assistant') drawActions(pm, prev); }
}

export function drop(id) {
  nodes.get(id)?.remove();
  nodes.delete(id);
}

function drawUser(m) {
  const node = nodes.get(m.id);
  const files = (m.attachments || []).map((a) => (a.kind === 'image'
    ? el('img', { class: 'thumb', src: a.data, alt: a.name })
    : el('span', { class: 'filechip', html: `${icon('file', 18)}<span></span>` })));
  (m.attachments || []).forEach((a, i) => { if (a.kind !== 'image') files[i].lastChild.textContent = a.name; });
  const actions = el('div', { class: 'actions' },
    iconButton('copy', 'Copy message', (e) => copied(e.currentTarget, m.text), 'small'),
    iconButton('edit', 'Edit message', () => edit(m), 'small'));
  node.replaceChildren(
    files.length ? el('div', { class: 'files' }, files) : '',
    m.quote ? el('blockquote', { class: 'quoted' }, m.quote) : '',
    m.text ? el('div', { class: 'bubble' }, m.text) : '',
    actions,
  );
}

function edit(m) {
  const node = nodes.get(m.id);
  const area = el('textarea', { 'aria-label': 'Edit message', rows: '1' });
  area.value = m.text;
  const size = () => { area.style.height = 'auto'; area.style.height = `${Math.min(area.scrollHeight, 320)}px`; };
  const save = () => { const text = area.value.trim(); if (text) api.edit(m, text); };
  area.addEventListener('input', size);
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); drawUser(m); }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
  });
  node.replaceChildren(el('div', { class: 'editbox' }, area, el('div', { class: 'editrow' },
    el('button', { type: 'button', class: 'btn', onclick: () => drawUser(m) }, 'Cancel'),
    el('button', { type: 'button', class: 'btn primary', onclick: save }, 'Send'))));
  size();
  area.focus();
}

async function copied(button, text) {
  if (await copyText(text)) {
    button.innerHTML = icon('check');
    setTimeout(() => { button.innerHTML = icon('copy'); }, 1400);
  }
}

export function liveLine(step) {
  if (!step) return '';
  const name = NAMES[step.agent] || step.agent;
  const t = step.text || '';
  return /^[A-Z][a-z]+ing\b/.test(t) ? `${name} is ${t[0].toLowerCase()}${t.slice(1)}` : `${name}: ${t}`;
}

function drawWork(m, node) {
  const box = node.querySelector('.work');
  const work = m.work;
  if (!work?.agents.length) { box.replaceChildren(); return; }
  if (!box.firstChild) {
    const line = el('button', { type: 'button', class: 'workline', 'aria-expanded': 'false', html: `<i class="dot"></i><span></span>${icon('chevron', 16)}` });
    line.onclick = () => { m.work.open = !m.work.open; drawWork(m, node); follow(); };
    box.append(line, el('ol', { class: 'steps' }));
  }
  const [line, steps] = box.children;
  const names = [...new Set(work.agents.map((a) => a.agent).filter((a) => a !== 'dakota'))].map((a) => NAMES[a] || a);
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || 'Dakota';
  const active = m.pending && work.agents.some((a) => !a.done);
  const text = active && work.live ? liveLine(work.live) : m.pending && !m.text ? 'Putting it together' : `Worked with ${who}${m.ms ? ` for ${Math.max(1, Math.round(m.ms / 1000))}s` : ''}`;
  line.classList.toggle('active', !!m.pending && (active || !m.text));
  const span = line.querySelector('span');
  if (span.textContent !== text) span.textContent = text;
  line.setAttribute('aria-expanded', String(!!work.open));
  steps.hidden = !work.open;
  if (!work.open) return;
  steps.replaceChildren(...work.agents.map((a) => el('li', { class: a.done ? (a.ok ? 'ok' : 'failed') : 'running', 'data-agent': a.agent },
    el('div', { class: 'who' }, el('b', {}, NAMES[a.agent] || a.agent), ` ${a.title || ''}`),
    ...a.steps.slice(-8).map((s) => el('div', { class: 'step' }, s)),
    a.summary ? el('div', { class: 'summary' }, a.summary) : null)));
}

export function revealAgent(agentId) {
  if (!chat) return null;
  const m = [...chat.messages].reverse().find((x) => x.work?.agents.some((a) => agentId === 'dakota' || a.agent === agentId));
  if (!m) return null;
  m.work.open = true;
  const node = nodes.get(m.id);
  if (node) {
    drawWork(m, node);
    const li = node.querySelector(`li[data-agent="${CSS.escape(agentId)}"]`) || node.querySelector('.work');
    stick = false;
    li.scrollIntoView({ behavior: 'smooth', block: 'center' });
    li.classList.add('flash');
    setTimeout(() => li.classList.remove('flash'), 1600);
  }
  return m.work.agents.find((a) => a.agent === agentId) || m.work.agents[0];
}

function drawActions(m, node) {
  const box = node.querySelector(':scope > .actions');
  const sugg = node.querySelector('.suggest');
  if (!box) return;
  const last = chat?.messages.at(-1) === m;
  node.classList.toggle('last', last);
  if (m.pending) { box.replaceChildren(); sugg.replaceChildren(); return; }
  const items = [];
  if (m.variants?.length > 1) {
    items.push(el('span', { class: 'pager' },
      iconButton('left', 'Previous reply', () => api.variant(m, -1), 'small'),
      `${m.vi + 1}/${m.variants.length}`,
      iconButton('right', 'Next reply', () => api.variant(m, 1), 'small')));
  }
  if (m.text) {
    const speaking = api.speakingId() === m.id;
    items.push(
      iconButton('copy', 'Copy', (e) => copied(e.currentTarget, m.text), 'small'),
      iconButton(speaking ? 'stop' : 'speaker', speaking ? 'Stop reading' : 'Read aloud', () => api.speak(m, plainText(m.text)), 'small'),
      iconButton('up', 'Good reply', () => api.like(m, 1), `small${m.liked === 1 ? ' on' : ''}`),
      iconButton('down', 'Bad reply', () => api.like(m, -1), `small${m.liked === -1 ? ' on' : ''}`),
    );
  }
  if (last) items.push(iconButton('retry', 'Try again', () => api.regenerate(m), 'small'));
  box.replaceChildren(...items);
  sugg.replaceChildren(...(last ? m.suggestions || [] : []).slice(0, 3).map((s) =>
    el('button', { type: 'button', onclick: () => api.suggest(s) }, s)));
}

export function update(m) {
  const node = nodes.get(m.id);
  if (!node || m.role !== 'assistant') return;
  drawWork(m, node);
  const mem = node.querySelector('.memory');
  mem.textContent = m.memory?.length ? `Remembered: ${m.memory.join('; ')}` : '';
  const body = node.querySelector('.body');
  if (body.dataset.src !== m.text || body.dataset.pending !== String(!!m.pending)) {
    renderMarkdown(body, m.text, { onPreview: api.previewCode });
    body.dataset.src = m.text;
    body.dataset.pending = String(!!m.pending);
  }
  body.classList.toggle('streaming', !!m.pending && !!m.text);
  body.classList.toggle('waiting', !!m.pending && !m.text && !m.work?.agents.length);

  const arts = node.querySelector('.arts');
  arts.replaceChildren(...(m.artifacts || []).map(({ id, version }) => {
    const a = chat?.artifacts?.[id];
    if (!a) return '';
    const v = a.versions.find((x) => x.version === version) || a.versions.at(-1);
    if ((a.kind === 'image' || a.kind === 'svg') && v) {
      const src = v.content.startsWith('data:') ? v.content : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(v.content)}`;
      return el('button', { type: 'button', class: 'picture', 'aria-label': `Open ${a.title}`, onclick: () => api.openArtifact(id, version) }, el('img', { src, alt: a.title || '' }));
    }
    return el('button', { type: 'button', class: 'art', onclick: () => api.openArtifact(id, version) },
      el('span', { class: 'art-ic', html: icon(a.kind === 'code' ? 'file' : a.kind === 'document' ? 'file' : 'play', 20) }),
      el('span', {}, el('b', {}, a.title || 'Untitled'), el('small', {}, `${KINDS[a.kind] || a.kind}${a.versions.length > 1 ? `, version ${version}` : ''}`)));
  }));

  const src = node.querySelector('.sources');
  if (m.sources?.length) {
    const seen = new Set();
    const links = m.sources.filter((s) => /^https?:/.test(s.url) && !seen.has(s.url) && seen.add(s.url)).slice(0, 8)
      .map((s) => el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', title: s.title || s.url }, host(s.url)));
    src.replaceChildren('Sources ', ...links);
  } else src.replaceChildren();

  const err = node.querySelector('.error');
  err.replaceChildren(...(m.error ? [el('span', {}, m.error), el('button', { type: 'button', class: 'btn', onclick: () => api.regenerate(m) }, 'Try again')]
    : m.stopped ? [el('span', { class: 'stopped' }, 'You stopped this reply.')] : []));
  drawActions(m, node);
}
