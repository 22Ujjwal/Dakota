/* Crisp SVG charts from the JSON spec: thin marks, direct labels, hover values, entrance motion. */
const NS = 'http://www.w3.org/2000/svg';
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

const s = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  parent?.append(n);
  return n;
};
const div = (cls, parent, text) => {
  const n = document.createElement('div');
  n.className = cls;
  if (text != null) n.textContent = text;
  parent?.append(n);
  return n;
};
const num = (v) => (Math.abs(v) >= 1e4
  ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v)
  : new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(v));

function ticks(min, max, n = 5) {
  if (min === max) max = min + 1;
  const raw = (max - min) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= raw);
  const out = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) out.push(+v.toFixed(10));
  return out;
}

export function parseChart(content) {
  const spec = typeof content === 'string' ? JSON.parse(content) : content;
  if (!Array.isArray(spec?.x) || !Array.isArray(spec?.series) || !spec.series.length) throw new Error('bad chart');
  return spec;
}

export function chartNode(content) {
  const spec = parseChart(content);
  const root = div('chart');
  const head = div('chart-head', root);
  if (spec.title) div('chart-title', head, spec.title);
  if (spec.unit) div('chart-unit', head, spec.unit);
  const series = spec.series.slice(0, 8);
  if (series.length > 1 && spec.type !== 'donut') {
    const legend = div('chart-legend', root);
    series.forEach((se, i) => {
      const item = div('', legend);
      const sw = document.createElement('i');
      sw.style.background = SERIES[i];
      item.append(sw, se.name ?? `Series ${i + 1}`);
    });
  }
  const plot = div('chart-plot', root);
  const tip = div('chart-tip', root);
  tip.hidden = true;
  if (spec.note) div('chart-note', root, spec.note);

  let first = true;
  const draw = () => {
    const W = Math.max(280, plot.clientWidth);
    const H = Math.round(Math.min(440, Math.max(260, W * 0.56)));
    plot.replaceChildren();
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': spec.title || 'Chart' }, plot);
    if (first) svg.classList.add('enter');
    first = false;
    (spec.type === 'donut' ? donut : cartesian)(svg, W, H);
  };

  const show = (evt, title, rows) => {
    tip.replaceChildren();
    div('tip-x', tip, title);
    for (const [name, value, color] of rows) {
      const row = div('tip-row', tip);
      const sw = document.createElement('i');
      sw.style.background = color;
      row.append(sw, `${name} `);
      const b = document.createElement('b');
      b.textContent = value;
      row.append(b);
    }
    tip.hidden = false;
    const r = root.getBoundingClientRect();
    const x = evt.clientX - r.left;
    tip.style.left = `${Math.min(x + 14, r.width - tip.offsetWidth - 4)}px`;
    tip.style.top = `${evt.clientY - r.top + 14}px`;
  };

  function donut(svg, W, H) {
    const data = series[0].data.map((v) => Math.max(0, +v || 0));
    const total = data.reduce((a, b) => a + b, 0) || 1;
    const narrow = W < 520;
    const cx = narrow ? W / 2 : W * 0.32;
    const cy = H / 2;
    const R = Math.min(H / 2 - 8, narrow ? W / 2 - 8 : W * 0.3);
    const r = R - 26;
    let a = -Math.PI / 2;
    const center = s('text', { x: cx, y: cy + 4, class: 'donut-total', 'text-anchor': 'middle' });
    center.textContent = num(total);
    data.forEach((v, i) => {
      const span = (v / total) * Math.PI * 2;
      const b = a + Math.max(span - 0.012, 0.001);
      const p = (rad, ang) => `${cx + rad * Math.cos(ang)} ${cy + rad * Math.sin(ang)}`;
      const big = b - a > Math.PI ? 1 : 0;
      const path = s('path', { d: `M${p(R, a)}A${R} ${R} 0 ${big} 1 ${p(R, b)}L${p(r, b)}A${r} ${r} 0 ${big} 0 ${p(r, a)}Z`, fill: SERIES[i % 8], class: 'mark fade' }, svg);
      path.style.animationDelay = `${i * 70}ms`;
      path.addEventListener('pointermove', (e) => show(e, String(spec.x[i]), [[`${Math.round((v / total) * 100)}%`, num(v), SERIES[i % 8]]]));
      path.addEventListener('pointerleave', () => { tip.hidden = true; });
      a += span;
    });
    svg.append(center);
    if (!narrow) {
      const top = cy - (data.length * 28) / 2 + 18;
      data.forEach((v, i) => {
        s('rect', { x: W * 0.64, y: top + i * 28 - 10, width: 10, height: 10, rx: 3, fill: SERIES[i % 8] }, svg);
        const t = s('text', { x: W * 0.64 + 18, y: top + i * 28, class: 'lbl' }, svg);
        t.textContent = `${spec.x[i]}  ${Math.round((v / total) * 100)}%`;
      });
    }
  }

  function cartesian(svg, W, H) {
    const all = series.flatMap((se) => se.data).map(Number).filter(Number.isFinite);
    const zero = spec.type === 'bar' || spec.type === 'area';
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (zero || lo > 0 && lo < hi * 0.5) lo = Math.min(0, lo);
    if (zero) hi = Math.max(0, hi);
    const t = ticks(lo, hi);
    lo = t[0]; hi = t[t.length - 1];
    const left = Math.max(...t.map((v) => num(v).length)) * 7.5 + 14;
    const direct = series.length === 1 && spec.x.length <= 12 && W / spec.x.length > 44;
    const right = 14;
    const top = 22;
    const bottom = 30;
    const iw = W - left - right;
    const ih = H - top - bottom;
    const y = (v) => top + ih - ((v - lo) / (hi - lo || 1)) * ih;
    const n = spec.x.length;
    const numericX = spec.type === 'scatter' && spec.x.every((v) => Number.isFinite(+v));
    const xmin = numericX ? Math.min(...spec.x.map(Number)) : 0;
    const xmax = numericX ? Math.max(...spec.x.map(Number)) : 1;
    const band = iw / Math.max(n, 1);
    const x = (i) => {
      if (spec.type === 'bar') return left + band * i + band / 2;
      if (numericX) return left + 8 + ((+spec.x[i] - xmin) / (xmax - xmin || 1)) * (iw - 16);
      return left + 8 + (n < 2 ? (iw - 16) / 2 : ((iw - 16) * i) / (n - 1));
    };
    for (const v of t) {
      s('line', { x1: left, x2: W - right, y1: y(v), y2: y(v), class: v === 0 ? 'axis' : 'grid' }, svg);
      const label = s('text', { x: left - 10, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, svg);
      label.textContent = num(v);
    }
    const longest = Math.max(...spec.x.map((v) => String(v).length), 1);
    const every = Math.max(1, Math.ceil((longest * 7.2 + 12) / band));
    spec.x.forEach((v, i) => {
      if (i % every) return;
      const label = s('text', { x: x(i), y: H - 8, class: 'tick', 'text-anchor': spec.type !== 'bar' && i === 0 ? 'start' : spec.type !== 'bar' && i === n - 1 ? 'end' : 'middle' }, svg);
      label.textContent = v;
    });
    const base = y(Math.max(lo, 0));
    const valueLabel = (i, v, yy, delay) => {
      const l = s('text', { x: x(i), y: yy, class: 'lbl fade', 'text-anchor': 'middle' }, svg);
      l.textContent = num(v);
      l.style.animationDelay = `${delay}ms`;
    };
    if (spec.type === 'bar') {
      const bw = Math.min(56, (band * 0.72 - (series.length - 1) * 2) / series.length);
      const group = series.length * bw + (series.length - 1) * 2;
      series.forEach((se, k) => se.data.forEach((raw, i) => {
        const v = +raw;
        if (!Number.isFinite(v)) return;
        const xx = x(i) - group / 2 + k * (bw + 2);
        const h = Math.abs(y(v) - base);
        const r = Math.min(4, h, bw / 2);
        const up = v >= 0;
        const end = up ? base - h : base + h;
        const d = up
          ? `M${xx} ${base}V${end + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${base}Z`
          : `M${xx} ${base}V${end - r}q0 ${r} ${r} ${r}h${bw - 2 * r}q${r} 0 ${r} ${-r}V${base}Z`;
        const mark = s('path', { d, fill: SERIES[k], class: 'mark grow' }, svg);
        mark.style.transformOrigin = `0 ${base}px`;
        mark.style.animationDelay = `${i * 40}ms`;
        if (direct) valueLabel(i, v, up ? end - 7 : end + 16, 300 + i * 40);
      }));
    } else {
      series.forEach((se, k) => {
        const pts = se.data.map((v, i) => (Number.isFinite(+v) && v !== null ? [x(i), y(+v), i, +v] : null)).filter(Boolean);
        if (!pts.length) return;
        const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
        if (spec.type === 'area') s('path', { d: `${d}L${pts.at(-1)[0]} ${base}L${pts[0][0]} ${base}Z`, fill: SERIES[k], opacity: 0.14, class: 'fade' }, svg);
        if (spec.type !== 'scatter') s('path', { d, stroke: SERIES[k], class: 'line draw', pathLength: 1 }, svg);
        if (spec.type === 'scatter' || pts.length <= 24) {
          pts.forEach((p) => s('circle', { cx: p[0], cy: p[1], r: spec.type === 'scatter' ? 5 : 4, fill: SERIES[k], class: 'dot fade' }, svg));
        }
        if (direct && spec.type !== 'scatter') pts.forEach((p) => valueLabel(p[2], p[3], p[1] - 10, 500));
      });
    }
    const cross = s('line', { y1: top, y2: top + ih, class: 'cross', visibility: 'hidden' }, svg);
    const hit = s('rect', { x: left, y: top, width: iw, height: ih, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', (e) => {
      const px = ((e.clientX - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width) * W;
      let best = 0;
      for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
      cross.setAttribute('x1', x(best)); cross.setAttribute('x2', x(best)); cross.setAttribute('visibility', 'visible');
      show(e, String(spec.x[best]), series.map((se, k) => [se.name ?? '', se.data[best] == null ? '-' : num(+se.data[best]), SERIES[k]]));
    });
    hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  }

  let width = 0;
  new ResizeObserver(() => {
    if (Math.abs(plot.clientWidth - width) > 4) { width = plot.clientWidth; draw(); }
  }).observe(plot);
  return root;
}
