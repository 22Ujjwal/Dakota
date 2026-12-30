// Headers, rate limiting and the optional passcode gate. Written by hand to keep dependencies small.
const crypto = require('node:crypto');

const CSP = [
  "default-src 'self'",
  // Inline script is required: generated apps run in sandboxed srcdoc iframes, which inherit this policy.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

/** Fixed window per key. */
function limiter(max, windowMs = 60_000) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (key) => {
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
}

const LOGIN_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dakota</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#212121;color:#ececec;font:16px ui-sans-serif,-apple-system,"Segoe UI",sans-serif}form{width:min(320px,86vw)}h1{font-weight:500;text-align:center}input{box-sizing:border-box;width:100%;padding:14px 20px;border-radius:28px;border:0;background:#303030;color:inherit;font:inherit}</style>
<form method="post" action="/login"><h1>Dakota</h1><input type="password" name="passcode" placeholder="Passcode" aria-label="Passcode" autofocus required></form>`;

/** With DAKOTA_PASSCODE set, everything except /healthz and /login needs the cookie. */
function passcodeGate(passcode) {
  const token = passcode && crypto.createHmac('sha256', passcode).update('dakota-session').digest('hex');
  const same = (a, b) => {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const allowed = (cookieHeader) => !passcode
    || (cookieHeader || '').split(';').some((c) => same(c.trim(), `dakota=${token}`));
  return {
    allowed,
    install(app, express) {
      if (!passcode) return;
      const tries = limiter(10);
      app.get('/login', (req, res) => res.type('html').send(LOGIN_PAGE));
      app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
        if (!tries(req.ip)) return res.status(429).send('Too many attempts. Wait a minute.');
        if (!same(req.body?.passcode || '', passcode)) return res.redirect(303, '/login');
        res.cookie('dakota', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 7 * 864e5 });
        return res.redirect(303, '/');
      });
      app.use((req, res, next) => {
        if (allowed(req.headers.cookie)) return next();
        return req.path.startsWith('/api/') ? res.status(401).json({ error: 'Passcode required' }) : res.redirect(303, '/login');
      });
    },
  };
}

module.exports = { securityHeaders, limiter, passcodeGate, CSP };
