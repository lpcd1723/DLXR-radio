// moderation.js: blocks slurs (racist, homophobic, transphobic, ableist, anti-Traveller) in
// chat, notes, suggestions and handles. Swearing is fine; only slurs are stopped.
// Catches the usual dodges: c4ps, l33t, s.p.a.c.e.d letters, stretched letters.
// To add a word: add a pattern below (letters only; "+" lets a letter repeat).

const PATTERNS = [
  'n+i+g{2,}(?:e+r+|a+h*|u+h*|r+|ers|erz|az|uz)[sz]?', 'n+i+g+a+[sz]?', 'n+i+g+l+e+t+[sz]?',
  'f+a+g{1,2}o+t+[sz]?',
  't+r+a+n{2,}(?:y|ie)[sz]?',
  'r+e+t+a+r+d+(?:[sz]|e+d)?',
  'c+h+i+n+k+[sz]?', 's+p+i+c+k?[sz]?', 'k+i+k+e+[sz]?', 'p+a+k+i+[sz]?', 'w+e+t+b+a+c+k+[sz]?',
  'g+o{2,}k+[sz]?', 'c+o{2,}n+[sz]?', 's+a+m+b+o+[sz]?', 'j+i+g+a+b+o{2,}[sz]?', 'h+e{2,}b+[sz]?',
  'r+a+g+h+e+a+d+[sz]?', 't+o+w+e+l+h+e+a+d+[sz]?', 'z+i+p{2,}e+r+h+e+a+d+[sz]?',
  'p+i+k+e+y+[sz]?', 'k+n+a+c+k+e+r+[sz]?',
  'h+e+i+l+h+i+t+l+e+r+', 's+i+e+g+h+e+i+l+'
];
const RE = new RegExp(`(?<![a-z])(?:${PATTERNS.join('|')})(?![a-z])`);
const LEET = { 0: 'o', 1: 'i', '!': 'i', '|': 'i', 3: 'e', 4: 'a', '@': 'a', 5: 's', $: 's', 7: 't', 9: 'g' };

function variants(text) {
  let s = String(text || '').normalize('NFKD').replace(/[̀-ͯ​-‍﻿]/g, '').toLowerCase();
  s = s.replace(/[0134579!|@$]/g, c => LEET[c]);
  // "n i g g a" / "n.i.g.g.a": single letters split by spaces or dots join back up
  const joined = s.replace(/(?<=(?:^|[^a-z])[a-z])[\s.\-_*+]+(?=[a-z](?:[^a-z]|$))/g, '');
  // "n-igger", "f*ggot": punctuation inside a word drops out
  const squashed = s.replace(/[.\-_*'"`~^]+/g, '');
  // "heil hitler" as one run
  const spaced = s.replace(/\s+/g, '');
  return [s, joined, squashed, spaced];
}

function hasSlur(text) {
  return variants(text).some(v => RE.test(v));
}

const SLUR_REPLY = "that word isn't allowed here. no hate speech on DLXR.";

module.exports = { hasSlur, SLUR_REPLY };
