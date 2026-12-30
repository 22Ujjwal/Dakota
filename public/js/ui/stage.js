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

/* A spoken sentence as short phrases, so nobody at the back has to read a paragraph. */
function phrases(text) {
  const out = [];
  let line = [];
  for (const word of text.split(' ')) {
    line.push(word);
    const pause = /[,;:.!?]$/.test(word);
    if (line.length >= 9 || (pause && line.length >= 5)) { out.push(line); line = []; }
  }
  if (line.length) { if (line.length < 3 && out.length) out.at(-1).push(...line); else out.push(line); }
  return out.map((l) => l.join(' '));
}

let phraseTimers = [];
export function caption(text, who = 'dakota', fade = 0) {
  if (!active) return;
  clearTimeout(clearTimer);
  phraseTimers.forEach(clearTimeout);
  phraseTimers = [];
  const box = $('#caption');
  const span = box.firstElementChild;
  const words = String(text || '').replace(/\s+/g, ' ').trim();
  box.dataset.who = who;
  box.classList.remove('gone');
  if (who === 'dakota') {
    let at = 0;
    phrases(words).forEach((phrase, i) => {
      if (i === 0) span.textContent = phrase;
      else phraseTimers.push(setTimeout(() => { span.textContent = phrase; }, at));
      at += phrase.length * 62; // his speaking pace
    });
  } else {
    // What you are saying: keep the newest words.
    const all = words.split(' ');
    span.textContent = all.length > 14 ? `… ${all.slice(-12).join(' ')}` : words;
  }
  if (fade) clearTimer = setTimeout(() => box.classList.add('gone'), fade);
}

export function stageStatus(text) {
  const node = $('#stage-status');
  node.hidden = !text;
  node.lastElementChild.textContent = text || '';
}

export const isMuted = () => muted;
