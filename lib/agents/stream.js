// Splits the lead's token stream into visible text, the plan block and the trailing metadata line.
const MARKERS = ['@@PLAN', '@@META'];

function heldSuffix(text) {
  for (let n = Math.min(text.length, 5); n > 0; n--) {
    const tail = text.slice(-n);
    if (MARKERS.some((m) => m.startsWith(tail))) return n;
  }
  return 0;
}

function createGate(onText, onPlanComplete) {
  let mode = 'text';
  let pending = '';
  let plan = '';
  let meta = '';
  let visible = '';
  let planDone = false;

  const out = (text) => {
    if (!text) return;
    if (!visible) text = text.replace(/^\s+/, '');
    if (!text) return;
    visible += text;
    onText(text);
  };

  function planText(chunk) {
    plan += chunk;
    if (!planDone && plan.includes('@@END')) {
      planDone = true;
      plan = plan.slice(0, plan.indexOf('@@END'));
      onPlanComplete?.();
    }
  }

  function push(delta) {
    if (mode === 'plan') return planText(delta);
    if (mode === 'meta') { meta += delta; return; }
    pending += delta;
    const found = MARKERS.map((m) => [m, pending.indexOf(m)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])[0];
    if (found) {
      const [marker, at] = found;
      out(pending.slice(0, at).replace(/[\s`]+$/, ''));
      const rest = pending.slice(at + marker.length);
      pending = '';
      if (marker === '@@PLAN') { mode = 'plan'; planText(rest); } else { mode = 'meta'; meta = rest; }
      return;
    }
    // A code fence before the plan block must not reach the screen.
    const fenced = !visible && /^\s*`{1,3}\w*\s*(\S*)$/.exec(pending);
    if (fenced && '@@PLAN'.startsWith(fenced[1])) return;
    let cut = pending.length - heldSuffix(pending);
    while (cut > 0 && /\s/.test(pending[cut - 1])) cut--;
    out(pending.slice(0, cut));
    pending = pending.slice(cut);
  }

  function end() {
    if (mode === 'text') out(pending.trimEnd());
    pending = '';
    return { text: visible, plan: mode === 'plan' ? parseJson(plan) : null, planned: mode === 'plan', meta: parseJson(meta) };
  }

  return { push, end };
}

/** Finds the first JSON value in model output (tolerates fences and chatter). */
function parseJson(raw) {
  if (!raw) return null;
  const start = raw.search(/[[{]/);
  if (start < 0) return null;
  for (let end = raw.length; end > start; end--) {
    const c = raw[end - 1];
    if (c !== '}' && c !== ']') continue;
    try { return JSON.parse(raw.slice(start, end)); } catch { /* try a shorter slice */ }
  }
  return null;
}

module.exports = { createGate, parseJson };
