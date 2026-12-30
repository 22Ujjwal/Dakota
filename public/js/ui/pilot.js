/* Live browser panel: frames on a canvas, gliding cursor, passthrough input. */
import { $, el, icon } from './dom.js';

let socket;
let onChange = () => {};
export const pilot = { open: false, url: '', title: '', busy: false, step: '', ask: null };

export function initPilot(sock, changed) {
  socket = sock;
  onChange = changed;
  const canvas = $('#pilot-canvas');
  const ctx = canvas.getContext('2d');
  const cursor = $('#pilot-cursor');
  let decoding = false;
  let next = null;

  async function paint() {
    if (decoding || !next) return;
    const frame = next;
    next = null;
    decoding = true;
    try {
      const img = new Image();
      img.src = `data:image/jpeg;base64,${frame.data}`;
      await img.decode();
      if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
        fit();
      }
      ctx.drawImage(img, 0, 0);
      $('#pilot-view').classList.add('live');
    } catch { /* a broken frame: wait for the next */ }
    decoding = false;
    paint();
  }

  const view = $('#pilot-view');
  const stage = $('#pilot-screen');
  function fit() {
    const w = view.clientWidth;
    const h = view.clientHeight;
    const ratio = canvas.width / canvas.height;
    const width = Math.min(w, h * ratio);
    stage.style.width = `${width}px`;
    stage.style.height = `${width / ratio}px`;
  }
  new ResizeObserver(fit).observe(view);

  socket.on('pilot:frame', (f) => { next = f; paint(); });
  socket.on('pilot:cursor', ({ x, y, click }) => {
    cursor.hidden = false;
    cursor.style.left = `${x * 100}%`;
    cursor.style.top = `${y * 100}%`;
    if (click) {
      const ring = el('i', { class: 'ripple', style: `left:${x * 100}%;top:${y * 100}%` });
      stage.append(ring);
      setTimeout(() => ring.remove(), 700);
    }
  });
  socket.on('pilot:state', (s) => {
    Object.assign(pilot, { open: !!s.open, url: s.url || '', title: s.title || '', busy: !!s.busy, step: s.step || '' });
    if (!pilot.open) { pilot.ask = null; cursor.hidden = true; view.classList.remove('live'); ctx.clearRect(0, 0, canvas.width, canvas.height); }
    draw();
    onChange();
  });
  socket.on('pilot:ask', (ask) => { pilot.ask = ask; pilot.open = true; draw(); onChange(); });

  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  canvas.addEventListener('click', (e) => { canvas.focus(); socket.emit('pilot:input', { type: 'click', ...at(e) }); });
  let scroll = 0;
  let scrollTimer;
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    scroll += e.deltaY;
    const point = at(e);
    scrollTimer ||= setTimeout(() => { socket.emit('pilot:input', { type: 'scroll', ...point, dy: scroll }); scroll = 0; scrollTimer = null; }, 80);
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key.length === 1) socket.emit('pilot:input', { type: 'type', text: e.key });
    else socket.emit('pilot:input', { type: 'key', key: e.key });
  });

  $('#pilot-address').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    let url = e.target.value.trim();
    if (!url) return;
    if (!/^https?:\/\//.test(url)) url = /^[^\s]+\.[a-z]{2,}(\/.*)?$/i.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`;
    openBrowser(url);
    canvas.focus();
  });
  $('#pilot-back').addEventListener('click', () => socket.emit('pilot:say', { text: 'go back' }));
  $('#pilot-close').addEventListener('click', closeBrowser);
}

export function openBrowser(url) {
  pilot.open = true;
  draw();
  onChange();
  socket.emit('pilot:open', url ? { url } : {});
}
export function closeBrowser() {
  socket.emit('pilot:close', {});
  pilot.open = false;
  pilot.ask = null;
  draw();
  onChange();
}
export function answerAsk(allow) {
  if (!pilot.ask) return false;
  socket.emit('pilot:answer', { id: pilot.ask.id, allow });
  pilot.ask = null;
  draw();
  return true;
}
export function pilotProblem(message) {
  pilot.step = message;
  draw();
}

function draw() {
  if (pilot.open) document.body.dataset.pilot = 'open';
  else delete document.body.dataset.pilot;
  const address = $('#pilot-address');
  if (document.activeElement !== address) address.value = pilot.url === 'about:blank' ? '' : pilot.url;
  $('#pilot-step').textContent = pilot.step || (pilot.busy ? 'Working' : 'Say “scroll down” or “open the second one”');
  $('#pilot-step').parentElement.classList.toggle('busy', pilot.busy);
  const box = $('#pilot-ask');
  box.hidden = !pilot.ask;
  if (!pilot.ask) return;
  const takeover = pilot.ask.kind === 'takeover';
  box.replaceChildren(
    el('p', {}, pilot.ask.question),
    el('button', { type: 'button', class: 'btn primary', onclick: () => answerAsk(true) }, takeover ? 'I’ve done it' : 'Allow'),
    el('button', { type: 'button', class: 'btn', onclick: () => answerAsk(false) }, takeover ? 'Cancel' : 'Don’t allow'),
  );
}
