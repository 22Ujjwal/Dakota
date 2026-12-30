/* The composer: text, attachments, quote, dictation, camera and screen. */
import { $, el, icon, iconButton, toast, menu } from './dom.js';

const TEXTISH = /\.(txt|md|markdown|json|jsonl|csv|tsv|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|zsh|sql|html|htm|css|scss|xml|yaml|yml|toml|ini|log|r|m|scala|lua|dart|vue|svelte)$/i;

let api = {};
let files = [];
let quote = '';
let running = false;
export let webTask = false;

const input = () => $('#input');

export function initComposer(handlers) {
  api = handlers;
  const box = input();
  box.addEventListener('input', () => { grow(); sync(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  $('#composer').addEventListener('pointerdown', (e) => { if (e.target.id === 'composer' || e.target.id === 'pill') { e.preventDefault(); box.focus(); } });
  $('#go').addEventListener('click', () => {
    if (running && !hasContent()) api.stop();
    else if (hasContent()) submit();
    else api.handsFree();
  });
  $('#mic').addEventListener('click', () => api.dictate());
  $('#attach').addEventListener('click', (e) => menu(e.currentTarget, [
    { label: 'Add photos and files', icon: 'clip', run: () => $('#file').click() },
    { label: 'Use the web for this', icon: 'globe', checked: webTask, run: () => setWeb(!webTask) },
    { label: 'Open live browser', icon: 'cursor', run: () => api.openBrowser() },
    null,
    { label: 'Turn on camera', icon: 'camera', run: () => api.sight('camera') },
    { label: 'Share your screen', icon: 'screen', run: () => api.sight('screen') },
  ]));
  $('#camera').addEventListener('click', () => api.sight('camera'));
  $('#screen').addEventListener('click', () => api.sight('screen'));
  $('#file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  document.addEventListener('paste', (e) => {
    const list = [...(e.clipboardData?.files || [])];
    if (list.length) { e.preventDefault(); addFiles(list); }
  });
  let depth = 0;
  const has = (e) => e.dataTransfer?.types.includes('Files');
  addEventListener('dragenter', (e) => { if (has(e)) { depth++; document.body.classList.add('dragging'); } });
  addEventListener('dragleave', (e) => { if (has(e) && --depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  addEventListener('dragover', (e) => { if (has(e)) e.preventDefault(); });
  addEventListener('drop', (e) => {
    if (!has(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    addFiles(e.dataTransfer.files);
  });
  sync();
}

function setWeb(on) {
  webTask = on;
  drawChips();
}

async function downscale(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  const png = file.type === 'image/png' && file.size < 600_000 && scale === 1;
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { mime: png ? 'image/png' : 'image/jpeg', data: canvas.toDataURL(png ? 'image/png' : 'image/jpeg', 0.86) };
}

export async function addFiles(list) {
  for (const file of [...list].slice(0, 8 - files.length)) {
    try {
      if (file.type.startsWith('image/')) files.push({ kind: 'image', name: file.name || 'image', ...await downscale(file) });
      else if (file.type.startsWith('text/') || /json|xml|javascript/.test(file.type) || TEXTISH.test(file.name)) {
        if (file.size > 600_000) toast(`${file.name} is long, so only the start is attached.`);
        files.push({ kind: 'text', name: file.name, mime: file.type || 'text/plain', data: (await file.slice(0, 600_000).text()).slice(0, 200_000) });
      } else toast('Dakota can read images, text and code files.');
    } catch { toast(`Couldn’t read ${file.name}.`); }
  }
  drawChips();
  input().focus();
}

export function setQuote(text) {
  quote = text;
  drawChips();
  input().focus();
}

function drawChips() {
  const row = $('#chips');
  const items = [];
  if (quote) {
    items.push(el('div', { class: 'chip quote-chip', html: icon('quote', 16) }, el('span', {}, quote), iconButton('close', 'Remove quote', () => { quote = ''; drawChips(); }, 'x')));
  }
  files.forEach((f, i) => {
    const remove = iconButton('close', `Remove ${f.name}`, () => { files.splice(i, 1); drawChips(); }, 'x');
    items.push(f.kind === 'image'
      ? el('div', { class: 'chip image' }, el('img', { src: f.data, alt: f.name }), remove)
      : el('div', { class: 'chip', html: icon('file', 18) }, el('span', {}, f.name), remove));
  });
  if (webTask) items.push(el('div', { class: 'chip', html: icon('globe', 18) }, el('span', {}, 'Web'), iconButton('close', 'Stop using the web', () => setWeb(false), 'x')));
  row.replaceChildren(...items);
  row.hidden = !items.length;
  sync();
}

const hasContent = () => !!input().value.trim() || files.length > 0;

export function grow() {
  const box = input();
  const pill = $('#pill');
  pill.classList.remove('tall');
  box.style.height = 'auto';
  if (box.scrollHeight > 44) pill.classList.add('tall');
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight, 208)}px`;
}

function sync() {
  const go = $('#go');
  const mode = running && !hasContent() ? 'stop' : hasContent() ? 'send' : 'wave';
  if (go.dataset.mode === mode) return;
  go.dataset.mode = mode;
  go.innerHTML = icon(mode, 20);
  const label = { stop: 'Stop', send: 'Send message', wave: 'Talk hands-free (⌘⇧Space)' }[mode];
  go.setAttribute('aria-label', label);
  go.title = label;
}

function submit() {
  if (!hasContent()) return;
  const payload = { text: input().value.trim(), attachments: files, quote, webTask };
  input().value = '';
  files = [];
  quote = '';
  webTask = false;
  drawChips();
  grow();
  api.send(payload);
}

export function takeAttachments() {
  const list = files;
  files = [];
  drawChips();
  return list;
}
export function setRunning(on) { running = on; sync(); }
export function setText(text) { input().value = text; grow(); sync(); }
export function getText() { return input().value; }
export function focusInput() { if (matchMedia('(pointer: fine)').matches) input().focus(); }
