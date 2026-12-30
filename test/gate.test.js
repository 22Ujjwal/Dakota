const { test } = require('node:test');
const assert = require('node:assert/strict');

test('nothing opens without the password', async (t) => {
  process.env.DAKOTA_PASSCODE = 'test-only-passcode';
  const { createServer } = require('../server');
  const { server, close } = createServer({ llm: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(close);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, headers = {}, extra = {}) => fetch(base + path, { redirect: 'manual', headers, ...extra });

  for (const path of ['/', '/index.html', '/js/app.js', '/styles.css', '/models/dakota.bin', '/vendor/three/three.module.js', '/%69ndex.html', '//index.html', '/login/../index.html', '/LOGIN/x']) {
    const res = await get(path);
    assert.equal(res.status, 303, path);
    assert.equal(res.headers.get('location'), '/login', path);
  }
  assert.equal((await get('/api/status')).status, 401);
  assert.equal((await get('/socket.io/?EIO=4&transport=polling')).status, 403);
  assert.equal((await get('/', { cookie: 'dakota=guess' })).status, 303);

  const login = (passcode) => get('/login', { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, { method: 'POST', body: new URLSearchParams({ passcode }) });
  const wrong = await login('nope');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const right = await login('test-only-passcode');
  assert.equal(right.status, 204);
  assert.match(right.headers.get('set-cookie'), /HttpOnly/);
  const cookie = right.headers.get('set-cookie').split(';')[0];
  assert.equal((await get('/', { cookie })).status, 200);
  assert.equal((await get('/socket.io/?EIO=4&transport=polling', { cookie })).status, 200);
  let last; for (let i = 0; i < 10; i++) last = await login('nope');
  assert.equal(last.status, 429);
});
