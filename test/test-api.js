// test-api.js: HTTP routes, manual archive playback & Range seeking, rate limits, security
//   node test/test-api.js
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PORT = 8191;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dlxr-api-test-'));
process.env.DJ_KEY = process.env.DJ_KEY || 'test-dj-key';

// Seed a manual archive show file BEFORE starting server so fun-server loads it
const funDir = path.join(process.env.DATA_DIR, 'fun');
const archDir = path.join(funDir, 'archive');
fs.mkdirSync(archDir, { recursive: true });
fs.writeFileSync(path.join(archDir, 'a_demo1.mp3'), Buffer.from('ID3FAKEAUDIOBYTES0123456789'));
fs.writeFileSync(path.join(funDir, 'archive.json'), JSON.stringify([
  { id: 'a_demo1', kind: 'file', name: 'Katie Radio Show', date: '2026-12-08', length: 1800, file: 'a_demo1.mp3' }
]));

require('../server.js');

const BASE = 'http://localhost:8191';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

(async () => {
  await wait(700);

  console.log('\nHEALTH & STATIC ROUTES');
  const health = await fetch(BASE + '/health');
  check('GET /health returns 200', health.status === 200);
  const hJson = await health.json();
  check('GET /health status is ok', hJson.status === 'ok');

  const home = await fetch(BASE + '/');
  check('GET / returns HTML', home.status === 200 && /text\/html/.test(home.headers.get('content-type') || ''));
  check('GET / sets no-store cache header', /no-store/.test(home.headers.get('cache-control') || ''));

  const missing = await fetch(BASE + '/nonexistent-route');
  check('unknown page is an HTML 404', missing.status === 404 && /text\/html/.test(missing.headers.get('content-type') || ''));

  console.log('\nSECURITY & PATH TRAVERSAL');
  const travArt = await fetch(BASE + '/api/station/iadt_radio/art/..%2F..%2Fetc%2Fpasswd');
  check('art proxy blocks path traversal', travArt.status === 404);
  const badStation = await fetch(BASE + '/api/station/bad$station/art/cover.jpg');
  check('art proxy blocks invalid station id', badStation.status === 404);
  const travArch = await fetch(BASE + '/api/fun/play/file/..%2F..%2Fpackage.json');
  check('archive file play blocks path traversal', travArch.status === 404);
  const missingArch = await fetch(BASE + '/api/fun/play/file/a_doesnotexist');
  check('archive file play rejects unknown id', missingArch.status === 404);
  const unpubAz = await fetch(BASE + '/api/fun/play/999999');
  check('archive azuracast play rejects unpublished id', unpubAz.status === 404);

  console.log('\nMANUAL ARCHIVE & RANGE SEEKING');
  const archRes = await fetch(BASE + '/api/fun/archive');
  const archList = await archRes.json();
  check('GET /api/fun/archive returns seeded show', Array.isArray(archList) && archList.length === 1 && archList[0].name === 'Katie Radio Show');
  check('archive track points to /api/fun/play/file/a_demo1', archList[0]?.tracks?.[0]?.src === '/api/fun/play/file/a_demo1');

  const fullFile = await fetch(BASE + '/api/fun/play/file/a_demo1');
  check('GET /api/fun/play/file/a_demo1 returns 200', fullFile.status === 200);
  check('file body matches uploaded bytes', (await fullFile.text()) === 'ID3FAKEAUDIOBYTES0123456789');

  const rangeFile = await fetch(BASE + '/api/fun/play/file/a_demo1', { headers: { Range: 'bytes=0-2' } });
  check('archive file supports Range seeking (206)', rangeFile.status === 206 && (await rangeFile.text()) === 'ID3');

  console.log('\nRATE LIMITS: /api/report (5/hr) & /api/fun/suggest (10/hr)');
  const postJson = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  let reportOk = 0;
  for (let i = 0; i < 5; i++) if ((await postJson('/api/report', { category: 'Other', description: `bug ${i}` })).status === 200) reportOk++;
  const report6 = await postJson('/api/report', { category: 'Other', description: 'bug 6' });
  check('first 5 bug reports succeed', reportOk === 5);
  check('6th bug report is rate limited (429)', report6.status === 429);

  let suggestOk = 0;
  for (let i = 0; i < 10; i++) if ((await postJson('/api/fun/suggest', { artist: 'Artist', title: `Song ${i}` })).status === 200) suggestOk++;
  const suggest11 = await postJson('/api/fun/suggest', { artist: 'Artist', title: 'Song 11' });
  check('first 10 song suggestions succeed', suggestOk === 10);
  check('11th song suggestion is rate limited (429)', suggest11.status === 429);

  console.log('\nFUN READ ENDPOINTS');
  for (const ep of ['/api/fun/notes', '/api/fun/doodle', '/api/fun/loved', '/api/fun/films']) {
    const r = await fetch(BASE + ep);
    const j = await r.json();
    check(`GET ${ep} returns 200 array`, r.status === 200 && Array.isArray(j));
  }

  console.log('\nADMIN LOGIN (remembered device)');
  const st = (p, h = {}) => fetch(BASE + p, { headers: h }).then(r => r.status);
  check('not logged in: /api/admin/me says no', (await st('/api/admin/me')) === 401);
  check('skip song needs a login', (await fetch(BASE + '/api/admin/skip', { method: 'POST' })).status === 401);
  check('a made-up login cookie is refused', (await st('/api/admin/me', { cookie: `dlxr_admin_s=${Date.now() + 1e9}.forged` })) === 401);

  console.log(`\n${failed ? `${failed} FAILED` : 'all passed'}`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
