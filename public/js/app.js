/* Dakota: state, chats, runs and the wiring between the socket, the UI, the avatar, voice and sight. */
import { $, el, icon, uid, toast, menu, download, closeMenu } from './ui/dom.js';
import { settings, loadChats, saveChat, removeChat } from './ui/store.js';
import * as thread from './ui/thread.js';
import * as composer from './ui/composer.js';
import * as panel from './ui/panel.js';
import { pilot, initPilot, openBrowser, closeBrowser, answerAsk, pilotProblem } from './ui/pilot.js';
import { initSidebar, drawHistory } from './ui/sidebar.js';
import { openSearch, openSettings } from './ui/dialogs.js';
import * as stage from './ui/stage.js';

const socket = io();
const BROWSER_WORDS = /^(please )?(scroll|go (back|forward|to|down|up)|back$|forward$|open|click|tap|press|type|search|next|previous|refresh|reload|zoom|select|visit|find on|read (this|the) page|close (the )?(tab|browser|page))\b/i;

let chats = [];
let chat = blankChat();
let status = null;
const runs = new Map();
let activeRun = null;

let avatar = null;
let voice = null;
let voiceFailed = false;
let voiceLoading = null;
let voiceState = 'off';
let sight = null;
let dictation = null; // text already in the box when the mic opened
let readingId = null;
let lastAvatarState = '';

function blankChat(temporary = false) {
  return { id: uid(), title: 'New chat', created: Date.now(), updated: Date.now(), messages: [], artifacts: {}, temporary };
}

/* ---------- layout ---------- */

function setView(forced) {
  const view = forced || (stage.inStage() ? 'stage' : chat.messages.length || pilot.open || panel.artifactOpen() ? 'chat' : 'home');
  const changed = document.body.dataset.view !== view;
  document.body.dataset.view = view;
  document.body.classList.toggle('temporary', !!chat.temporary);
  avatar?.setLayout(view === 'stage' ? 'stage' : view === 'home' ? 'hero' : 'dock');
  if (changed) { composer.grow(); requestAnimationFrame(() => thread.follow()); }
}

function setSidebar(open, remember = true) {
  document.body.dataset.side = open ? 'open' : 'closed';
  if (remember && innerWidth > 900) settings.set('sidebar', open);
}

function redraw() {
  drawHistory(chats, chat.id, activeRun?.msg.pending ? activeRun.chat.id : null);
  document.title = chat.messages.length ? `${chat.title} · Dakota` : 'Dakota';
}

function openChat(id) {
  const next = chats.find((c) => c.id === id);
  if (!next) return;
  panel.closeArtifact();
  chat = next;
  thread.showChat(chat);
  setView();
  redraw();
  if (innerWidth <= 900) setSidebar(false);
}

function newChat(temporary = false) {
  panel.closeArtifact();
  if (pilot.open) closeBrowser();
  chat = blankChat(temporary);
  thread.showChat(chat);
  greet();
  setView();
  redraw();
  if (innerWidth <= 900) setSidebar(false);
  composer.focusInput();
}

function greet() {
  const h = new Date().getHours();
  $('#greeting').textContent = chat.temporary ? 'Temporary chat' : h < 5 ? 'Still up? I am too.' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
  $('#subline').textContent = chat.temporary ? 'This one won’t be saved.' : status && !status.brain ? 'No model is connected yet. Add a key to the server and restart it.' : 'What can I do for you?';
}

/* ---------- avatar ---------- */

async function loadAvatar() {
  try {
    const { Avatar } = await import('./avatar/index.js');
    avatar = new Avatar($('#avatar'));
    avatar.onAgentClick = showAgent;
    setView();
    lastAvatarState = '';
    syncAvatar();
    await avatar.ready;
  } catch (error) {
    console.warn('Avatar unavailable:', error);
    document.body.classList.add('no-avatar');
  }
}

function syncAvatar() {
  const msg = activeRun?.msg;
  const talking = voice?.speaking || readingId;
  let state = 'idle';
  if (talking) state = 'speaking';
  else if (voiceState === 'hearing' || (voiceState === 'listening' && !msg?.pending)) state = 'listening';
  else if (msg?.pending) state = msg.work?.agents.some((a) => !a.done) ? 'working' : msg.text ? 'speaking' : 'thinking';
  document.body.dataset.state = state;
  if (state === lastAvatarState) return;
  lastAvatarState = state;
  avatar?.setState(state);
  avatar?.setAudio(state === 'speaking' || state === 'listening' ? voice?.analyser || null : null);
}

function showAgent(agentId) {
  const found = thread.revealAgent(agentId);
  const name = thread.NAMES[agentId] || agentId;
  if (!found) { toast(`${name} hasn’t worked in this chat yet.`); return; }
  const line = found.summary || found.steps.at(-1) || found.title;
  if (stage.inStage()) stage.caption(`${thread.NAMES[found.agent]}: ${line}`, 'you', 6000);
  else if (document.body.hasAttribute('data-artifact') || pilot.open) toast(`${thread.NAMES[found.agent]}: ${line}`, { ms: 6000 });
}

/* ---------- runs ---------- */

function titleFrom(text, attachments) {
  const t = (text || attachments[0]?.name || 'New chat').replace(/\s+/g, ' ').trim();
  if (t.length <= 40) return t.charAt(0).toUpperCase() + t.slice(1);
  const cut = t.slice(0, 40);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 40)}…`.replace(/^./, (c) => c.toUpperCase());
}

function send({ text = '', attachments = [], quote = '', webTask = false }, { spoken = false } = {}) {
  if (activeRun?.msg.pending) stopRun();
  if (sight?.source) {
    const data = sight.capture();
    if (data) attachments = [...attachments, { kind: 'image', name: `${sight.source}.jpg`, mime: 'image/jpeg', data }];
  }
  if (!text && attachments.length) text = attachments[0].kind === 'image' ? 'What do you see?' : 'Take a look at this.';
  if (!chat.messages.length) {
    chat.title = titleFrom(text, attachments);
    if (!chat.temporary) chats.unshift(chat);
  }
  const user = { id: uid(), role: 'user', text, attachments, quote, webTask };
  const reply = { id: uid(), role: 'assistant', text: '' };
  chat.messages.push(user, reply);
  thread.add(user);
  startRun(chat, user, reply, spoken);
  thread.add(reply);
  setView();
  thread.follow(true);
  redraw();
  syncAvatar();
}

function startRun(owner, user, reply, spoken) {
  const runId = uid();
  Object.assign(reply, { pending: true, text: '', error: '', stopped: false, artifacts: [], sources: [], suggestions: [], memory: [], work: { agents: [], open: false }, ms: 0, liked: 0 });
  owner.updated = Date.now();
  const run = { runId, chat: owner, msg: reply, spoken, started: Date.now() };
  runs.set(runId, run);
  activeRun = run;
  composer.setRunning(true);
  avatar?.clearAgents();
  avatar?.gesture('nod');
  saveChat(owner);
  if (!socket.connected) {
    queueMicrotask(() => fail(run, 'I can’t reach the Dakota server. Check that it’s running.'));
    return;
  }
  const before = owner.messages.slice(0, owner.messages.indexOf(user));
  socket.emit('chat:send', {
    runId,
    chatId: owner.id,
    text: user.quote ? `> ${user.quote.replace(/\n/g, '\n> ')}\n\n${user.text}` : user.text,
    attachments: user.attachments || [],
    history: before.filter((m) => m.text).slice(-24).map((m) => ({ role: m.role, text: m.text })),
    memory: settings.memory,
    artifacts: Object.values(owner.artifacts).filter((a) => !a.local).map((a) => ({ id: a.id, kind: a.kind, title: a.title, content: a.kind === 'image' ? '' : a.versions.at(-1).content })),
    spoken,
    webTask: !!user.webTask,
  });
}

let renderQueued = null;
function render(run, now) {
  if (run.chat !== chat) return;
  const paint = () => { renderQueued = null; thread.update(run.msg); };
  if (now) { clearTimeout(renderQueued); paint(); } else renderQueued ||= setTimeout(paint, 45);
}

function finish(run) {
  run.msg.pending = false;
  run.msg.ms ||= Date.now() - run.started;
  run.msg.work?.agents.forEach((a) => { if (!a.done) { a.done = true; a.ok = false; } });
  run.chat.updated = Date.now();
  if (activeRun === run) { composer.setRunning(false); stage.stageStatus(''); }
  render(run, true);
  saveChat(run.chat);
  redraw();
  syncAvatar();
}

function fail(run, message) {
  run.msg.error = message;
  finish(run);
  if (stage.inStage()) stage.caption(message, 'you');
}

function stopRun() {
  const run = activeRun;
  if (!run?.msg.pending) return;
  socket.emit('chat:stop', { runId: run.runId });
  runs.delete(run.runId);
  run.msg.stopped = true;
  voice?.hush();
  avatar?.clearAgents();
  finish(run);
}

const on = (event, handler) => socket.on(event, (data = {}) => { const run = runs.get(data.runId); if (run) handler(run, data); });

on('run:plan', (run, { tasks }) => { avatar?.planAgents(tasks || []); });
on('agent:start', (run, { taskId, agent, title }) => {
  run.msg.work.agents.push({ key: taskId, agent, title, steps: [] });
  run.msg.work.live = { agent, text: title };
  avatar?.agentStart(agent, title);
  if (run === activeRun) stage.stageStatus(thread.liveLine(run.msg.work.live));
  render(run, true);
  syncAvatar();
});
on('agent:step', (run, { taskId, agent, text }) => {
  const task = run.msg.work.agents.find((a) => a.key === taskId) || run.msg.work.agents.find((a) => a.agent === agent);
  task?.steps.push(text);
  run.msg.work.live = { agent, text };
  avatar?.agentStep(agent, text);
  if (run === activeRun) stage.stageStatus(thread.liveLine(run.msg.work.live));
  render(run);
});
on('agent:done', (run, { taskId, agent, ok, summary }) => {
  const task = run.msg.work.agents.find((a) => a.key === taskId) || run.msg.work.agents.find((a) => a.agent === agent);
  if (task) Object.assign(task, { done: true, ok, summary });
  const still = run.msg.work.agents.find((a) => !a.done);
  run.msg.work.live = still ? { agent: still.agent, text: still.steps.at(-1) || still.title } : null;
  avatar?.agentDone(agent, ok);
  if (run === activeRun) stage.stageStatus(still ? thread.liveLine(run.msg.work.live) : '');
  render(run, true);
  syncAvatar();
});
on('agent:link', (run, { from, to, kind }) => avatar?.link(from, to, kind));
on('run:token', (run, { text }) => {
  run.msg.text += text;
  if (run.spoken) voice?.say(text);
  // With a voice, the words appear when he says them; without one, as they are written.
  if (stage.inStage() && !run.captioned && (!run.spoken || !voice || !status?.tts || voiceFailed)) stage.caption(run.msg.text.split(/(?<=[.!?])\s+/).filter(Boolean).at(-1), 'dakota');
  render(run);
  syncAvatar();
});
on('run:sources', (run, { sources }) => { run.msg.sources = [...run.msg.sources, ...(sources || [])]; render(run, true); });
on('run:artifact', (run, { artifact }) => {
  const { id, kind, title, content, language } = artifact;
  const version = artifact.version || 1;
  const entry = run.chat.artifacts[id] ||= { id, kind, title, versions: [] };
  Object.assign(entry, { kind, title });
  entry.versions = [...entry.versions.filter((v) => v.version !== version), { version, content, language }].sort((a, b) => a.version - b.version);
  run.msg.artifacts = [...run.msg.artifacts.filter((a) => a.id !== id), { id, version }];
  render(run, true);
  saveChat(run.chat);
  if (run.chat !== chat) return;
  avatar?.gesture('point');
  panel.refreshArtifact(run.chat.artifacts, id, version);
  const inline = kind === 'image' || kind === 'svg';
  if (stage.inStage() || (!inline && innerWidth > 900)) panel.openArtifact(run.chat.artifacts, id, version);
});
on('run:memory', (run, { facts }) => {
  const fresh = settings.remember(facts || []);
  if (fresh.length) { run.msg.memory = [...run.msg.memory, ...fresh]; render(run, true); }
});
on('run:suggest', (run, { items }) => { run.msg.suggestions = (items || []).slice(0, 3); render(run, true); saveChat(run.chat); });
on('run:done', (run, { text, ms }) => {
  if (text) run.msg.text = text;
  run.msg.ms = ms;
  finish(run);
  if (run.spoken) voice?.flush();
  else if (settings.speak && run.chat === chat) import('./ui/markdown.js').then((m) => readAloud(run.msg, m.plainText(run.msg.text)));
  if (run.msg.work.agents.length) avatar?.gesture(run.msg.artifacts.length ? 'celebrate' : 'nod');
});
on('run:error', (run, { message }) => fail(run, message || 'Something went wrong.'));

socket.on('disconnect', () => {
  document.body.classList.add('offline');
  if (activeRun?.msg.pending) fail(activeRun, 'The connection dropped before I finished.');
});
socket.on('connect', () => { document.body.classList.remove('offline'); loadStatus(); });
socket.on('connect_error', () => {
  document.body.classList.add('offline');
  loadStatus();
});

async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    // The server has a passcode and this browser has not signed in yet.
    if (res.status === 401) { location.assign('/login'); return; }
    status = res.ok ? await res.json() : null;
  } catch { status = null; }
  if (!chat.messages.length) greet();
}

/* ---------- voice and sight ---------- */

function getVoice() {
  voiceLoading ||= import('./voice.js').then(({ Voice }) => {
    voice = new Voice({ status });
    const on = (name, fn) => voice.addEventListener(name, (e) => fn(e.detail || {}));
    on('state', ({ state }) => {
      voiceState = state;
      $('#mic').classList.toggle('live', dictation !== null && (state === 'listening' || state === 'hearing'));
      if (stage.inStage() && state === 'hearing') stage.caption('…', 'you');
      lastAvatarState = '';
      syncAvatar();
    });
    on('partial', ({ text }) => {
      if (stage.inStage()) stage.caption(text, 'you');
      else if (dictation !== null) composer.setText(`${dictation}${text}`);
    });
    on('final', ({ text }) => {
      if (stage.inStage()) { if (!stage.isMuted()) heard(text); return; }
      if (dictation === null) return;
      composer.setText(`${dictation}${text}`);
      endDictation();
    });
    on('bargein', () => stopRun());
    on('caption', ({ text }) => { if (activeRun) activeRun.captioned = true; voiceFailed = false; stage.caption(text, 'dakota'); syncAvatar(); });
    on('problem', ({ message }) => {
      voiceFailed = true;
      endDictation();
      if (stage.inStage()) stage.caption(message, 'you'); else toast(message);
    });
    return voice;
  }).catch((error) => { console.warn('Voice unavailable:', error); voiceLoading = null; return null; });
  return voiceLoading;
}

function heard(text) {
  // Speech recognition hears "dot gov" as ".governor".
  const said = (text || '').trim().replace(/\.(governor|government)\b/i, '.gov').replace(/\.(calm|come)\b/i, '.com');
  if (!said) return;
  stage.caption(said, 'you');
  voice?.hush(); // whatever was still queued belongs to the last request
  if (pilot.ask && /^(yes|yeah|yep|allow|go ahead|do it|sure|confirm)\b/i.test(said)) { answerAsk(true); return; }
  if (pilot.ask && /^(no|nope|don.t|cancel|deny)\b/i.test(said)) { answerAsk(false); return; }
  if (/^(stop|quiet|be quiet|hush)[.!]?$/i.test(said)) { voice?.hush(); stopRun(); return; }
  if (/^(exit|leave|stop) (hands.?free|listening)/i.test(said)) { stage.leaveStage(); return; }
  if (pilot.open && said.length < 90 && BROWSER_WORDS.test(said)) {
    if (/close (the )?browser/i.test(said)) closeBrowser();
    else socket.emit('pilot:say', { text: said });
    return;
  }
  send({ text: said }, { spoken: true });
}

function endDictation() {
  dictation = null;
  $('#mic').classList.remove('live');
  $('#mic').setAttribute('aria-pressed', 'false');
}

async function dictate() {
  const v = await getVoice();
  if (!v) { toast('Voice isn’t available right now.'); return; }
  if (dictation !== null) { v.stopListening(); endDictation(); return; }
  const have = composer.getText().trim();
  dictation = have ? `${have} ` : '';
  $('#mic').classList.add('live');
  $('#mic').setAttribute('aria-pressed', 'true');
  try {
    const result = await v.listenOnce();
    const text = typeof result === 'string' ? result : result?.text;
    if (text && dictation !== null) { composer.setText(`${dictation}${text}`); endDictation(); composer.focusInput(); }
  } catch { toast('I can’t reach your microphone.'); endDictation(); }
}

let readTimer;
function stopReading() {
  clearInterval(readTimer);
  const id = readingId;
  readingId = null;
  const m = chat.messages.find((x) => x.id === id);
  if (m) thread.update(m);
  syncAvatar();
}
async function readAloud(msg, text) {
  const v = await getVoice();
  if (!v) { toast('Voice isn’t available right now.'); return; }
  if (readingId === msg.id) { v.hush(); stopReading(); return; }
  v.hush();
  stopReading();
  readingId = msg.id;
  v.say(text);
  v.flush();
  thread.update(msg);
  syncAvatar();
  let spoke = false;
  let quiet = 0;
  readTimer = setInterval(() => {
    if (v.speaking) { spoke = true; quiet = 0; } else if (++quiet > (spoke ? 2 : 30)) stopReading();
    syncAvatar();
  }, 300);
}

async function useSight(source) {
  if (!sight) {
    try {
      const { Sight } = await import('./sight.js');
      sight = new Sight();
    } catch { toast('Camera and screen sharing aren’t available right now.'); return; }
    sight.addEventListener('face', ({ detail }) => {
      if (!detail.present) return;
      avatar?.lookAt(detail.x, detail.y);
      avatar?.setMood(detail.mood || 0);
    });
    sight.addEventListener('gesture', ({ detail }) => gesture(detail.name));
    sight.addEventListener('problem', ({ detail }) => { toast(detail.message); drawSight(); });
    sight.addEventListener('ended', drawSight);
  }
  if (sight.source === source) sight.stop();
  else {
    const video = $('#selfview video');
    try { await (source === 'camera' ? sight.startCamera(video) : sight.startScreen(video)); } catch { toast(source === 'camera' ? 'I can’t reach your camera.' : 'Screen sharing didn’t start.'); }
  }
  drawSight();
}

function drawSight() {
  const source = sight?.source || null;
  $('#selfview').hidden = !source;
  $('#selfview').classList.toggle('mirror', source === 'camera');
  for (const name of ['camera', 'screen']) $(`#${name}`).setAttribute('aria-pressed', String(source === name));
}

function gesture(name) {
  if (name === 'palm') { voice?.hush(); stopReading(); stopRun(); return; }
  if (name === 'wave') {
    avatar?.gesture('wave');
    if (!stage.inStage()) stage.enterStage().then(() => stage.caption('Hi. I’m listening.', 'dakota'));
    return;
  }
  const yes = name === 'thumbs-up';
  if (answerAsk(yes)) return;
  const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && !m.pending);
  if (last) like(last, yes ? 1 : -1, true);
}

/* ---------- message actions ---------- */

function like(m, value, force) {
  m.liked = !force && m.liked === value ? 0 : value;
  if (m.liked === 1) avatar?.gesture('celebrate');
  if (m.liked === -1) avatar?.gesture('shake');
  thread.update(m);
  saveChat(chat);
}

const SNAPSHOT = ['text', 'artifacts', 'sources', 'work', 'suggestions', 'memory', 'ms', 'error', 'stopped', 'liked'];
const snapshot = (m) => Object.fromEntries(SNAPSHOT.map((k) => [k, m[k]]));

function regenerate(m) {
  if (activeRun?.msg.pending) return;
  const i = chat.messages.indexOf(m);
  const user = chat.messages[i - 1];
  if (!user) return;
  if (m.text) {
    m.variants ||= [snapshot(m)];
    m.variants[m.vi ?? 0] = snapshot(m);
    m.variants.push({});
    m.vi = m.variants.length - 1;
  }
  chat.messages.length = i + 1;
  startRun(chat, user, m, false);
  thread.showChat(chat);
  redraw();
  syncAvatar();
}

function variant(m, by) {
  if (m.pending) return;
  m.variants[m.vi] = snapshot(m);
  m.vi = (m.vi + by + m.variants.length) % m.variants.length;
  Object.assign(m, m.variants[m.vi]);
  thread.update(m);
  saveChat(chat);
}

function edit(m, text) {
  if (activeRun?.msg.pending) stopRun();
  chat.messages.length = chat.messages.indexOf(m);
  thread.showChat(chat);
  if (!chat.messages.length) chats = chats.filter((c) => c !== chat);
  send({ text, attachments: m.attachments || [], quote: m.quote, webTask: m.webTask });
}

function previewCode(kind, content) {
  let hash = 0;
  for (const c of content) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  const id = `preview-${hash >>> 0}`;
  chat.artifacts[id] = { id, kind, title: 'Preview', local: true, versions: [{ version: 1, content }] };
  panel.openArtifact(chat.artifacts, id);
}

function exportChat(target) {
  const body = target.messages.map((m) => `## ${m.role === 'user' ? 'You' : 'Dakota'}\n\n${m.text}`).join('\n\n');
  download(`${target.title.replace(/[^\w\- ]+/g, '').trim() || 'chat'}.md`, `# ${target.title}\n\n${body}\n`, 'text/markdown');
}

const doomed = new Set();
function deleteChat(target) {
  if (activeRun?.chat === target) stopRun();
  chats = chats.filter((c) => c !== target);
  doomed.add(target.id);
  if (target === chat) newChat(); else redraw();
  toast('Chat deleted', {
    action: 'Undo',
    ms: 6000,
    onAction: () => { doomed.delete(target.id); chats.push(target); chats.sort((a, b) => b.updated - a.updated); redraw(); },
    onExpire: () => { if (doomed.delete(target.id)) removeChat(target.id); },
  });
}
addEventListener('pagehide', () => doomed.forEach((id) => removeChat(id)));

function search() {
  openSearch(chats, [
    { label: 'New chat', icon: 'compose', hint: '⌘⇧O', run: () => newChat() },
    { label: 'Talk hands-free', icon: 'wave', hint: '⌘⇧Space', run: () => stage.enterStage() },
    { label: 'Temporary chat', icon: 'ghost', run: () => newChat(true) },
    { label: 'Open live browser', icon: 'cursor', run: () => openBrowser() },
    { label: 'Turn on camera', icon: 'camera', run: () => useSight('camera') },
    { label: 'Settings', icon: 'gear', run: showSettings },
  ], openChat);
}

function showSettings() {
  openSettings({
    status,
    onSpeakChange: (on) => { if (!on) { voice?.hush(); stopReading(); } },
    onClearChats: () => { stopRun(); chats.forEach((c) => removeChat(c.id)); chats = []; newChat(); },
  });
}

/* ---------- boot ---------- */

function init() {
  document.querySelectorAll('[data-icon]').forEach((n) => n.insertAdjacentHTML('afterbegin', icon(n.dataset.icon, +n.dataset.size || 20)));
  setSidebar(innerWidth > 900 && settings.sidebar, false);

  thread.initThread({
    regenerate, edit, variant, like, previewCode,
    speak: readAloud,
    speakingId: () => readingId,
    openArtifact: (id, version) => panel.openArtifact(chat.artifacts, id, version),
    suggest: (text) => send({ text }),
    quote: composer.setQuote,
  });
  composer.initComposer({
    send,
    stop: stopRun,
    dictate,
    sight: useSight,
    openBrowser: () => openBrowser(),
    handsFree: () => stage.enterStage(),
  });
  panel.initPanel(() => {
    if (panel.artifactOpen() && innerWidth < 1500 && innerWidth > 900) setSidebar(false, false);
    setView();
  });
  initPilot(socket, () => {
    if (pilot.open && !pilot.wasOpen) { panel.closeArtifact(); if (innerWidth < 1500 && innerWidth > 900) setSidebar(false, false); }
    pilot.wasOpen = pilot.open;
    setView();
  });
  socket.on('pilot:ask', (ask) => { if (stage.inStage()) { stage.caption(ask.question, 'dakota'); voice?.say(ask.question); voice?.flush(); } });
  socket.on('run:error', ({ runId, message }) => { if (!runId && pilot.open) pilotProblem(message); });
  initSidebar({
    open: openChat,
    redraw,
    remove: deleteChat,
    exportChat,
    rename: (c, title) => { c.title = title; saveChat(c); redraw(); },
    pin: (c) => { c.pinned = !c.pinned; saveChat(c); redraw(); },
  });
  stage.initStage({
    voice: getVoice,
    view: (v) => { setView(v); if (!v) { thread.follow(true); composer.focusInput(); } syncAvatar(); },
  });

  for (const b of document.querySelectorAll('[data-act]')) {
    b.addEventListener('click', () => ({
      new: () => newChat(),
      search,
      settings: showSettings,
      sidebar: () => setSidebar(document.body.dataset.side !== 'open'),
      share: () => (chat.messages.length ? exportChat(chat) : toast('There’s nothing to export yet.')),
      temporary: () => newChat(!chat.temporary),
    })[b.dataset.act]());
  }
  $('#brand').addEventListener('click', (e) => menu(e.currentTarget, [
    { label: 'Dakota', hint: status?.model || '', checked: false, run: () => showSettings() },
    { label: 'Temporary chat', icon: 'ghost', checked: !!chat.temporary, run: () => newChat(!chat.temporary) },
    { label: 'Talk hands-free', icon: 'wave', run: () => stage.enterStage() },
  ]));
  for (const b of document.querySelectorAll('#starters button')) b.addEventListener('click', () => send({ text: b.textContent }));
  $('#scrim').addEventListener('click', () => setSidebar(false));
  $('#selfview button').addEventListener('click', () => { sight?.stop(); drawSight(); });
  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('pointerdown', (e) => { if (e.target === d) d.close(); });
  }

  addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.shiftKey && e.code === 'Space') { e.preventDefault(); stage.inStage() ? stage.leaveStage() : stage.enterStage(); return; }
    if (document.querySelector('dialog[open]')) return;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); closeMenu(); search(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); newChat(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); setSidebar(document.body.dataset.side !== 'open'); }
    else if (e.key === 'Escape' && !e.defaultPrevented) {
      if (stage.inStage()) stage.leaveStage();
      else if (activeRun?.msg.pending) stopRun();
      else if (panel.artifactOpen() && !document.fullscreenElement) panel.closeArtifact();
    } else if (!mod && e.key.length === 1 && document.activeElement === document.body && !stage.inStage()) $('#input').focus();
  });

  new ResizeObserver(([entry]) => {
    document.documentElement.style.setProperty('--dockh', `${Math.round(entry.borderBoxSize[0].blockSize)}px`);
  }).observe($('#dock'), { box: 'border-box' });

  thread.showChat(chat);
  greet();
  setView();
  loadStatus();
  loadAvatar();
  loadChats().then((list) => {
    chats = [...chats, ...list.filter((c) => !chats.some((x) => x.id === c.id))];
    for (const c of chats) for (const m of c.messages) if (m.pending) { m.pending = false; m.stopped = true; }
    redraw();
  });
  composer.focusInput();
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
}

init();
