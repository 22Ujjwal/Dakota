/* Hands-free: avatar full screen, one line of very large captions, nothing else. */
import { $, icon, toast } from './dom.js';

let api = {};
let active = false;
let muted = false;
let idleTimer;
let clearTimer;

export function initStage(handlers) {
  api = handlers;
  $('#stage-exit').addEventListener('click', leaveStage);
  $('#stage-mute').addEventListener('click', toggleMute);
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) addEventListener(type, wake, { passive: true });
}

function wake() {
  if (!active) return;
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), 3000);
}

function drawMute() {
  const b = $('#stage-mute');
  b.innerHTML = icon(muted ? 'micOff' : 'mic', 26);
  b.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  b.setAttribute('aria-pressed', String(muted));
}

export const inStage = () => active;

export async function enterStage() {
  if (active) return;
  active = true;
  muted = false;
  drawMute();
  $('#stage-exit').innerHTML = icon('close', 26);
  api.view('stage');
  caption('Just talk', 'you');
  wake();
  const voice = await api.voice();
  if (!active) return;
  if (!voice) { caption('Voice isn’t available right now', 'you'); return; }
  try { await voice.setHandsFree(true); } catch { caption('I can’t reach your microphone', 'you'); }
}

export async function leaveStage() {
  if (!active) return;
  active = false;
  clearTimeout(idleTimer);
  clearTimeout(clearTimer);
  document.body.classList.remove('idle');
  api.view(null);
  const voice = await api.voice();
  voice?.hush();
  voice?.setHandsFree(false);
}

async function toggleMute() {
  muted = !muted;
  drawMute();
  const voice = await api.voice();
  await voice?.setHandsFree(!muted);
  caption(muted ? 'Muted' : 'Listening', 'you', 1800);
}

/* Keeps the newest words visible: at most two lines at arena size. */
export function caption(text, who = 'dakota', fade = 0) {
  if (!active) return;
  clearTimeout(clearTimer);
  const box = $('#caption');
  const span = box.firstElementChild;
  const words = String(text || '').replace(/\s+/g, ' ').trim();
  box.dataset.who = who;
  span.textContent = words;
  let parts = words.split(' ');
  while (parts.length > 4 && span.offsetHeight > parseFloat(getComputedStyle(span).lineHeight) * 2.2) {
    parts = parts.slice(Math.ceil(parts.length * 0.15));
    span.textContent = `… ${parts.join(' ')}`;
  }
  box.classList.remove('gone');
  if (fade) clearTimer = setTimeout(() => box.classList.add('gone'), fade);
}

export function stageStatus(text) {
  const node = $('#stage-status');
  node.hidden = !text;
  node.lastElementChild.textContent = text || '';
}

export const isMuted = () => muted;
