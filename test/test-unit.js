// test-unit.js: fast unit & static asset integrity tests (no server, <200ms)
//   node test/test-unit.js
const fs = require('fs');
const path = require('path');
const { hasSlur, SLUR_REPLY } = require('../src/moderation');

const ROOT = path.join(__dirname, '..');
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

console.log('\nMODERATION UNIT TESTS');
const shouldBlock = [
  'nigger', 'nigga', 'n1gg@', 'n.i.g.g.e.r', 'n i g g a', 'n-i-g-g-e-r', 'niggerrrr',
  'faggot', 'f a g g o t', 'f4gg0t', 'f*aggot',
  'tranny', 'trannies',
  'retard', 'r3tard', 'retarded',
  'chink', 'kike', 'paki', 'pikey', 'knacker',
  'heil hitler', 'yo heil hitler bro', 'sieg heil', 'sieg heil everyone',
  'n\u0301igger' // combining accent mark
];
for (const w of shouldBlock) check(`blocks ${JSON.stringify(w)}`, hasSlur(w));

const shouldAllow = [
  '', 'hello world', 'this song is fucking great', 'shit tune', 'what the hell',
  'snigger', 'Niger', 'Nigeria', 'Pakistan', 'knackered',
  'hit 900k plays', 'ham sambo', 'ok, go ok?', 'did it go ok?',
  'spic and span', 'raccoon', 'cocoon', 'tycoon', 'smoking a fag',
  'https://open.spotify.com/track/12345'
];
for (const w of shouldAllow) check(`allows ${JSON.stringify(w)}`, !hasSlur(w));
check('SLUR_REPLY is non-empty string', typeof SLUR_REPLY === 'string' && SLUR_REPLY.length > 5);

console.log('\nSTATIC ASSET & SVG INTEGRITY');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const handIcons = fs.readFileSync(path.join(ROOT, 'public', 'hand-icons.js'), 'utf8');

// Check every local <script src="/..."> and <link rel="stylesheet" href="/...">
const refs = [...html.matchAll(/(?:src|href)="(\/[^"?#]+)/g)].map(m => m[1]);
for (const ref of new Set(refs)) {
  if (ref === '/admin' || ref === '/stream') continue;
  const fp = path.join(ROOT, 'public', ref);
  check(`public asset exists: ${ref}`, fs.existsSync(fp));
}

// Check every [data-draw="..."] has a matching SVG in public/assets/v5/ (or sources map in hand-icons.js)
const draws = [...html.matchAll(/data-draw="([^"]+)"/g)].map(m => m[1]);
for (const name of new Set(draws)) {
  const svgPath = path.join(ROOT, 'public', 'assets', 'v5', `${name}.svg`);
  const inSources = new RegExp(`\\b${name}\\s*:`).test(handIcons);
  check(`data-draw="${name}" resolves`, fs.existsSync(svgPath) || inSources);
}

// Check every SVG in public/assets/v5/ parses cleanly with M/L/H/V/Z commands only
const v5Dir = path.join(ROOT, 'public', 'assets', 'v5');
const svgs = fs.readdirSync(v5Dir).filter(f => f.endsWith('.svg'));
check('public/assets/v5 has SVGs', svgs.length > 0);
for (const f of svgs) {
  const txt = fs.readFileSync(path.join(v5Dir, f), 'utf8');
  const hasVb = /viewBox="[^"]+"/.test(txt);
  const paths = [...txt.matchAll(/\bd="([^"]+)"/g)].map(m => m[1]);
  const badCmd = paths.some(d => /[CcQqSsTtAa]|[mlhvz]/.test(d));
  check(`svg valid for hand-icons: ${f}`, hasVb && paths.length > 0 && !badCmd);
}

console.log(`\n${failed ? `${failed} FAILED` : 'all passed'}`);
process.exit(failed ? 1 : 0);
