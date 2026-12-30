// Speech models invent these on silence or noise.
const PHANTOMS = new Set([
  'thank you', 'thank you very much', 'thanks for watching', 'thank you for watching', 'thanks',
  'you', 'bye', 'bye bye', 'the', 'uh', 'um', 'hmm', 'mm', 'mhm', 'oh', 'ah', 'so', 'i', 'a',
  'please subscribe', 'subscribe', 'music', 'applause', 'silence', 'blank audio', 'laughter',
]);

const words = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);

/** Returns the usable text, or '' when the transcript is noise. */
export function cleanTranscript(text) {
  const t = String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*(music|applause|laugh|noise|silence|inaudible|sound)[^)]*\)|\*[^*]*\*|<\|[^|]*\|>|[♪♫]/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const w = words(t);
  if (!w.length) return '';
  if (PHANTOMS.has(w.join(' '))) return '';
  if (w.length >= 5 && new Set(w).size <= Math.ceil(w.length / 5)) return ''; // stuck loop
  return t;
}

/** True when the microphone only picked up what Dakota himself was saying. */
export function isEcho(heard, spoken) {
  const h = words(heard), s = words(spoken);
  if (h.length < 2 || !s.length) return false;
  const said = new Set(s);
  return h.filter((w) => said.has(w)).length / h.length >= 0.8;
}
