// test-fun.js: the FUN window end to end (hearts, notes, doodle wall, suggestions, chat bot,
// slur filter) plus what happens when someone spams each one. Runs its own server on a
// throwaway data folder, so the real wall and notes are never touched.
//   node test/test-fun.js
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PORT = 8190;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dlxr-fun-test-'));
process.env.DJ_KEY = process.env.DJ_KEY || 'test-dj-key';
require('../server.js');
const { WebSocket } = require('ws');
const { hasSlur } = require('../src/moderation');

const BASE = 'http://localhost:8190';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
}
const section = t => console.log(`\n${t}`);

let n = 0;
async function client(handle) {
  const ws = new WebSocket(`ws://localhost:8190/ws/chat`);
  ws.msgs = [];
  ws.on('message', m => ws.msgs.push(JSON.parse(m)));
  await new Promise(r => ws.on('open', r));
  ws.sid = `test_sid_${++n}`;
  ws.say = obj => ws.send(JSON.stringify({ sessionId: ws.sid, ...obj }));
  ws.got = (type, fn = () => true) => ws.msgs.filter(m => m.type === type && fn(m));
  ws.clear = () => { ws.msgs.length = 0; };
  if (handle) { ws.say({ type: 'set_handle', handle }); await wait(150); }
  return ws;
}
const getJson = p => fetch(BASE + p).then(r => r.json());

(async () => {
  await wait(800);
  global.latestNowPlaying = { id: 'test-song', artist: 'Test Artist', title: 'Test Song' };

  const a = await client('alice');
  const b = await client('bob');
  const admin = await client('admin_dj');
  admin.say({ type: 'message', text: `/auth ${process.env.DJ_KEY}` });
  await wait(300);
  check('admin can log in', admin.got('auth_success').length > 0);

  section('404');
  for (const [p, want] of [['/', 200], ['/nope', 404], ['/.env', 404], ['/api/nope', 404]]) {
    const r = await fetch(BASE + p);
    check(`${p} is ${want}`, r.status === want, `got ${r.status}`);
  }

  section('SLUR FILTER');
  for (const w of ['n1gg@', 'f a g g o t', 'r3tard', 'n.i.g.g.e.r', 'yo heil hitler bro']) check(`blocks "${w}"`, hasSlur(w));
  for (const w of ['this song is fucking great', 'shit tune', 'snigger', 'Niger', 'knackered', 'hit 900k plays', 'ham sambo']) check(`allows "${w}"`, !hasSlur(w));
  a.clear();
  a.say({ type: 'message', text: 'n1gg@' });
  await wait(200);
  check('chat refuses a slur and tells the sender', a.got('error', m => /hate speech/.test(m.message)).length === 1);

  section('HEARTS');
  global.latestNowPlaying = { id: 'test-song', artist: 'Test Artist', title: 'Test Song' };
  a.clear(); b.clear(); admin.clear();
  a.say({ type: 'heart' });
  await wait(200);
  check('a heart floats up on everyone else\'s screen', b.got('heart').length === 1);
  check('...but not twice on the sender\'s (they already drew it)', a.got('heart').length === 0);
  check('only admins see the count', admin.got('heart_count').length === 1 && b.got('heart_count').length === 0);
  a.say({ type: 'heart' });
  await wait(200);
  check('hearting the same song again still counts once', admin.got('heart_count').pop()?.count === 1);

  section('SPAM: 300 hearts from one person in one go (no limit, on purpose)');
  b.clear(); admin.clear();
  let t0 = Date.now();
  for (let i = 0; i < 300; i++) a.say({ type: 'heart' });
  await wait(600);
  check('everyone else gets all 300 floating hearts', b.got('heart').length === 300, `${Date.now() - t0}ms`);
  console.log('  info on screen, each browser draws at most 80 hearts at a time and skips the rest');
  check('the song still has 1 heart from that person', !admin.got('heart_count').length || admin.got('heart_count').pop().count === 1);
  check('the site is still up', (await getJson('/health')).status === 'ok');
  a.clear(); admin.clear();
  for (let i = 0; i < 20; i++) a.send(JSON.stringify({ type: 'heart', sessionId: `fake_${i}` }));
  await wait(300);
  check('faking a new id per heart doesn\'t add hearts', !admin.got('heart_count').length, 'one id per connection');

  section('NOTES');
  global.latestNowPlaying = { id: 'test-song', artist: 'Test Artist', title: 'Test Song' };
  const anon = await client(null);
  anon.say({ type: 'note_post', text: 'hi' });
  await wait(150);
  check('no name, no note', anon.got('error', m => m.code === 'handle_required').length === 1);
  a.clear(); b.clear();
  a.say({ type: 'note_post', text: 'listening from the library', withSong: true });
  await wait(200);
  const note = b.got('note')[0]?.note;
  check('a note appears for everyone', !!note);
  check('it carries the song that was on', note?.song?.title === 'Test Song');
  check('nobody can see who posted it behind the name (no session id sent)', note && !('sid' in note));
  a.say({ type: 'note_post', text: 'x'.repeat(900) });
  await wait(200);
  check('long notes are cut to 280 characters', b.got('note').pop()?.note.text.length === 280);
  a.say({ type: 'note_post', text: 'you r3tard' });
  await wait(200);
  check('a slur in a note is refused', a.got('fun_refused').length === 1);
  b.say({ type: 'note_delete', id: note.id });
  await wait(200);
  check('someone else can\'t delete your note', b.got('fun_refused', m => /only the person/.test(m.message)).length === 1);
  a.say({ type: 'note_delete', id: note.id });
  await wait(200);
  check('you can delete your own', b.got('note_deleted', m => m.id === note.id).length === 1);
  b.say({ type: 'note_post', text: 'bob was here' });
  await wait(200);
  const bobs = b.got('note').pop().note;
  admin.say({ type: 'note_delete', id: bobs.id });
  await wait(200);
  check('an admin can delete anyone\'s', a.got('note_deleted', m => m.id === bobs.id).length === 1);

  section('SPAM: 30 notes from one person in one go');
  const c = await client('carol');
  c.clear(); b.clear();
  for (let i = 0; i < 30; i++) c.say({ type: 'note_post', text: `spam ${i}` });
  await wait(500);
  check('5 make it onto the board', b.got('note', m => m.note.user === 'carol').length === 5);
  check('the rest get "slow down a sec"', c.got('fun_refused', m => /slow down/.test(m.message)).length === 25);
  check('so everyone else\'s notes stay on the board', (await getJson('/api/fun/notes')).length < 15);

  section('DOODLE WALL');
  a.clear(); b.clear();
  a.say({ type: 'stroke', p: [100, 100, 300, 200], w: 1, k: 'k1' });
  await wait(200);
  const stroke = b.got('stroke')[0]?.stroke;
  check('a line shows up live on everyone else\'s wall', !!stroke);
  check('the drawer gets its id back (so the eraser works)', a.got('stroke_id', m => m.k === 'k1' && m.id === stroke?.id).length === 1);
  b.clear();
  for (const p of [[1, 2, 3], [0, 0, 7000, 0], [0.5, 1, 2, 3], 'nope', []]) a.say({ type: 'stroke', p, w: 1 });
  await wait(200);
  check('broken or off-board lines are ignored', b.got('stroke').length === 0);
  b.say({ type: 'doodle_erase', ids: [stroke.id] });
  await wait(200);
  check('anyone can erase anyone\'s line', a.got('doodle_erased', m => m.ids.includes(stroke.id)).length === 1);

  section('LIVE CURSORS ON THE WALL');
  b.clear();
  a.say({ type: 'cursor', x: 500, y: 400, down: true });
  await wait(150);
  const cur = b.got('cursor')[0];
  check('everyone else sees where your pen is, with your name', cur?.x === 500 && cur?.n === 'alice' && cur?.down === true);
  check('...under a throwaway id, not your session id', cur && cur.c !== a.sid && !JSON.stringify(cur).includes(a.sid));
  b.clear();
  a.say({ type: 'cursor', x: 99999, y: -5 });
  await wait(150);
  check('off-board positions are ignored', b.got('cursor').length === 0);
  a.say({ type: 'cursor', gone: true });
  await wait(150);
  check('leaving the wall removes your cursor for everyone', b.got('cursor', m => m.gone && m.c === cur.c).length === 1);

  section('SPAM: 1000 lines from one person in one go');
  b.clear();
  t0 = Date.now();
  for (let i = 0; i < 1000; i++) a.say({ type: 'stroke', p: [i, i, i + 50, i + 50], w: 2 });
  await wait(1200);
  check('all 1000 reach everyone (drawing fast is normal)', b.got('stroke').length === 1000, `${Date.now() - t0}ms`);
  check('the wall keeps them', (await getJson('/api/fun/doodle')).length === 1000);
  b.say({ type: 'doodle_clear' });
  await wait(200);
  check('a listener can\'t wipe the wall', a.got('doodle_cleared').length === 0 && (await getJson('/api/fun/doodle')).length === 1000);
  admin.say({ type: 'doodle_clear' });
  await wait(200);
  check('an admin can', a.got('doodle_cleared').length === 1 && (await getJson('/api/fun/doodle')).length === 0);

  section('SONG SUGGESTIONS');
  const post = body => fetch(BASE + '/api/fun/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  check('empty suggestion is turned away', (await post({})).status === 400);
  check('a slur is turned away', (await post({ artist: 'f4ggot', title: 'x' })).status === 400);
  check('a normal one goes through', (await post({ artist: 'Suede', title: 'The Power', link: 'javascript:alert(1)' })).ok);
  const saved = fs.readFileSync(path.join(process.env.DATA_DIR, 'fun', 'suggestions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  check('links that aren\'t http(s) are dropped', saved[0].link === '');
  const list = await fetch(BASE + '/api/fun/suggest');
  check('nobody can read other people\'s suggestions', list.status === 404);

  section('LOVED + ARCHIVE');
  const loved = await getJson('/api/fun/loved');
  check('LOVED lists songs with no numbers', Array.isArray(loved) && loved.every(s => !('count' in s)));
  check('the archive won\'t play a file that isn\'t from a past show', (await fetch(BASE + '/api/fun/play/999999')).status >= 400);
  check('the archive won\'t serve unknown uploaded file ids', (await fetch(BASE + '/api/fun/play/file/a_doesnotexist')).status === 404);

  section('CHAT BOT');
  a.clear();
  a.say({ type: 'message', text: '/help' });
  await wait(300);
  const help = a.got('message', m => m.message?.user === 'CHATGBB').map(m => m.message.text).join('\n');
  check('the bot is CHATGBB', help.length > 0);
  check('no emojis in what it says', !/\p{Extended_Pictographic}/u.test(help));

  section('SPAM: 50 chat messages in one go (chat has no limit today)');
  b.clear();
  for (let i = 0; i < 50; i++) a.say({ type: 'message', text: `spam ${i}` });
  await wait(500);
  console.log(`  info ${b.got('message', m => m.message?.user === 'alice').length} of 50 reached everyone`);
  const big = await client('big');
  const closed = new Promise(r => big.on('close', r));
  big.say({ type: 'message', text: 'x'.repeat(10000) });
  check('a giant message just drops that connection', await Promise.race([closed.then(() => true), wait(1000).then(() => false)]));

  console.log(`\n${failed ? `${failed} FAILED` : 'all passed'}`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
