/* Right-hand region: artifacts (preview / code / versions). The live browser shares it (pilot.js). */
import { $, el, icon, iconButton, copyText, download, toast } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { chartNode } from './chart.js';

const panel = () => $('#panel');
let current = null; // {artifacts, id, version, tab}
let onChange = () => {};

export function initPanel(changed) {
  onChange = changed;
  $('#artifact-close').addEventListener('click', closeArtifact);
  $('#artifact-full').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('#artifact-body').requestFullscreen?.();
  });
  $('#artifact-copy').addEventListener('click', async () => {
    const v = version();
    if (v && await copyText(v.content)) toast('Copied');
  });
  $('#artifact-download').addEventListener('click', () => {
    const a = current && current.artifacts[current.id];
    const v = version();
    if (!a || !v) return;
    const name = (a.title || 'dakota').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'dakota';
    const ext = { html: 'html', svg: 'svg', chart: 'json', document: 'md', image: /data:image\/(\w+)/.exec(v.content)?.[1] || 'png', code: v.language || 'txt' }[a.kind] || 'txt';
    download(`${name}.${ext.replace('+xml', '')}`, v.content);
  });
  $('#artifact-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('button')?.dataset.tab;
    if (tab && current) { current.tab = tab; draw(); }
  });
  $('#artifact-prev').addEventListener('click', () => step(-1));
  $('#artifact-next').addEventListener('click', () => step(1));
}

const version = () => {
  const a = current && current.artifacts[current.id];
  return a?.versions.find((v) => v.version === current.version) || a?.versions.at(-1);
};

function step(by) {
  const list = current.artifacts[current.id].versions;
  const i = list.findIndex((v) => v.version === current.version);
  current.version = list[Math.min(list.length - 1, Math.max(0, i + by))].version;
  draw();
}

export function openArtifact(artifacts, id, versionNo) {
  const a = artifacts[id];
  if (!a) return;
  current = { artifacts, id, version: versionNo ?? a.versions.at(-1).version, tab: 'preview' };
  document.body.dataset.artifact = 'open';
  draw();
  onChange();
}

export function closeArtifact() {
  if (!current) return;
  current = null;
  delete document.body.dataset.artifact;
  $('#artifact-body').replaceChildren();
  onChange();
}
export const artifactOpen = () => !!current;

function codeView(content, language) {
  const box = el('div', { class: 'md art-code' });
  const fence = '`'.repeat(Math.max(3, ...[...content.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  renderMarkdown(box, `${fence}${language || ''}\n${content}\n${fence}`);
  return box;
}

export function artifactNode(kind, content, language, title) {
  if (kind === 'html') return el('iframe', { sandbox: 'allow-scripts', title: title || 'Preview', srcdoc: content });
  if (kind === 'svg') {
    const src = content.startsWith('data:') ? content : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
    return el('div', { class: 'art-image' }, el('img', { src, alt: title || 'Drawing' }));
  }
  if (kind === 'image') {
    return el('div', { class: 'art-image' }, el('img', { src: /^(data:image\/|https?:)/.test(content) ? content : '', alt: title || 'Picture' }));
  }
  if (kind === 'chart') {
    try { return el('div', { class: 'art-chart' }, chartNode(content)); } catch { return codeView(content, 'json'); }
  }
  if (kind === 'document') {
    const doc = el('article', { class: 'md art-doc' });
    renderMarkdown(doc, content);
    return doc;
  }
  return codeView(content, language);
}

function draw() {
  const a = current.artifacts[current.id];
  const v = version();
  const many = a.versions.length > 1;
  const hasPreview = a.kind !== 'code';
  const tab = hasPreview ? current.tab : 'code';
  $('#artifact-title').textContent = a.title || 'Untitled';
  $('#artifact-tabs').hidden = !hasPreview || a.kind === 'image';
  for (const b of $('#artifact-tabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  const i = a.versions.indexOf(v);
  $('#artifact-versions').hidden = !many;
  $('#artifact-version').textContent = `${i + 1} of ${a.versions.length}`;
  $('#artifact-prev').disabled = i <= 0;
  $('#artifact-next').disabled = i >= a.versions.length - 1;
  $('#artifact-copy').hidden = a.kind === 'image';
  $('#artifact-body').replaceChildren(tab === 'code' ? codeView(v.content, a.kind === 'code' ? v.language : { html: 'html', svg: 'xml', chart: 'json', document: 'markdown' }[a.kind]) : artifactNode(a.kind, v.content, v.language, a.title));
}

export function refreshArtifact(artifacts, id, versionNo) {
  if (current && current.artifacts === artifacts && current.id === id) { current.version = versionNo; draw(); }
}
