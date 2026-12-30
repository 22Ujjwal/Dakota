// Turns expert output into artifacts, applies edit blocks and runs the mechanical checks.
const vm = require('node:vm');
const { parseJson } = require('./stream');

const FENCE = /```([\w+-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;

function fences(text) {
  return [...text.matchAll(FENCE)].map((m) => ({ lang: m[1].toLowerCase(), body: m[2].replace(/\n$/, '') }));
}

const titleOf = (text, fallback) => (/^\s*TITLE:\s*(.+)$/m.exec(text)?.[1] || fallback).replace(/[*_`"]/g, '').trim().slice(0, 80);

/** The sentence the maker wrote outside its blocks. */
const noteOf = (text) => text.replace(FENCE, '').replace(/^\s*TITLE:.*$/m, '').replace(/<<<<<<< SEARCH[\s\S]*?>>>>>>> REPLACE/g, '').trim().slice(0, 600);

function htmlArtifact(text) {
  const doc = /<!doctype html[\s\S]*<\/html>/i.exec(text) || /<html[\s\S]*<\/html>/i.exec(text);
  if (doc) return { kind: 'html', title: titleOf(text, /<title>([^<]+)/i.exec(doc[0])?.[1] || 'App'), content: doc[0] };
  const block = fences(text).sort((a, b) => b.body.length - a.body.length)[0];
  if (!block) return null;
  if (block.lang === 'html') return null; // an unfinished page is not an app
  return { kind: 'code', title: titleOf(text, 'Code'), content: block.body, language: block.lang || 'text' };
}

function sanitizeSvg(svg) {
  return svg
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href\s*=\s*["'])(?!#|data:image\/)[^"']*(["'])/gi, '$1#$2');
}

function svgArtifact(text) {
  const svg = /<svg[\s\S]*<\/svg>/i.exec(text);
  return svg ? { kind: 'svg', title: titleOf(text, 'Illustration'), content: sanitizeSvg(svg[0]) } : null;
}

function validChart(spec) {
  return spec && ['bar', 'line', 'area', 'scatter', 'donut'].includes(spec.type)
    && Array.isArray(spec.x) && spec.x.length > 0
    && Array.isArray(spec.series) && spec.series.length > 0
    && spec.series.every((s) => Array.isArray(s.data) && s.data.length === spec.x.length && s.data.every((n) => Number.isFinite(n)));
}

/** -> {artifact|null, prose} */
function chartArtifact(text) {
  const block = fences(text).find((f) => f.lang === 'chart' || (f.lang === 'json' && /"series"/.test(f.body)));
  const spec = block && parseJson(block.body);
  const prose = text.replace(FENCE, (all, lang) => (/^(chart|json)$/i.test(lang) ? '' : all)).trim();
  if (!validChart(spec)) return { artifact: null, prose };
  const title = String(spec.title || 'Comparison').slice(0, 80);
  return { artifact: { kind: 'chart', title, content: JSON.stringify(spec) }, prose };
}

/** Applies SEARCH/REPLACE blocks; returns null unless every block applies. */
function applyEdits(source, reply) {
  const blocks = [...reply.matchAll(/<<<<<<< SEARCH\n([\s\S]*?)\n?=======\n([\s\S]*?)\n?>>>>>>> REPLACE/g)];
  if (!blocks.length) return null;
  let out = source;
  for (const [, search, replace] of blocks) {
    const at = out.indexOf(search);
    if (!search || at < 0) return null;
    out = out.slice(0, at) + replace + out.slice(at + search.length);
  }
  return out;
}

/** Real, checkable defects in a generated page. */
function checkHtml(html) {
  const defects = [];
  for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs) || /type\s*=\s*["'](?!text\/javascript|application\/javascript)/i.test(attrs)) continue;
    try {
      new vm.Script(code);
    } catch (e) {
      defects.push(`JavaScript syntax error: ${e.message}. Fix it; nothing runs until you do.`);
    }
  }
  if (/\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/.test(html)) defects.push('Storage and cookies throw inside the sandbox. Keep state in memory.');
  if (/<(script|img|audio|video|source)\b[^>]*\ssrc\s*=\s*["']https?:/i.test(html) || /<link\b[^>]*href\s*=\s*["']https?:/i.test(html) || /@import\s+url\(\s*["']?https?:/i.test(html)) {
    defects.push('It loads something from the network, which is unavailable. Inline or draw it.');
  }
  return defects;
}

module.exports = { htmlArtifact, svgArtifact, chartArtifact, applyEdits, checkHtml, noteOf, titleOf, sanitizeSvg };
