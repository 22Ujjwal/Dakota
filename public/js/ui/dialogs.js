/* Search palette and settings (memory, voice, shortcuts). */
import { $, el, icon, iconButton } from './dom.js';
import { settings } from './store.js';
import { groupOf } from './sidebar.js';

export function openSearch(chats, actions, openChat) {
  const dialog = $('#search');
  const input = dialog.querySelector('input');
  const out = dialog.querySelector('.results');
  let sel = 0;
  let rows = [];
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const acts = actions.filter((a) => !q || a.label.toLowerCase().includes(q));
    const found = [];
    for (const c of chats) {
      if (!q) { found.push({ chat: c, snippet: '' }); continue; }
      const hit = c.messages.find((m) => m.text.toLowerCase().includes(q));
      if (!c.title.toLowerCase().includes(q) && !hit) continue;
      const at = hit ? hit.text.toLowerCase().indexOf(q) : -1;
      found.push({ chat: c, snippet: hit ? hit.text.slice(Math.max(0, at - 30), at + 70).replace(/\s+/g, ' ') : '' });
    }
    rows = [
      ...acts.map((a) => ({ label: a.label, icon: a.icon, hint: a.hint, run: a.run })),
      ...found.slice(0, 30).map((f) => ({ label: f.chat.title, snippet: f.snippet, hint: groupOf(f.chat.updated), run: () => openChat(f.chat.id) })),
    ];
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    out.replaceChildren(...rows.map((r, i) => el('button', {
      type: 'button', class: i === sel ? 'sel' : '', role: 'option', 'aria-selected': String(i === sel),
      onclick: () => { dialog.close(); r.run(); },
      onpointermove: () => { if (sel !== i) { sel = i; mark(); } },
    }, el('span', { class: 'ri', html: icon(r.icon || 'compose', 18) }),
    el('span', { class: 'rl' }, r.label, r.snippet ? el('small', {}, r.snippet) : null),
    r.hint ? el('kbd', {}, r.hint) : null)));
    if (!rows.length) out.append(el('p', { class: 'empty' }, 'No matches.'));
  };
  const mark = () => [...out.children].forEach((n, i) => { n.classList.toggle('sel', i === sel); n.setAttribute('aria-selected', String(i === sel)); });
  input.oninput = () => { sel = 0; draw(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % (rows.length || 1);
      mark();
      out.children[sel]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); const r = rows[sel]; if (r) { dialog.close(); r.run(); } }
  };
  input.value = '';
  draw();
  dialog.showModal();
  input.focus();
}

export function openSettings({ status, onClearChats, onSpeakChange }) {
  const dialog = $('#settings');
  const memory = () => {
    const list = dialog.querySelector('.memory-list');
    list.replaceChildren(...settings.memory.map((fact, i) => el('li', {}, el('span', {}, fact),
      iconButton('trash', 'Forget this', () => { settings.set('memory', settings.memory.filter((_, j) => j !== i)); memory(); }, 'small'))));
    if (!settings.memory.length) list.append(el('li', { class: 'empty' }, 'Nothing yet. Tell Dakota something about you and it will show up here.'));
    dialog.querySelector('#forget-all').hidden = !settings.memory.length;
  };
  memory();
  const speak = dialog.querySelector('#speak');
  speak.checked = settings.speak;
  speak.onchange = () => { settings.set('speak', speak.checked); onSpeakChange(speak.checked); };
  dialog.querySelector('#forget-all').onclick = () => { settings.set('memory', []); memory(); };
  dialog.querySelector('#clear-chats').onclick = (e) => {
    const b = e.currentTarget;
    if (b.dataset.sure) { onClearChats(); dialog.close(); delete b.dataset.sure; b.textContent = 'Delete all chats'; }
    else { b.dataset.sure = '1'; b.textContent = 'Press again to delete all'; }
  };
  const brain = { openai: 'OpenAI', anthropic: 'Claude', 'claude-code': 'Claude Code' }[status?.brain];
  dialog.querySelector('.about').textContent = !status ? 'The server is not answering.'
    : !status.brain ? 'No model is connected. Add a key to the server and restart it.'
      : `Thinking with ${status.model || brain}. ${status.browser ? 'Live browser ready.' : 'Live browser unavailable.'} ${status.images ? 'Pictures ready.' : 'Pictures are drawn by hand.'}`;
  dialog.showModal();
}
