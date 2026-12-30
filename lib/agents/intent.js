// "Open Wikipedia", "go to Hacker News": browser requests that need no model at all.
const { parseCommand, heard } = require('../pilot/commands');

const title = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** -> {command, line} when the whole message is "open this site", else null. */
function siteIntent(text) {
  if (typeof text !== 'string' || text.length > 90 || /\n/.test(text)) return null;
  const command = text.trim()
    .replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey |ok |okay )?dakota[, ]+)?/i, '')
    .replace(/^(?:(?:can|could|would) you |please )+/i, '')
    .replace(/(?:,? please| for me| now)$/i, '')
    .replace(/^(?:show me|show|bring up) /i, 'open ');
  // The address as it will really be opened, not as it was heard.
  const spoken = heard(command);
  let actions;
  try { actions = parseCommand(spoken); } catch { return null; }
  if (actions?.length !== 1 || actions[0].type !== 'goto') return null;
  if (actions[0].label) return { command: spoken, line: actions[0].label };
  const name = spoken.replace(/^(?:go to|open(?: up)?|visit|navigate to|take me to|head to|load|pull up) (?:the )?/i, '');
  return { command: spoken, line: `Opening ${/[./]/.test(name) ? name : title(name)}` };
}

module.exports = { siteIntent };
