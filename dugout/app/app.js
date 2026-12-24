/* The Dugout — Stage 1
   Lineup builder + game-day board for senior slowpitch.
   Everything is saved on this device (localStorage). No accounts, no server. */
'use strict';

// ---------- Config ----------
const STORE_KEY = 'dugout.v1';
const BUY_URL = '../'; // beta page on this site
// Unlock codes look like DUG-XXXX-XXXX-XXXX. tools/codegen.html makes valid ones.
// This check runs on the phone, so it stops casual sharing, not a determined cracker.
const CODE_SALT = 'dugout-slowpitch-2026';
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const POSITIONS = {
  '4of': ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'LCF', 'RCF', 'RF'],
  'sf':  ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'SF'],
  '11':  ['P', 'C', '1B', '2B', '3B', 'SS', 'SF', 'LF', 'LCF', 'RCF', 'RF'],
};
// SSUSA 2026 rulebook 5.5 and 8.4. HR = over-the-fence limit per game; one past the limit is an out.
const RATINGS = ['AA', 'AAA', 'Major', 'Major Plus'];
const AGES = { 40: '40 Masters', 50: '50 to 70', 75: '75 and older' };
const SSUSA_HR = { AA: 1, AAA: 3, Major: 6, 'Major Plus': 9 }, SSUSA_HR40 = { AA: 3, AAA: 6, Major: 8, 'Major Plus': 10 };
const ssusaRules = (rating, age) => ({ rating, age, openFrom: 7,
  runLimit: rating === 'Major Plus' && age !== '75' ? 7 : 5, hrLimit: (age === '40' ? SSUSA_HR40 : SSUSA_HR)[rating] });
const NO_EQ = { eqTeam: '', eqRuns: 0, eqField: false };
// What a player can mark as "can play"
const PREF_CHOICES = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'SF', 'OF', 'EH'];
const OUTFIELD = ['LF', 'LCF', 'CF', 'RCF', 'RF'];

// ---------- State ----------
function freshState() {
  return {
    v: 1,
    settings: {
      teamName: '', innings: 7, defense: '4of',
      runLimit: 5, openLast: true, hrLimit: 0, crMax: 0,
      size: 'large', theme: 'light',
    },
    players: [],
    here: {},
    lineup: { order: [], defense: {} },
    saved: [],
    oppTeams: {},
    game: null,
    history: [],
    presets: [],
    lastRules: null,
    clock: null,
    license: { code: '', unlocked: false },
    gamesStarted: 0,
  };
}

let S = load();
const ui = { tab: 'roster', lineupTab: 'order', inning: 1 };
const UNDO_KEY = STORE_KEY + '.undo';
let undoStack = loadUndo();

// Kept after a game ends too, in case it's reopened
function loadUndo() {
  try {
    const u = JSON.parse(localStorage.getItem(UNDO_KEY));
    if (u && S.game && u.game === S.game.id && Array.isArray(u.stack)) return u.stack;
  } catch (e) { /* no undo history saved */ }
  return [];
}

// Bring games and backups saved by older versions up to date
function upgradeGame(g) {
  if (!g || typeof g !== 'object' || !('eq' in g || 'eqHalf' in g)) return g;
  // Equalizer runs used to be one total. Give them back to the innings that earned them.
  const R = g.rules || {}, last = Math.floor(g.half / 2) + 1, due = [];
  for (let n = 1; n <= last; n++) if (eqDue(R, n)) due.push(n);
  let left = g.eq || 0;
  const newest = g.eqHalf == null ? 0 : Math.floor(g.eqHalf / 2) + 1, eqIn = {};
  for (const n of [...due.filter(x => x === newest), ...due.filter(x => x !== newest)]) { eqIn[n] = left > 0 ? 1 : 0; if (left > 0) left--; }
  if (left > 0 && R.eqTeam) { // more than the innings can hold: keep the score right by leaving them in the first inning
    const runs = R.eqTeam === 'us' ? g.halfRuns : g.themHalfRuns, h = (R.eqTeam === 'us') === !!g.home ? 1 : 0;
    runs[h] = (runs[h] || 0) + left;
  }
  g.eqIn = eqIn; delete g.eq; delete g.eqHalf;
  return g;
}
function upgrade(data) {
  if (!data || typeof data !== 'object') return data;
  upgradeGame(data.game);
  if (data.seated && data.lineup) { // left-center spots lent to an 11th-fielder game
    const regular = JSON.parse(JSON.stringify(data.lineup.defense)), R = (data.game && !data.game.ended && data.game.rules) || {};
    for (const n of Object.keys(data.seated)) if (regular[n] && regular[n].LCF === data.seated[n]) delete regular[n].LCF;
    if (R.eqTeam === 'us' && R.eqField) data.regular = { order: [], defense: regular }; else data.lineup.defense = regular;
  }
  delete data.seated;
  return data;
}
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const data = upgrade(JSON.parse(raw));
      const base = freshState();
      return { ...base, ...data, settings: { ...base.settings, ...(data.settings || {}) }, license: { ...base.license, ...(data.license || {}) } };
    }
  } catch (e) { /* storage blocked or corrupt — start fresh */ }
  return freshState();
}
// Returns the backup's data, or null when anything in it is damaged
function readBackup(data) {
  try { return checkBackup(data); } catch (e) { return null; }
}
function checkBackup(data) {
  if (data && typeof data === 'object' && 'check' in data) { // files saved before this had no seal
    const { check, ...rest } = data;
    if (check !== fnv1a(JSON.stringify(rest))) return null;
    data = rest;
  }
  data = upgrade(JSON.parse(JSON.stringify(data)));
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const list = (value, valid) => Array.isArray(value) && value.every(valid);
  const string = value => typeof value === 'string';
  const number = Number.isFinite;
  const count = value => Number.isInteger(value) && value >= 0;
  const optional = (value, valid) => value === undefined || valid(value);
  const fields = (value, valid) => record(value) && Object.values(value).every(valid);
  const lineup = value => record(value) && list(value.order, string) && fields(value.defense, d => fields(d, string));
  const flag = value => typeof value === 'boolean';
  const sum = value => Object.values(value).reduce((a, b) => a + b, 0);
  const batters = value => list(value, b => record(b) && string(b.num) && string(b.name) && optional(b.since, count));
  const plays = value => list(value, a => record(a) && string(a.pid) &&
    ['1B', '2B', '3B', 'HR', 'BB', 'K', 'OUT', 'FC', 'SAC', 'ROE', 'DP'].includes(a.res) &&
    count(a.inning) && a.inning > 0 && optional(a.half, h => count(h) && a.inning === Math.floor(h / 2) + 1) && optional(a.over, flag) && optional(a.rbi, v => count(v) && v <= 4) && optional(a.who, w => batters([w])) &&
    (a.loc == null || (record(a.loc) && number(a.loc.x) && number(a.loc.y))));
  const clock = value => record(value) && flag(value.paused) && optional(value.warned, flag) && optional(value.alerted, flag) && ['start', 'limitMs', 'pausedAt', 'pausedMs'].every(key => number(value[key]));
  const rules = value => record(value) &&
    ['runLimit', 'openFrom', 'hrLimit', 'timeMin'].every(key => optional(value[key], count)) && optional(value.type, t => ['league', 'tournament'].includes(t)) &&
    optional(value.timeMode, mode => ['open', 'noNew'].includes(mode)) &&
    optional(value.rating, v => v === '' || RATINGS.includes(v)) && optional(value.age, v => v in AGES) &&
    optional(value.eqTeam, v => ['', 'us', 'them'].includes(v)) && optional(value.eqRuns, v => [0, 5, 7].includes(v)) &&
    optional(value.eqField, v => typeof v === 'boolean');
  const loggedGame = value => record(value) && number(value.date) && count(value.us) && count(value.them) &&
    optional(value.opponent, string) && optional(value.ab, plays) && optional(value.oppAb, plays) &&
    optional(value.oppLineup, batters);
  const game = value => loggedGame(value) && flag(value.home) && flag(value.ended) && optional(value.id, string) &&
    ['openNow', 'rbiSel', 'capPlay'].every(key => optional(value[key], count)) && optional(value.eqBack, b => list(b, count)) &&
    (value.loc == null || (record(value.loc) && number(value.loc.x) && number(value.loc.y))) &&
    optional(value.names, names => fields(names, string)) && optional(value.eqIn, e => fields(e, v => v === 0 || v === 1)) &&
    (!value.rules || (Array.isArray(value.ab) && Array.isArray(value.oppAb))) && list(value.order, string) && fields(value.halfRuns, count) &&
    fields(value.themHalfRuns, count) && list(value.cr, entry => record(entry) && string(entry.runner) &&
    string(entry.for) && count(entry.inning) && entry.inning > 0 && optional(entry.half, count)) &&
    ['half', 'outs', 'batterIdx', 'hr'].every(key => count(value[key])) && value.outs <= 3 &&
    (value.batterIdx === 0 || value.batterIdx < value.order.length) &&
    optional(value.oppSize, v => count(v) && v >= 1 && v <= 14) && optional(value.oppIdx, count) && optional(value.rules, rules) &&
    optional(value.openOnly, innings => list(innings, number)) && optional(value.clock, clock) &&
    optional(value.played, p => fields(p, v => v === 1)) &&
    optional(value.eqDefense, d => lineup({ order: [], defense: d })) && new Set(value.order).size === value.order.length &&
    (!value.rules || value.rules.eqTeam === undefined || ['us', 'them'].every(w => value[w] === sum(value[w === 'us' ? 'halfRuns' : 'themHalfRuns']) +
      (value.rules.eqTeam === w ? sum(value.eqIn || {}) : 0))) &&
    [['ab', value.home ? 1 : 0], ['oppAb', value.home ? 0 : 1]].every(([key, side]) => // each side's plays sit in its own half
      (value[key] || []).every(a => (key === 'ab' ? a.who === undefined : /^o\d+$/.test(a.pid) && !!a.who) && (a.half === undefined || (a.half % 2 === side && a.half <= value.half))));

  if (!record(data) || !number(data.v) || !record(data.lineup) || !record(data.settings) || !list(data.players, p => record(p) && string(p.id) &&
      string(p.name) && optional(p.pos, pos => list(pos, string)) &&
      optional(p.num, v => string(v) || number(v)) && optional(p.note, string) && optional(p.needsCR, flag)) ||
      new Set(data.players.map(p => p.id)).size !== data.players.length) return null;

  const base = freshState();
  const next = { ...base, ...data, settings: { ...base.settings, ...data.settings } };
  const st = next.settings;
  if (!(st.defense in POSITIONS) || !['normal', 'large', 'xl'].includes(st.size) || !['light', 'dark'].includes(st.theme) ||
      !['runLimit', 'hrLimit', 'crMax'].every(key => count(st[key]))) return null;
  if (!Object.keys(base.settings).every(key => typeof next.settings[key] === typeof base.settings[key] &&
      (typeof base.settings[key] !== 'number' || number(next.settings[key]))) ||
      !Number.isInteger(next.settings.innings) || next.settings.innings < 1 || next.settings.innings > 12 ||
      !fields(next.here, value => typeof value === 'boolean') || !lineup(next.lineup) ||
      !list(next.saved, value => lineup(value) && string(value.id) && string(value.name) && number(value.date)) ||
      !fields(next.oppTeams, value => record(value) && batters(value.lineup) && optional(value.size, number)) ||
      !list(next.history, value => loggedGame(value) && optional(value.names, names => fields(names, string))) ||
      !list(next.presets, value => rules(value) && string(value.name)) ||
      (next.lastRules !== null && !rules(next.lastRules)) ||
      (next.game !== null && !game(next.game)) || (next.game && next.game.ended && (next.history[0] || {}).date !== next.game.date) ||
      (next.clock !== null && !clock(next.clock)) || !optional(next.regular, lineup) ||
      !optional(next.undo, u => list(u, s => {
        const e = JSON.parse(s);
        return !!next.game && game(upgradeGame(e.game)) && !e.game.ended && e.game.id === next.game.id && optional(e.wasOut, string) &&
          optional(e.team ?? undefined, t => record(t) && batters(t.lineup) && optional(t.size, number));
      })) ||
      !Number.isInteger(next.gamesStarted) || next.gamesStarted < 0 ||
      !record(next.license) || !optional(next.license.code, string) ||
      !optional(next.license.unlocked, value => typeof value === 'boolean')) return null;

  next.license = S.license.unlocked ? S.license : { ...base.license, ...next.license };
  return next;
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }
  catch (e) { toast('Could not save on this phone. Use More → Backup.'); }
  try { localStorage.setItem(UNDO_KEY, JSON.stringify({ game: S.game ? S.game.id : '', stack: undoStack })); }
  catch (e) { /* the game itself is saved above */ }
}

// ---------- Helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const player = id => S.players.find(p => p.id === id);
const isHere = id => S.here[id] !== false;
function isOut(id, n) {
  const g = S.game;
  return !isHere(id) || !!(g && !g.ended && !g.order.includes(id) && n >= Math.min(inningOf(g), S.settings.innings));
}
// The equalizer can give us an 11th fielder for one game
function eqFielder() {
  const e = (S.game && !S.game.ended ? S.game.rules : (ui.gForm || {}).rules) || {};
  return e.eqTeam === 'us' && !!e.eqField;
}
function positions() { return POSITIONS[eqFielder() ? '11' : S.settings.defense] || POSITIONS['4of']; }
// Returns true when it switched, so the caller can save
function syncEq() {
  const f = ui.gForm, g = S.game, live = !!g && !g.ended;
  if (!live && f && f.rules && f.rules.eqField && (S.settings.defense === '11' ||
      (f.type === 'tournament' && f.rules.rating && f.rules.age === '40'))) Object.assign(f.rules, { eqField: false, eqRuns: 5 });
  const on = eqFielder();
  if (on === !!S.regular) return false;
  if (on) {
    S.regular = { order: [], defense: JSON.parse(JSON.stringify(S.lineup.defense)) };
    if (live && g.eqDefense) { S.lineup.defense = g.eqDefense; delete g.eqDefense; } else seatEq();
  } else { S.lineup.defense = S.regular.defense; delete S.regular; }
  cleanDefense();
  return true;
}
// Start the 11 from tonight's 10, ignoring leftovers from the other layout
function seatEq() {
  for (const d of Object.values(S.lineup.defense)) {
    if (S.settings.defense === 'sf') { delete d.RCF; if (d.CF) d.LCF = d.CF; else delete d.LCF; }
    else delete d.SF;
  }
}
function seatCenter() { // 11 fielders has no plain CF, so whoever was there starts in left-center
  if (S.settings.defense === 'sf') for (const d of Object.values(S.lineup.defense)) if (d.CF && !d.LCF) d.LCF = d.CF;
}
const sameText = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const hasNum = p => p.num !== '' && p.num != null;
const pName = id => {
  const p = player(id); if (!p) return '—';
  return hasNum(p) && S.players.some(q => q !== p && sameText(q.name, p.name)) ? `${p.name} #${p.num}` : p.name;
};
const pLabel = id => { const p = player(id); if (!p) return '—'; return (p.num !== '' && p.num != null ? '#' + p.num + ' ' : '') + p.name; };
const firstName = id => {
  const p = player(id); if (!p) return '';
  const parts = q => { const w = q.name.trim().split(/\s+/); return [w[0], w.length > 1 ? w[w.length - 1][0] : '']; };
  const [first, last] = parts(p);
  const twins = S.players.filter(q => q !== p && sameText(parts(q)[0], first));
  if (!twins.length) return first;
  if (last && !twins.some(q => sameText(parts(q)[1], last))) return `${first} ${last}.`;
  return hasNum(p) ? `${first} #${p.num}` : p.name;
};
const isEH = p => p && (p.pos || []).includes('EH') && (p.pos || []).length === 1;

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
function openModal(html) { $('#toast').hidden = true; ui.redrawOnClose = false; $('#modalBody').innerHTML = html; $('#modal').hidden = false; const f = $('#modalBody input, #modalBody select'); if (f && f.dataset.autofocus !== 'no') setTimeout(() => f.focus(), 50); }
function closeModal() {
  ui.fixOk = [];
  $('#modal').hidden = true; $('#modalBody').innerHTML = '';
  if (ui.redrawOnClose) { ui.redrawOnClose = false; render(); }
}
function confirmBox(msg, okLabel, onOk, danger, more = '') {
  openModal(`<h2>${esc(msg)}</h2>
    <div class="btn-row" style="margin-top:16px">
      <button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" id="confirmOk">${esc(okLabel)}</button>
    </div>${more}`);
  $('#confirmOk').onclick = () => { closeModal(); onOk(); };
}

// ---------- Lineup helpers ----------
function syncOrder() {
  const ids = new Set(S.players.map(p => p.id));
  S.lineup.order = S.lineup.order.filter(id => ids.has(id));
  for (const p of S.players) if (!S.lineup.order.includes(p.id)) S.lineup.order.push(p.id);
}
function activeOrder() { syncOrder(); return S.lineup.order.filter(isHere); }
function inningDef(n) {
  if (!S.lineup.defense[n]) S.lineup.defense[n] = {};
  return S.lineup.defense[n];
}
function cleanDefense() {
  // Drop deleted players. Spots from the other layout (LCF/RCF vs CF/SF) are kept,
  // so switching between 4 outfielders and short fielder loses nothing.
  for (const n of Object.keys(S.lineup.defense)) {
    const d = S.lineup.defense[n];
    for (const k of Object.keys(d)) if (!player(d[k])) delete d[k];
  }
}
// Players assigned in this inning, counting only the current layout's positions
const assigned = d => positions().map(k => d[k]).filter(Boolean);
function fieldCounts() {
  const counts = {};
  for (const id of activeOrder()) counts[id] = 0;
  for (let n = 1; n <= S.settings.innings; n++) {
    const d = S.lineup.defense[n] || {};
    for (const k of positions()) if (d[k] && counts[d[k]] != null) counts[d[k]]++;
  }
  return counts;
}
function inningWarnings(n) {
  const d = S.lineup.defense[n] || {};
  const warn = [];
  const seen = {};
  for (const k of positions()) {
    const id = d[k];
    if (!id) continue;
    if (seen[id]) warn.push(`${pName(id)} is at both ${seen[id]} and ${k}`);
    else seen[id] = k;
    if (isOut(id, n)) warn.push(`${pName(id)} (${k}) ${isHere(id) ? 'is not in this game now' : 'is marked out today'}`);
  }
  const fielders = activeOrder().filter(id => !isEH(player(id)) && !isOut(id, n)).length;
  const empty = positions().filter(k => !d[k]);
  if (empty.length && fielders >= positions().length) warn.push(`Empty: ${empty.join(', ')}`);
  else if (empty.length && fielders < positions().length) warn.push(`Only ${fielders} fielders here — ${empty.length} spot(s) open`);
  return warn;
}
function canPlay(p, pos) {
  const prefs = p.pos || [];
  if (prefs.includes(pos)) return true;
  if ((pos === 'LCF' || pos === 'RCF') && prefs.includes('CF')) return true;
  if (OUTFIELD.includes(pos) && prefs.includes('OF')) return true;
  if (pos === 'SF' && prefs.includes('OF')) return true;
  return false;
}
function autofillInning(n) {
  const d = inningDef(n);
  for (const k of positions()) if (d[k] && isOut(d[k], n)) delete d[k]; // out today, so the spot is open
  const counts = fieldCounts();
  const used = new Set(assigned(d));
  const pool = activeOrder().filter(id => !used.has(id) && !isEH(player(id)) && !isOut(id, n));
  const byFewest = arr => arr.sort((a, b) => (counts[a] || 0) - (counts[b] || 0));
  // Pass 1: fill with players who list the position
  for (const k of positions()) {
    if (d[k]) continue;
    const fits = byFewest(pool.filter(id => !used.has(id) && canPlay(player(id), k)));
    if (fits.length) { d[k] = fits[0]; used.add(fits[0]); counts[fits[0]] = (counts[fits[0]] || 0) + 1; }
  }
  // Pass 2: anyone left
  for (const k of positions()) {
    if (d[k]) continue;
    const any = byFewest(pool.filter(id => !used.has(id)));
    if (any.length) { d[k] = any[0]; used.add(any[0]); counts[any[0]] = (counts[any[0]] || 0) + 1; }
  }
}

// ---------- Unlock ----------
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
function codeCheck(body) {
  let h = fnv1a(CODE_SALT + body), out = '';
  for (let i = 0; i < 4; i++) { out += CODE_ALPHABET[h & 31]; h >>>= 5; }
  return out;
}
function normalizeCode(s) {
  return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^DUG/, '').replace(/O/g, '0').replace(/I/g, '1');
}
function validCode(s) {
  const c = normalizeCode(s);
  if (c.length !== 12) return false;
  if ([...c].some(ch => !CODE_ALPHABET.includes(ch))) return false;
  return codeCheck(c.slice(0, 8)) === c.slice(8);
}
const unlocked = () => !!S.license.unlocked;

// ---------- Rendering ----------
function render() {
  if (syncEq()) save();
  applyDisplay();
  const licensed = unlocked();
  $('#teamName').textContent = licensed ? S.settings.teamName : '';
  $('.tabs').hidden = !licensed;
  const v = $('#view');
  if (!licensed) {
    v.innerHTML = `<h1>Unlock The Dugout</h1>
      <div class="card">
        <p>This is a free beta for a small group of coaches. Type the code we emailed you.</p>
        <div class="btn-row">
          <a class="btn primary" href="${esc(BUY_URL)}" target="_blank" rel="noopener">About the beta</a>
          <button class="btn" data-act="enterCode">Enter unlock code</button>
        </div>
      </div>`;
    return;
  }
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  if (ui.tab === 'roster') v.innerHTML = viewRoster();
  else if (ui.tab === 'lineup') v.innerHTML = viewLineup();
  else if (ui.tab === 'game') v.innerHTML = viewGame();
  else v.innerHTML = viewMore();
}
function applyDisplay() {
  document.documentElement.dataset.theme = S.settings.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.size = S.settings.size;
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = S.settings.theme === 'dark' ? '#1d6b4f' : '#0f3d2e';
}

// ----- Roster -----
function viewRoster() {
  const total = S.players.length;
  const here = S.players.filter(p => isHere(p.id)).length;
  let html = `<div class="row between"><h1>Roster</h1>
    <button class="btn primary" data-act="addPlayer">＋ Add player</button></div>`;
  if (!total) {
    html += `<div class="card empty"><div class="big">👥</div>
      <p><strong>No players yet.</strong></p>
      <p>Add your team once. It stays saved on this phone for every game.</p>
      ${!S.settings.teamName ? `<button class="btn" data-act="goto" data-tab="more">Set team name first</button>` : ''}</div>`;
    return html;
  }
  html += `<p class="muted"><strong>${here}</strong> of ${total} here today. Tap <em>Here</em> to mark someone out.</p>
    <div class="btn-row" style="margin-bottom:12px">
      <button class="btn" data-act="allHere">Everyone here</button>
    </div><ul class="plist">`;
  for (const p of S.players) {
    const on = isHere(p.id);
    const meta = [(p.pos || []).join(' · '), p.needsCR ? 'Needs courtesy runner' : '', p.note].filter(Boolean).join(' — ');
    html += `<li class="${on ? '' : 'out'}">
      <div class="num">${esc(p.num !== '' && p.num != null ? p.num : '–')}</div>
      <div class="grow" data-act="editPlayer" data-id="${p.id}" style="cursor:pointer">
        <div class="pname">${esc(p.name)}</div>
        <div class="pmeta">${esc(meta) || 'Tap to edit'}</div>
      </div>
      <button class="here-toggle ${on ? 'on' : ''}" data-act="toggleHere" data-id="${p.id}" aria-pressed="${on}">${on ? '✓ Here' : 'Out'}</button>
    </li>`;
  }
  return html + '</ul>';
}
function playerForm(p) {
  p = p || { name: '', num: '', pos: [], note: '', needsCR: false };
  return `<h2>${p.id ? 'Edit player' : 'Add player'}</h2>
    <label class="field" for="fName">Name</label>
    <input type="text" id="fName" maxlength="40" value="${esc(p.name)}" autocomplete="off" placeholder="e.g. Tom Miller">
    <label class="field" for="fNum">Jersey number</label>
    <input type="text" id="fNum" inputmode="numeric" value="${esc(p.num)}" placeholder="optional">
    <label class="field">Can play</label>
    <div class="chips" id="fPos">${PREF_CHOICES.map(k => `<button type="button" class="chip ${(p.pos || []).includes(k) ? 'on' : ''}" data-act="chip" data-v="${k}">${k}</button>`).join('')}</div>
    <p class="small muted">OF = any outfield spot. EH = extra hitter (bats, doesn't field).</p>
    <label class="check"><input type="checkbox" id="fCR" ${p.needsCR ? 'checked' : ''}> Usually needs a courtesy runner</label>
    <label class="field" for="fNote">Note</label>
    <input type="text" id="fNote" value="${esc(p.note)}" placeholder="optional, e.g. bad knee, leaves early">
    <div class="btn-row" style="margin-top:18px">
      ${p.id ? `<button class="btn danger" data-act="deletePlayer" data-id="${p.id}">Delete</button>` : ''}
      <button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" data-act="savePlayer" data-id="${p.id || ''}">Save</button>
    </div>`;
}

// ----- Lineup -----
function viewLineup() {
  if (!S.players.length) return `<h1>Lineup</h1><div class="card empty"><div class="big">📋</div><p>Add players on the Roster tab first.</p>
    <button class="btn primary" data-act="goto" data-tab="roster">Go to Roster</button></div>`;
  cleanDefense();
  const t = ui.lineupTab;
  let html = `<h1>Lineup</h1>
    <div class="seg" role="tablist">
      <button class="${t === 'order' ? 'on' : ''}" data-act="lineupTab" data-v="order">Batting</button>
      <button class="${t === 'defense' ? 'on' : ''}" data-act="lineupTab" data-v="defense">Defense</button>
      <button class="${t === 'saved' ? 'on' : ''}" data-act="lineupTab" data-v="saved">Saved</button>
    </div>`;
  if (t === 'order') html += viewOrder();
  else if (t === 'defense') html += viewDefense();
  else html += viewSaved();
  return html;
}
function viewOrder() {
  const order = activeOrder();
  const out = S.players.filter(p => !isHere(p.id));
  let html = `<p class="muted">Everyone here bats, in this order. Use the arrows to move players.</p>`;
  if (!order.length) return html + `<div class="notice warn">Nobody is marked here today. Check the Roster tab.</div>`;
  html += '<ul class="plist">';
  order.forEach((id, i) => {
    const p = player(id);
    html += `<li>
      <div class="order-num">${i + 1}</div>
      <div class="grow"><div class="pname">${esc(pLabel(id))}</div>
        <div class="pmeta">${esc((p.pos || []).join(' · '))}${p.needsCR ? ' — CR' : ''}</div></div>
      <button class="btn icon" data-act="moveUp" data-id="${id}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(p.name)} up">▲</button>
      <button class="btn icon" data-act="moveDown" data-id="${id}" ${i === order.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(p.name)} down">▼</button>
    </li>`;
  });
  html += '</ul>';
  if (out.length) html += `<p class="small muted">Out today: ${out.map(p => esc(p.name)).join(', ')}</p>`;
  html += `<div class="btn-row" style="margin-top:8px">
    <button class="btn" data-act="shareImage">📤 Send lineup card</button>
    <button class="btn" data-act="printLineup">🖨️ Print / PDF</button></div>`;
  return html;
}
function viewDefense() {
  const N = S.settings.innings;
  if (ui.inning > N) ui.inning = 1;
  const n = ui.inning;
  const d = inningDef(n);
  const order = activeOrder();
  const fielders = order.filter(id => !isEH(player(id)));
  let html = `<p class="muted">Pick who plays where each inning. Tap an inning number to switch.</p>
    <div class="inning-tabs" role="tablist">`;
  for (let i = 1; i <= N; i++) {
    const w = inningWarnings(i).length;
    html += `<button class="${i === n ? 'on' : ''} ${w && i !== n ? 'has-warn' : ''}" data-act="inning" data-v="${i}">${i}</button>`;
  }
  html += `</div>`;
  const warns = inningWarnings(n);
  if (warns.length) html += `<div class="notice ${warns.some(w => w.includes('both') || w.includes('out today') || w.includes('not in this game')) ? 'bad' : 'warn'}"><strong>Inning ${n}:</strong><ul>${warns.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>`;

  // Count assignments in this inning for duplicate highlighting
  const tally = {};
  for (const k of positions()) if (d[k]) tally[d[k]] = (tally[d[k]] || 0) + 1;

  html += `<div class="pos-grid">`;
  for (const k of positions()) {
    const cur = d[k] || '';
    html += `<div class="pos-row"><div class="pos-tag">${k}</div>
      <select data-change="setPos" data-pos="${k}" class="${cur && tally[cur] > 1 ? 'dup' : ''}" aria-label="Inning ${n} ${k}">
        <option value="">— empty —</option>
        ${cur && !fielders.includes(cur) ? `<option value="${cur}" selected>${esc(pLabel(cur))} (${isHere(cur) ? 'EH' : 'OUT today'})</option>` : ''}
        ${fielders.map(id => {
          const p = player(id);
          const taken = positions().map(pk => [pk, d[pk]]).find(([pk, pid]) => pid === id && pk !== k);
          const fit = canPlay(p, k) ? ' ★' : '';
          return `<option value="${id}" ${id === cur ? 'selected' : ''}>${esc(pLabel(id))}${fit}${isOut(id, n) ? ' (not in this game)' : ''}${taken ? ' (at ' + taken[0] + ')' : ''}</option>`;
        }).join('')}
      </select></div>`;
  }
  html += `</div>`;
  const used = new Set(assigned(d));
  const bench = order.filter(id => !used.has(id) && !isOut(id, n));
  html += `<p class="bench"><strong>Sitting inning ${n}:</strong> ${bench.length ? bench.map(id => esc(pName(id)) + (isEH(player(id)) ? ' (EH)' : '')).join(', ') : 'nobody'}</p>
    <p class="small muted">★ = player listed that position.</p>
    <div class="btn-row">
      <button class="btn" data-act="autofill">✨ Fill empty spots</button>
      <button class="btn" data-act="copyNext" ${n >= N ? 'disabled' : ''}>Copy to inning ${n + 1}</button>
      <button class="btn" data-act="copyRest" ${n >= N ? 'disabled' : ''}>Copy to all later innings</button>
      <button class="btn danger" data-act="clearInning">Clear inning ${n}</button>
    </div>`;

  const counts = fieldCounts();
  html += `<h2>Innings in the field</h2><div class="card"><div class="chips">`;
  for (const id of order) {
    const p = player(id);
    if (isEH(p)) continue;
    const c = counts[id] || 0;
    html += `<span class="chip" style="cursor:default;${c === 0 ? 'border-color:var(--bad)' : ''}">${esc(firstName(p.id))}: ${c}</span>`;
  }
  html += `</div></div>
    <h2>Field view — inning ${n}</h2><div class="card">${fieldSVG(d, n)}</div>`;
  return html;
}
function viewSaved() {
  let html = `<p class="muted">Save this lineup to reuse it, like "Doubleheader game 1".</p>
    <button class="btn primary block" data-act="saveLineup">💾 Save current lineup</button>`;
  if (!S.saved.length) return html + `<div class="empty"><p>No saved lineups yet.</p></div>`;
  html += '<ul class="plist" style="margin-top:12px">';
  for (const s of S.saved) {
    html += `<li><div class="grow"><div class="pname">${esc(s.name)}</div>
      <div class="pmeta">${esc(new Date(s.date).toLocaleDateString())} · ${s.order.length} hitters</div></div>
      <button class="btn" data-act="loadLineup" data-id="${s.id}">Load</button>
      <button class="btn icon danger" data-act="deleteLineup" data-id="${s.id}" aria-label="Delete ${esc(s.name)}">🗑</button></li>`;
  }
  return html + '</ul>';
}

// Field diagram
const FIELD_XY = {
  P: [200, 238], C: [200, 352], '1B': [298, 250], '2B': [258, 186], '3B': [102, 250], SS: [142, 186],
  LF: [70, 118], LCF: [152, 68], CF: [200, 60], RCF: [248, 68], RF: [330, 118], SF: [200, 140],
};
function fieldSVG(d, n) {
  const tag = (k) => {
    const [x, y] = FIELD_XY[k];
    const out = d[k] && isOut(d[k], n);
    const name = d[k] ? firstName(d[k]) : '';
    const short = name.length > 10 ? name.slice(0, 9) + '…' : name;
    const w = Math.max(54, Math.min(92, 18 + (short || k).length * 12));
    return `<g><title>${esc(d[k] ? pName(d[k]) : k)}</title><rect x="${x - w / 2}" y="${y - 22}" width="${w}" height="44" rx="9" fill="${out ? 'var(--bad-bg)' : d[k] ? 'var(--surface)' : 'var(--surface-2)'}" stroke="${out ? 'var(--bad)' : 'var(--ink)'}" stroke-width="${out ? 4 : 2}"/>
      <text x="${x}" y="${y - 6}" text-anchor="middle" font-size="13" font-weight="800" fill="var(--ink-2)">${k}${out ? ' · OUT' : ''}</text>
      <text x="${x}" y="${y + 13}" text-anchor="middle" font-size="17" font-weight="900" fill="var(--ink)"${[...short].reduce((n, c) => n + (/[MW@]/i.test(c) ? 17 : 11), 0) > w - 10 ? ` textLength="${w - 10}" lengthAdjust="spacingAndGlyphs"` : ''}>${esc(short || '—')}</text></g>`;
  };
  return `<div class="field-wrap"><svg viewBox="20 34 360 344" role="img" aria-label="Defensive positions">
    <path d="M200 330 L30 160 Q200 -20 370 160 Z" fill="#2f7d47" opacity=".25"/>
    <path d="M200 330 L282 248 L200 166 L118 248 Z" fill="#b5895a" opacity=".45" stroke="var(--ink)" stroke-width="2"/>
    <rect x="193" y="323" width="14" height="14" fill="#fff" stroke="var(--ink)" stroke-width="2" transform="rotate(45 200 330)"/>
    ${positions().map(tag).join('')}
  </svg></div>`;
}

// ----- Game -----
const weBat = g => g.home ? g.half % 2 === 1 : g.half % 2 === 0;
const inningOf = g => Math.floor(g.half / 2) + 1;
function halfName(g) { return g.half % 2 === 0 ? 'Top' : 'Bottom'; }
// Rules belong to each game (League or Tournament). Games started before this existed use the old settings.
function leagueLimits() {
  const { innings, runLimit, openLast, hrLimit } = S.settings;
  return { runLimit, openFrom: openLast ? innings : 0, hrLimit };
}

function rulesOf(g) {
  return g?.rules || { type: 'tournament', ...leagueLimits(), timeMin: 0, timeMode: 'open' };
}
// An inning is open when the rule says so, or when the scorekeeper made it open (time limit, ruling).
function isOpenInning(g, n = inningOf(g)) {
  const R = rulesOf(g);
  return !!((g.openOnly || []).includes(n) || (g.openNow && n >= g.openNow) || (R.openFrom && n >= R.openFrom));
}
function limitFor(g, n = inningOf(g)) {
  const R = rulesOf(g);
  if (!R.runLimit || isOpenInning(g, n)) return 0;
  return R.runLimit;
}
// ----- Equalizer: one run at the start of each inning, 2 to 6 (5 runs) or 1 to 7 (7 runs). Not in the inning run limit. -----
const eqDue = (R, n) => !!R.eqTeam && (R.eqRuns === 7 ? n <= 7 : R.eqRuns === 5 && n >= 2 && n <= 6);
const eqOn = (g, n) => !!(g.eqIn && g.eqIn[n]);
const eqCount = g => Object.values(g.eqIn || {}).filter(Boolean).length;
function setEq(g, n, on) {
  if (eqOn(g, n) === !!on) return;
  g.eqIn = { ...g.eqIn, [n]: on ? 1 : 0 };
  g[rulesOf(g).eqTeam] += on ? 1 : -1;
}
function giveEq(g) {
  const R = rulesOf(g);
  if (g.half % 2 || !eqDue(R, inningOf(g))) return false;
  const n = inningOf(g);
  if (eqOn(g, n)) return false;
  setEq(g, n, 1);
  return true;
}
const noPlay = (g, h) => !(g.played || {})[h] && !g.halfRuns[h] && !g.themHalfRuns[h] && ![...(g.ab || []), ...(g.oppAb || [])].some(a => a.half === h);
const halfUntouched = g => !g.outs && noPlay(g, g.half);
const eqInDoubt = g => Object.keys(g.eqIn || {}).map(Number).filter(n => eqOn(g, n) && !(g.outs && n === inningOf(g)) && noPlay(g, (n - 1) * 2) && noPlay(g, n * 2 - 1));
function mercyNote(g) {
  const R = rulesOf(g), done = g.half / 2, fresh = eqOn(g, inningOf(g)) ? 1 : 0; // the inning about to start doesn't count yet
  const diff = Math.abs(g.us - g.them - (R.eqTeam === 'us' ? fresh : -fresh));
  if (!R.rating || g.half % 2 || done < 4 || !halfUntouched(g)) return '';
  const need = done >= 5 ? 15 : R.rating === 'Major Plus' && R.age !== '75' ? 22 : 20;
  return diff >= need ? `Mercy rule: ahead by ${diff} after ${done} innings (${need} ends it).` : '';
}
// ----- Game clock (kept outside the game so Undo never rewinds it) -----
function clockElapsed(c) { return (c.paused ? c.pausedAt : Date.now()) - c.start - c.pausedMs; }
function clockLeft() { const c = S.clock; return c ? c.limitMs - clockElapsed(c) : null; }
function fmtClock(ms) { const neg = ms < 0; const t = Math.floor(Math.abs(ms) / 1000); return (neg ? '+' : '') + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }
function startClock(mins) { S.clock = { start: Date.now(), limitMs: mins * 60000, paused: false, pausedAt: 0, pausedMs: 0, warned: mins <= 5, alerted: false }; save(); }
const clockClass = left => 'clockbar ' + (left <= 0 ? 'bad' : left <= 300000 ? 'warn' : '');
function timeUpModal() {
  const g = S.game; if (!g || g.ended) return;
  const R = rulesOf(g), n = inningOf(g);
  const noNew = R.timeMode === 'noNew';
  openModal(`<h2 style="margin-top:0">⏱ Time is up</h2>
    <p>${noNew ? 'Your rule: no new inning after time. Finish this inning.' : 'Your rule: the next inning is open (no run limit).'}</p>
    <p class="small muted">This is a reminder only. You decide.</p>
    <div style="display:grid;gap:8px;margin-top:10px">
      ${noNew ? '' : `<button class="btn primary big" data-act="openFromNext">Next inning is open (inning ${n + 1} on)</button>`}
      <button class="btn big" data-act="openFromThis">This inning is open (inning ${n} on)</button>
      <button class="btn big" data-act="closeModal">Dismiss</button></div>`);
}
setInterval(() => {
  const g = S.game, c = S.clock;
  if (!g || g.ended || !c) return;
  const left = c.limitMs - clockElapsed(c);
  const el = document.getElementById('clockVal');
  if (el) { el.textContent = fmtClock(left); el.parentElement.className = clockClass(left); }
  if (c.paused) return;
  if (!c.warned && left <= 300000) { c.warned = true; save(); const m = Math.ceil(left / 60000); if (left > 0) toast(`${m} minute${m === 1 ? '' : 's'} left on the clock.`); }
  if (!c.alerted && left <= 0 && $('#modal').hidden) { // wait if the coach is in the middle of something
    c.alerted = true; save(); timeUpModal();
  }
}, 1000);
// ----- Hit locations (spray chart) -----
const SPRAY_BG = `<path d="M200 330 L30 160 Q200 -20 370 160 Z" fill="#2f7d47" opacity=".25"/>
  <path d="M200 330 L282 248 L200 166 L118 248 Z" fill="#b5895a" opacity=".45" stroke="var(--ink)" stroke-width="2"/>
  <rect x="193" y="323" width="14" height="14" fill="#fff" stroke="var(--ink)" stroke-width="2" transform="rotate(45 200 330)"/>`;
function sprayChart(logs, pending, tappable, older) {
  const dot = (a, extra) => {
    const cls = HITS.includes(a.res) ? 'hit' : (['BB', 'FC', 'ROE'].includes(a.res) ? 'oth' : 'out');
    return `<circle cx="${a.loc.x}" cy="${a.loc.y}" r="9" class="dot ${cls}${extra}"><title>${a.res}</title></circle>`;
  };
  const dots = (older || []).filter(a => a.loc).map(a => dot(a, ' old')).join('') + logs.filter(a => a.loc).map(a => dot(a, '')).join('');
  const pend = pending ? `<circle cx="${pending.x}" cy="${pending.y}" r="12" class="dot pend"/>` : '';
  return `<div class="spray"><svg viewBox="0 0 400 360" ${tappable ? 'data-act="spray" style="cursor:crosshair" ' : ''}role="img" aria-label="Where the ball was hit">${SPRAY_BG}${dots}${pend}</svg>
    <div class="spray-key small muted"><span class="dot-key hit"></span>hit <span class="dot-key out"></span>out <span class="dot-key oth"></span>other${older && older.some(a => a.loc) ? ' &middot; faded = earlier games' : ''}</div></div>`;
}
// Where this opposing batter hit in earlier games against the same team (matched by his name, or jersey number if no name).
function scoutLogs(g, id) {
  const k = oppTeamKey(g.opponent); if (!k) return [];
  const e = (g.oppLineup || [])[+String(id).slice(1) - 1] || {};
  const nm = (e.name || '').trim().toLowerCase(), num = (e.num || '').trim();
  if (!nm && !num) return [];
  const out = [];
  S.history.forEach(h => {
    if (oppTeamKey(h.opponent) !== k) return;
    (h.oppAb || []).forEach(a => {
      if (!a.loc) return;
      const he = a.who || (h.oppLineup || [])[+String(a.pid).slice(1) - 1] || {};
      const hn = (he.name || '').trim().toLowerCase(), hnum = (he.num || '').trim();
      if (nm && num && hnum && hnum !== num) return; // same name, different player
      if ((nm && hn === nm) || (!nm && num && hnum === num)) out.push(a);
    });
  });
  return out;
}
const oppSize = g => Math.min(14, Math.max(1, g.oppSize || 11));
const oppIds = g => Array.from({ length: oppSize(g) }, (_, i) => 'o' + (i + 1));
// Their lineup: g.oppLineup[i] = { num, name } for batting spot i+1 (both optional).
const oppTeamKey = name => String(name || '').trim().toLowerCase();
function savedOpponent(name) {
  const key = oppTeamKey(name);
  return Object.hasOwn(S.oppTeams, key) ? S.oppTeams[key] : null;
}
const defaultOppSize = team => Math.min(14, Math.max(1, team?.size || team?.lineup.length || 11));
// Plays by a batter who has since been replaced get their own line: spot ~ number ~ name
// The other team: batting order, score and where they hit. No player stats.
// Each play keeps who = { num, name } as it was typed when they batted, so later lineup changes can't move it.
const whoLabel = a => { const n = String(a.pid).slice(1), { num, name } = a.who; return !name && !num ? `Their spot ${n}` : `${name || 'Spot ' + n}${num ? ' #' + num : ''}`; };
// Could these be the same person? Names and numbers must not clash, and at least one has to match.
function couldBe(a, b) {
  if (a.num && b.num && a.num !== b.num) return false;
  if (a.name && b.name && !sameText(a.name, b.name)) return false;
  return !!(a.name && b.name) || !!(a.num && b.num);
}
// This game's plays by the batter now in spot i: made in this spot, or in another one when the match is clear
function playsBy(g, i) {
  const e = oppEntry(g.oppLineup, i), blank = !e.num && !e.name;
  const twin = Array.from({ length: oppSize(g) }, (_, j) => j).some(j => j !== i && e.name && sameText(oppEntry(g.oppLineup, j).name, e.name));
  return (g.oppAb || []).filter(a => a.pid === 'o' + (i + 1) ? (blank ? !a.who.num && !a.who.name : couldBe(a.who, e))
    : couldBe(a.who, e) && ((e.num && e.num === a.who.num) || !twin));
}
function oppLabel(g, id) {
  const i = +String(id).slice(1) - 1;
  const e = (g.oppLineup || [])[i] || {};
  const nm = (e.name || '').trim(), num = (e.num || '').trim();
  if (!nm && !num) return `Their spot ${i + 1}`;
  return `${nm || 'Spot ' + (i + 1)}${num ? ' #' + num : ''}`;
}
const oppName = id => 'Their spot ' + String(id).slice(1);
function oppLineupModal() {
  const g = S.game, n = oppSize(g);
  const rows = Array.from({ length: n }, (_, i) => {
    const e = (g.oppLineup || [])[i] || {};
    return `<div class="ol-row"><strong>${i + 1}</strong>
      <input type="text" id="olNum${i}" inputmode="numeric" maxlength="3" placeholder="#" value="${esc(e.num || '')}" aria-label="Spot ${i + 1} jersey number" data-autofocus="no">
      <input type="text" id="olName${i}" maxlength="40" placeholder="Name (optional)" value="${esc(e.name || '')}" aria-label="Spot ${i + 1} name" data-autofocus="no" autocomplete="off"></div>`;
  }).join('');
  openModal(`<h2 style="margin-top:0">${esc(g.opponent || 'Their')} lineup</h2>
    <p class="small muted">Batting order, top to bottom. Names and numbers are optional. ${g.opponent ? 'It is saved on this phone so it is ready next time you play them.' : 'Type the opponent name when you start a game and the lineup is saved for next time.'}</p>
    ${rows}
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-act="closeModal">Cancel</button>
    <button class="btn primary" data-act="saveOppLineup">Save lineup</button></div>`);
}
function resultPanel(g, side) {
  const mine = side === 'us';
  const sel = g.rbiSel || 0;
  const order = g.order.filter(id => player(id));
  const spot = ((g.oppIdx || 0) % oppSize(g)) + 1;
  const nextOpp = k => oppLabel(g, 'o' + ((((g.oppIdx || 0) + k) % oppSize(g)) + 1));
  const who = mine ? pName(order[g.batterIdx % order.length]) : oppLabel(g, 'o' + spot);
  const logs = (mine ? g.ab : g.oppAb) || [];
  const curId = 'o' + spot;
  const curLogs = mine ? [] : playsBy(g, spot - 1);
  const scout = mine ? [] : scoutLogs(g, curId);
  const vs = +ui.viewOpp || 0;
  const scoutBox = mine || !vs || vs === spot ? '' : `<div style="margin-top:10px"><div class="small muted" style="font-weight:800">Scouting: ${esc(oppLabel(g, 'o' + vs))}</div>${sprayChart(playsBy(g, vs - 1), null, false, scoutLogs(g, 'o' + vs))}</div>`;
  const pickOpp = mine ? '' : `<div class="row" style="margin-top:8px;gap:8px;align-items:center;flex-wrap:wrap"><label class="small muted" for="viewOpp" style="font-weight:800">Look at another batter:</label>
      <select id="viewOpp" data-change="viewOpp"><option value="0">—</option>${oppIds(g).map((id, i) => `<option value="${i + 1}" ${vs === i + 1 ? 'selected' : ''}>${esc(oppLabel(g, id))}</option>`).join('')}</select></div>`;
  return `<div class="card" style="margin-top:12px"><div class="small muted" style="font-weight:800;text-transform:uppercase">${mine ? `What did ${esc(who)} do?` : `${esc(g.opponent || 'Their')} at bat (spot ${spot}): <span class="js-who">${esc(who)}</span>`}</div>
    ${mine ? '' : `${oppSize(g) > 1 ? `<p class="small muted" style="margin:4px 0 0">On deck: <strong>${esc(nextOpp(1))}</strong> &middot; In the hole: <strong>${esc(nextOpp(2))}</strong></p>` : ''}
      <div class="row" style="gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap"><span class="small muted" style="font-weight:800">Batter:</span>
      <input type="text" id="curNum" data-change="curOpp" inputmode="numeric" maxlength="3" placeholder="#" value="${esc(((g.oppLineup || [])[spot - 1] || {}).num || '')}" aria-label="Batter jersey number" style="width:64px" autocomplete="off">
      <input type="text" id="curName" maxlength="40" data-change="curOpp" placeholder="Name (optional)" value="${esc(((g.oppLineup || [])[spot - 1] || {}).name || '')}" aria-label="Batter name" style="flex:1;min-width:120px" autocomplete="off"></div>
      <div class="row" style="gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap"><button class="btn" data-act="oppLineup">📋 Their lineup</button><span class="small muted" style="font-weight:800">Spots:</span>
      <button class="btn icon" data-act="oppSpots" data-d="-1" aria-label="Fewer spots">−</button><strong>${oppSize(g)}</strong>
      <button class="btn icon" data-act="oppSpots" data-d="1" aria-label="More spots">＋</button></div>`}
    ${mine ? '' : `<p class="small muted" style="margin:8px 0 4px"><strong>1.</strong> Tap where <span class="js-who">${esc(who)}</span> hit it (optional)${g.loc ? ' — <button class="btn small" data-act="clearLoc">clear spot</button>' : ''}</p>
    ${sprayChart(curLogs, g.loc, true, scout)}
    ${scout.some(a => a.loc) ? `<p class="small muted" style="margin:4px 0 0;text-align:center">Faded dots: where ${esc(who)} hit in earlier games vs ${esc(g.opponent)}.</p>` : ''}
    ${pickOpp}${scoutBox}
`}
    ${!mine ? '' : `<div class="row" style="margin-top:10px;gap:8px;align-items:center;flex-wrap:wrap"><span class="small muted" style="font-weight:800">1. RBI (stats only):</span>
      <div class="chips">${[0, 1, 2, 3, 4].map(n => `<button type="button" class="chip ${sel === n ? 'on' : ''}" data-act="rbiPick" data-v="${n}">${n}</button>`).join('')}</div></div>`}
    <p class="small muted" style="margin:8px 0 0;font-weight:800">2. Tap the result</p>
    <div class="res-grid">${['1B', '2B', '3B', 'HR'].map(r => `<button class="btn big res hit" data-act="result" data-v="${r}">${r}</button>`).join('')}</div>
    <div class="res-grid three">${['BB', 'K', 'OUT'].map(r => `<button class="btn big res" data-act="result" data-v="${r}">${r}</button>`).join('')}</div>
    <div class="res-grid">${[['FC', 'Fielder\'s choice'], ['SAC', 'Sacrifice'], ['ROE', 'Reached on error'], ['DP', 'Double play']].map(([r, t]) => `<button class="btn res" data-act="result" data-v="${r}" title="${t}" aria-label="${t}">${r}</button>`).join('')}</div>
    <button class="btn block" style="margin-top:10px" data-act="undo" ${undoStack.length ? '' : 'disabled'}>↩ Undo</button>
    <p class="small muted" style="margin:8px 0 0">Tapping a result records it and moves to the next batter. Strikeouts, outs and sacrifices add an out; DP adds two. Use ＋ on the scoreboard for runs.</p></div>`;
}
// Scoring past the third out, past the run limit, or for the team in the field asks first.
function scoreHalf(g, who, d) {
  const runs = who === 'us' ? g.halfRuns : g.themHalfRuns;
  if ((who === 'us') === weBat(g)) { if (d > 0) return g.half; }
  else if (d > 0 ? g.half === 0 : runs[g.half + 1]) return g.half + 1; // hasn't batted yet, so it goes on their first turn
  let half = (who === 'us') === weBat(g) ? g.half : g.half - 1; // the team in the field last batted one half ago
  if (d < 0) while (half >= 0 && !runs[half]) half -= 2;
  return half;
}
function scoreQuestion(g, who, d) {
  const us = who === 'us', name = us ? (S.settings.teamName || 'Us') : (g.opponent || 'Them');
  const half = scoreHalf(g, who, d), inn = Math.floor(half / 2) + 1;
  if (d < 0) return half === g.half ? '' : half < 0 ? `Take a run away from ${name}?` : `Take a run away from ${name} in inning ${inn}?`;
  if (us !== weBat(g)) return half > g.half ? `${name} hasn't batted yet. Add a run to their first inning?` : `${name} is in the field. Add a run for them in inning ${inn}?`;
  if (g.outs >= 3) return 'There are already 3 outs. Add a run anyway?';
  const lim = limitFor(g), runs = (us ? g.halfRuns : g.themHalfRuns)[g.half] || 0;
  return lim && runs >= lim ? `The run limit is ${lim}. Add another run anyway?` : '';
}
const oppHrs = g => (g.oppAb || []).filter(a => a.res === 'HR' || a.over).length;
const resText = a => a.over ? 'OUT (home run over the limit)' : a.res;
function hrIsOut(g, side) {
  const R = rulesOf(g), hit = side === 'us' ? g.hr : oppHrs(g);
  return !!(R.rating && R.hrLimit && hit >= R.hrLimit);
}
function fixRunsModal(who) {
  const g = S.game, R = rulesOf(g), runs = who === 'us' ? g.halfRuns : g.themHalfRuns;
  const nameOf = w => esc(w === 'us' ? S.settings.teamName || 'Us' : g.opponent || 'Them');
  const row = (label, val, data, canAdd) => `<div class="fix-row"><span>${label}</span>
    <button class="btn" ${data} data-d="-1" ${val > 0 ? '' : 'disabled'} aria-label="Take a run off ${label}">−</button><strong>${val}</strong>
    <button class="btn" ${data} data-d="1" ${canAdd ? '' : 'disabled'} aria-label="Add a run to ${label}">＋</button></div>`;
  let rows = '';
  for (let n = 1; n <= inningOf(g) + 1; n++) {
    const h = (n - 1) * 2 + ((who === 'us') === !!g.home ? 1 : 0);
    if (h <= g.half || runs[h]) rows += row('Inning ' + n, runs[h] || 0, `data-act="fixRun" data-who="${who}" data-h="${h}"`, true);
  }
  if (R.eqTeam === who && R.eqRuns) {
    const due = Array.from({ length: inningOf(g) }, (_, i) => i + 1).filter(n => eqDue(R, n));
    rows += `<h3 style="margin:14px 0 4px">Equalizer runs</h3>${due.length ? `<p class="small muted" style="margin:0 0 6px">Tap an inning to turn its run on or off.</p><div class="eq-row">${due.map(n =>
      `<button class="btn ${eqOn(g, n) ? 'primary' : ''}" data-act="fixEq" data-n="${n}" aria-pressed="${eqOn(g, n)}" aria-label="Equalizer run, inning ${n}">${n}${eqOn(g, n) ? ' ✓' : ''}</button>`).join('')}</div>`
      : '<p class="small muted" style="margin:0">None yet.</p>'}`;
  }
  const top = ($('#modal .modal-card') || {}).scrollTop || 0;
  openModal(`<h2 style="margin-top:0">Fix runs by inning</h2>
    <div class="seg">${['us', 'them'].map(w => `<button class="${w === who ? 'on' : ''}" data-act="fixRuns" data-who="${w}">${nameOf(w)}: ${g[w]}</button>`).join('')}</div>
    ${rows || '<p>They haven\'t batted yet.</p>'}
    <button class="btn primary big block" style="margin-top:12px" data-act="closeModal">Done</button>`);
  $('#modal .modal-card').scrollTop = top;
}
const runsThisHalf = g => (weBat(g) ? g.halfRuns : g.themHalfRuns)[g.half] || 0;
function recordAb(g, side, res) {
  if (limitFor(g) && runsThisHalf(g) >= limitFor(g)) g.capPlay = g.half;
  const mine = side === 'us';
  // SSUSA: a home run over the limit is a dead-ball out, but it still counts in the home run total
  const over = res === 'HR' && hrIsOut(g, side);
  if (over) { res = 'OUT'; g.rbiSel = 0; if (mine) g.hr++; }
  let pid;
  if (mine) {
    if (!g.order.length) return;
    g.ab = g.ab || [];
    pid = g.order[g.batterIdx % g.order.length];
  } else {
    g.oppAb = g.oppAb || [];
    pid = 'o' + (((g.oppIdx || 0) % oppSize(g)) + 1);
  }
  (mine ? g.ab : g.oppAb).push({ pid, res, rbi: g.rbiSel || 0, inning: inningOf(g), half: g.half, loc: mine ? null : g.loc || null, ...(over ? { over } : {}), ...(mine ? {} : { who: oppEntry(g.oppLineup, pid.slice(1) - 1) }) });
  g.rbiSel = 0; g.loc = null;
  if (['K', 'OUT', 'SAC'].includes(res)) g.outs = Math.min(3, g.outs + 1);
  if (res === 'DP') g.outs = Math.min(3, g.outs + 2);
  if (mine) {
    if (res === 'HR') g.hr++;
    g.batterIdx = (g.batterIdx + 1) % g.order.length;
  } else {
    g.oppIdx = ((g.oppIdx || 0) + 1) % oppSize(g);
  }
}

// ----- Stats -----
const HITS = ['1B', '2B', '3B', 'HR'];
function tally(logs) {
  const m = {};
  for (const a of logs) {
    const id = a.pid, t = m[id] || (m[id] = { PA: 0, AB: 0, H: 0, '2B': 0, '3B': 0, HR: 0, BB: 0, K: 0, RBI: 0, TB: 0 });
    t.PA++;
    if (a.res === 'BB') t.BB++;
    else if (a.res !== 'SAC') {
      t.AB++;
      if (HITS.includes(a.res)) { t.H++; t.TB += HITS.indexOf(a.res) + 1; if (a.res !== '1B') t[a.res]++; }
      if (a.res === 'K') t.K++;
    }
    t.RBI += a.rbi || 0;
  }
  return m;
}
const rate = (n, d) => d ? (n / d).toFixed(3).replace(/^0/, '') : '---';
function statsTable(m, nameOf, sortIds) {
  let ids = Object.keys(m);
  if (sortIds) ids.sort((a, b) => (sortIds.indexOf(a) + 1 || 999) - (sortIds.indexOf(b) + 1 || 999));
  else ids.sort((a, b) => m[b].AB - m[a].AB);
  if (!ids.length) return '';
  return `<div class="stats-wrap"><table class="stats"><thead><tr><th>Player</th><th>AB</th><th>H</th><th>2B</th><th>3B</th><th>HR</th><th>RBI</th><th>BB</th><th>K</th><th>AVG</th></tr></thead><tbody>${ids.map(id => {
    const t = m[id];
    return `<tr><td>${esc(nameOf(id))}</td><td>${t.AB}</td><td>${t.H}</td><td>${t['2B']}</td><td>${t['3B']}</td><td>${t.HR}</td><td>${t.RBI}</td><td>${t.BB}</td><td>${t.K}</td><td>${rate(t.H, t.AB)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function seasonLogs() { return S.history.flatMap(h => h.ab || []); }
function histName(id) {
  if (player(id)) return pName(id);
  for (const h of [S.game, ...S.history]) if (h && h.names && h.names[id]) return h.names[id];
  return '—';
}

function viewGame() {
  const g = S.game;
  if (!g || g.ended) return viewGameStart();
  const batting = weBat(g);
  const team = S.settings.teamName || 'Us';
  const order = g.order.filter(id => player(id));
  const runsHalf = (batting ? g.halfRuns[g.half] : g.themHalfRuns[g.half]) || 0;
  const lim = limitFor(g);
  const R = rulesOf(g);
  const hrLim = R.hrLimit;

  let html = `<div class="scoreboard">
    <div class="sb-team"><div class="lbl">${esc(g.home ? g.opponent || 'Them' : team)}</div>
      <div class="runs">${g.home ? g.them : g.us}</div>
      <div class="adj"><button data-act="score" data-who="${g.home ? 'them' : 'us'}" data-d="-1" aria-label="Minus run">−</button><button data-act="score" data-who="${g.home ? 'them' : 'us'}" data-d="1" aria-label="Add run">＋</button></div></div>
    <div class="sb-mid"><div class="half">${halfName(g)}</div><div class="inn">${inningOf(g)}</div><div class="half">${batting ? 'We bat' : 'In field'}</div></div>
    <div class="sb-team"><div class="lbl">${esc(g.home ? team : g.opponent || 'Them')}</div>
      <div class="runs">${g.home ? g.us : g.them}</div>
      <div class="adj"><button data-act="score" data-who="${g.home ? 'us' : 'them'}" data-d="-1" aria-label="Minus run">−</button><button data-act="score" data-who="${g.home ? 'us' : 'them'}" data-d="1" aria-label="Add run">＋</button></div></div>
  </div>`;

  const limCls = lim && runsHalf >= lim ? 'bad' : (lim && runsHalf >= lim - 1 ? 'warn' : '');
  const hrCls = hrLim && g.hr >= hrLim ? 'bad' : (hrLim && g.hr >= hrLim - 1 ? 'warn' : '');
  html += `<div class="status-strip">
    <div class="stat" data-act="outs" style="cursor:pointer"><div class="lbl">Outs</div>
      <div class="outs-dots">${[0, 1, 2].map(i => `<span class="${i < g.outs ? 'on' : ''}"></span>`).join('')}</div>
      <div class="small muted">tap</div></div>
    <div class="stat ${limCls}"><div class="lbl">${batting ? 'Our' : 'Their'} runs this half</div><div class="val">${runsHalf}${lim ? '/' + lim : ''}</div></div>
    <div class="stat ${hrCls}" data-act="hr" style="cursor:pointer"><div class="lbl">Our HRs</div><div class="val">${g.hr}${hrLim ? '/' + hrLim : ''}</div><div class="small muted">tap to fix</div></div>
  </div>`;
  if (lim && runsHalf >= lim) html += `<div class="notice bad">Run limit reached (${lim}). Side is retired.</div>`;
  else if (!lim && R.runLimit && isOpenInning(g)) html += `<div class="notice good">Open inning — no run limit.</div>`;
  if (R.eqTeam) html += `<div class="small muted" style="margin:6px 2px">Equalizer for ${esc(R.eqTeam === 'us' ? team : g.opponent || 'Them')}: ${[R.eqRuns ? `${eqCount(g)} of ${R.eqRuns} runs so far` : '', R.eqField ? '11th fielder' : ''].filter(Boolean).join(', ')}</div>`;
  html += `<div class="quick"><button class="btn" data-act="undo" ${undoStack.length ? '' : 'disabled'}>↩ Undo</button>
    ${S.clock ? '' : '<button class="btn" data-act="clockStart">⏱ Clock</button>'}
    ${lim ? '<button class="btn" data-act="openNow" title="No run limit this inning">Open this inning</button>' : ''}</div>`;
  { const c = S.clock;
    if (c) { const left = clockLeft(); html += `<div class="${clockClass(left)}"><span>⏱ Time left</span><strong id="clockVal">${fmtClock(left)}</strong><button class="btn" data-act="clockToggle">${c.paused ? '▶ Resume' : '⏸ Pause'}</button></div>`; } }
  if (hrLim && g.hr >= hrLim) html += `<div class="notice bad">HR limit reached (${hrLim}). ${R.rating ? 'The next one is an out.' : 'Check your league rule for the next one.'}</div>`;
  if (!batting && R.rating && hrIsOut(g, 'opp')) html += `<div class="notice bad">Their HRs: ${oppHrs(g)}/${hrLim}. The next one is an out.</div>`;
  if (mercyNote(g)) html += `<div class="notice warn">${mercyNote(g)}</div>`;
  if (g.outs >= 3) html += `<div class="notice warn">3 outs.<button class="btn primary big block" style="margin-top:8px" data-act="endHalf">End half-inning</button></div>`;

  if (!batting) html += resultPanel(g, 'opp');
  if (!order.length) {
    html += `<div class="notice bad">No hitters in this game. Use Lineup changes to add players.</div>`;
  } else {
    const up = (k) => order[(g.batterIdx + k) % order.length];
    const slots = batting ? ['Up now', 'On deck', 'In the hole'] : ['Leads off next', 'Then', 'Then'];
    html += `<div class="hitters">`;
    for (let k = 0; k < Math.min(3, order.length); k++) {
      const id = up(k), p = player(id);
      html += `<div class="hitter ${k === 0 ? 'up' : ''}"><div class="slot">${slots[k]}</div>
        <div class="who">${p.num !== '' && p.num != null ? `<span class="n">#${esc(p.num)}</span>` : ''}${esc(p.name)}</div>
        ${p.needsCR ? '<span class="tag">CR ready</span>' : ''}</div>`;
      if (batting && k === 0) html += `</div>${resultPanel(g, 'us')}<div class="hitters">`;
    }
    html += `</div>`;
  }

  html += `<div class="big-actions">
    <button class="btn primary big wide" data-act="nextBatter" ${batting && !order.length ? 'disabled' : ''}>${batting ? 'Skip batter' : 'Skip their batter'} ▶</button>
    <button class="btn big wide" data-act="endHalf">End half-inning</button>
    <button class="btn big" data-act="courtesy">🏃 Courtesy runner</button>
    <button class="btn big" data-act="subs">🔁 Lineup changes</button>
    <button class="btn big wide" data-act="fixRuns">✏️ Fix runs in any inning</button>
  </div>`;

  if (!batting) {
    const n = Math.min(inningOf(g), S.settings.innings);
    const d = S.lineup.defense[n] || {}, outs = positions().filter(k => d[k] && isOut(d[k], n));
    html += `<h2>Defense — inning ${n}</h2>${outs.length ? `<div class="notice bad">Not in the game now: ${esc(outs.map(k => `${pName(d[k])} (${k})`).join(', '))}. Tap <strong>Edit defense</strong>.</div>` : ''}<div class="card">${fieldSVG(d, n)}
      <button class="btn block" data-act="goto" data-tab="lineup" data-sub="defense" data-inn="${n}">Edit defense</button></div>`;
  } else {
    html += `<h2>Batting order</h2><div class="card"><ol style="margin:0;padding-left:28px">${order.map((id, i) =>
      `<li style="padding:4px 0;${i === g.batterIdx ? 'font-weight:900' : ''}">${esc(pLabel(id))}${i === g.batterIdx ? ' ◀' : ''}</li>`).join('')}</ol></div>`;
  }

  if ((g.ab || []).length) {
    html += `<h2>Our stats</h2><div class="card">${statsTable(tally(g.ab), histName, g.order)}
      <h2>Our play log</h2><ul class="log">${g.ab.slice().reverse().slice(0, ui.allPlays ? undefined : 8).map(a => `<li>Inn ${a.inning}: <strong>${esc(histName(a.pid))}</strong> — ${resText(a)}${a.rbi ? ' (' + a.rbi + ' RBI)' : ''}</li>`).join('')}</ul>${g.ab.length > 8 ? `<button class="btn block" style="margin-top:10px" data-act="allPlays">${ui.allPlays ? 'Show the last 8' : `Show all ${g.ab.length} plays`}</button>` : ''}</div>`;
  }
  if ((g.oppAb || []).length) {
    html += `<h2>Where they hit</h2><div class="card">${sprayChart(g.oppAb, null, false)}
      <h2>Their play log</h2><ul class="log">${g.oppAb.slice().reverse().slice(0, ui.allPlays ? undefined : 8).map(a => `<li>Inn ${a.inning}: <strong>${esc(whoLabel(a))}</strong> — ${resText(a)}${a.rbi ? ' (' + a.rbi + ' RBI)' : ''}</li>`).join('')}</ul>${g.oppAb.length > 8 ? `<button class="btn block" style="margin-top:10px" data-act="allPlays">${ui.allPlays ? 'Show the last 8' : `Show all ${g.oppAb.length} plays`}</button>` : ''}</div>`;
  }
  if (g.cr.length) {
    html += `<h2>Courtesy runners</h2><div class="card"><ul class="log">${g.cr.slice().reverse().map(c =>
      `<li>Inn ${c.inning}: <strong>${esc(pName(c.runner))}</strong> ran for ${esc(pName(c.for))}</li>`).join('')}</ul></div>`;
  }
  html += `<div style="margin-top:20px"><button class="btn danger block" data-act="endGame">End game</button></div>`;
  return html;
}
function viewGameStart() {
  const order = activeOrder();
  const gf = Object.assign({ opp: '', n: '', home: false, type: 'league' }, ui.gForm || {});
  const T = Object.assign({ ...leagueLimits(), timeMin: 0, timeMode: 'open' }, S.lastRules || {}, gf.rules || {});
  const runsOnly = S.settings.defense === '11' || (gf.type === 'tournament' && T.rating && T.age === '40');
  if (T.eqTeam && runsOnly && T.eqField) { T.eqField = false; T.eqRuns = 5; if (gf.rules) Object.assign(gf.rules, { eqField: false, eqRuns: 5 }); }
  const eqKinds = runsOnly ? { r5: '5 runs (innings 2 to 6)', r7: '7 runs (innings 1 to 7)' }
    : { r5: '5 runs (innings 2 to 6)', f: '11th fielder', r5f: '5 runs and 11th fielder' };
  const eqKind = (T.eqRuns ? 'r' + T.eqRuns : '') + (T.eqField ? 'f' : '');
  let html = `<h1>Game day</h1>`;
  if (!S.players.length) return html + `<div class="card empty"><div class="big">🏟️</div><p>Add your roster first.</p>
    <button class="btn primary" data-act="goto" data-tab="roster">Go to Roster</button></div>`;
  const g = S.game;
  if (g && g.ended) {
    const res = g.us > g.them ? 'Win' : g.us < g.them ? 'Loss' : 'Tie';
    html += `<div class="card"><h2 style="margin-top:0">Final: ${esc(S.settings.teamName || 'Us')} ${g.us}, ${esc(g.opponent || 'Them')} ${g.them} — ${res}</h2>
      <p class="muted">${g.cr.length} courtesy runner(s) used · ${g.hr} HR</p>
      ${(g.ab || []).length ? `<h2>Our box score</h2>${statsTable(tally(g.ab), histName, g.order)}` : ''}
      ${(g.oppAb || []).length ? `<h2>Where they hit</h2>${sprayChart(g.oppAb, null, false)}` : ''}
      ${S.history[0] && S.history[0].date === g.date ? '<button class="btn block" style="margin-top:12px" data-act="reopenGame">✏️ Reopen this game to fix it</button>' : ''}</div>`;
  }
  html += `<div class="card"><h2 style="margin-top:0">Start a new game</h2>
    <p class="muted">${order.length} hitters here today. The batting order and defense come from the Lineup tab.</p>
    <label class="field" for="gOpp">Opponent</label>
    <input type="text" id="gOpp" maxlength="40" placeholder="optional" autocomplete="off" data-autofocus="no" value="${esc(gf.opp)}">
    <label class="field" for="gOppN">Their batters in the lineup (1–14, blank uses the suggested count)</label>
    <input type="number" id="gOppN" min="1" max="14" value="${esc(gf.n)}" placeholder="${defaultOppSize(savedOpponent(gf.opp))}" inputmode="numeric" data-autofocus="no">
    <label class="field">We are</label>
    <div class="seg" id="gHome">
      <button class="${gf.home ? '' : 'on'}" data-act="segPick" data-v="away">Visitors (bat first)</button>
      <button class="${gf.home ? 'on' : ''}" data-act="segPick" data-v="home">Home (bat second)</button>
    </div>
    <label class="field">Game type</label>
    <div class="seg" id="gType">
      <button class="${gf.type === 'league' ? 'on' : ''}" data-act="gType" data-v="league">League</button>
      <button class="${gf.type === 'tournament' ? 'on' : ''}" data-act="gType" data-v="tournament">Tournament / custom</button>
    </div>
    ${gf.type === 'tournament' ? `
      ${(S.presets || []).length ? `<label class="field" for="gPreset">Saved rules</label><select id="gPreset" data-change="gPreset"><option value="">Pick one…</option>${S.presets.map((q, i) => `<option value="${i}">${esc(q.name)}</option>`).join('')}</select>` : ''}
      <label class="field" for="gRating">SSUSA rating</label>
      <select id="gRating" data-change="gSsusa"><option value="">None, set my own limits</option>${RATINGS.map(x => `<option ${T.rating === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
      ${T.rating ? `<label class="field" for="gAge">Age group</label>
      <select id="gAge" data-change="gSsusa">${Object.keys(AGES).map(x => `<option value="${x}" ${(T.age || '50') === x ? 'selected' : ''}>${AGES[x]}</option>`).join('')}</select>
      <p class="small muted">If the teams have different ratings, pick the lower one. The boxes below are filled in for you. A home run over the limit counts as an out.</p>` : ''}
      <label class="field" for="gRun">Run limit per inning (0 = none)</label>
      <input type="number" id="gRun" min="0" max="30" value="${T.runLimit}" inputmode="numeric" data-autofocus="no">
      <label class="field" for="gOpen">Open inning starts at inning (0 = none)</label>
      <input type="number" id="gOpen" min="0" max="12" value="${T.openFrom}" inputmode="numeric" data-autofocus="no">
      <label class="field" for="gHr">Home run limit per game (0 = none)</label>
      <input type="number" id="gHr" min="0" max="30" value="${T.hrLimit}" inputmode="numeric" data-autofocus="no">` : `<p class="small muted">League games use the run limit, open inning and home run limit from More.</p>`}
    <label class="field" for="gEq">Equalizer</label>
    <select id="gEq" data-change="gEq"><option value="">None</option><option value="us" ${T.eqTeam === 'us' ? 'selected' : ''}>We get it</option><option value="them" ${T.eqTeam === 'them' ? 'selected' : ''}>They get it</option></select>
    ${T.eqTeam ? `<label class="field" for="gEqKind">What the equalizer is</label>
    <select id="gEqKind" data-change="gEq">${Object.entries(eqKinds).map(([k, t]) => `<option value="${k}" ${eqKind === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <p class="small muted">The team that gets it is the visitor. Runs go on the score by themselves, one each inning, and don't count toward the run limit.</p>` : ''}
    <label class="field" for="gTime">Time limit in minutes (0 = no clock)</label>
    <input type="number" id="gTime" min="0" max="240" value="${T.timeMin}" inputmode="numeric" data-autofocus="no">
    <label class="field" for="gTMode">When time runs out</label>
    <select id="gTMode"><option value="open" ${T.timeMode === 'open' ? 'selected' : ''}>Next inning is open</option><option value="noNew" ${T.timeMode === 'noNew' ? 'selected' : ''}>No new inning, finish this one</option></select>
    ${gf.type === 'tournament' ? `<div style="margin-top:10px"><button class="btn" data-act="savePreset">💾 Save these rules as a preset</button></div>` : ''}
    <div style="margin-top:16px"><button class="btn primary big" data-act="startGame" ${order.length ? '' : 'disabled'}>▶ Start game</button></div>
  </div>`;
  const sl = seasonLogs();
  if (sl.length) {
    html += `<h2>Season stats</h2><div class="card">${statsTable(tally(sl), histName)}
      <p class="small muted" style="margin:8px 0 0">${S.history.filter(h => (h.ab || []).length).length} game(s) with scored at-bats. Stats stay on this phone — use More → Save backup file to keep a copy.</p></div>`;
  }
  if (S.history.length) {
    html += `<h2>Recent games</h2><div class="card"><ul class="log">${S.history.slice(0, ui.allGames ? undefined : 10).map((h, i) =>
      `<li class="game-row"><span>${esc(new Date(h.date).toLocaleDateString())} — vs ${esc(h.opponent || 'Them')}: <strong>${h.us}–${h.them}</strong></span>
        <button class="btn small danger" data-act="deleteGame" data-i="${i}" aria-label="Delete this game">Delete</button></li>`).join('')}</ul>
      ${S.history.length > 10 && !ui.allGames ? `<button class="btn block" style="margin-top:10px" data-act="showAllGames">Show all ${S.history.length} games</button>` : ''}</div>`;
  }
  return html;
}

// ----- More -----
function viewMore() {
  const s = S.settings;
  return `<h1>More</h1>
  <div class="card">
    <h2 style="margin-top:0">Team</h2>
    <label class="field" for="sTeam">Team name</label>
    <input type="text" id="sTeam" maxlength="40" data-change="setting" data-k="teamName" value="${esc(s.teamName)}" placeholder="e.g. MD Classics">
  </div>

  <div class="card">
    <h2 style="margin-top:0">Defaults for new games</h2>
    <p class="small muted">League games use these settings. Choose Tournament / custom on Game day to use different limits.</p>
    <label class="field" for="sInn">Innings per game</label>
    <input type="number" id="sInn" min="1" max="12" data-change="setting" data-k="innings" data-num="1" value="${s.innings}">
    <label class="field">Fielders</label>
    <div class="seg">
      <button class="${s.defense === '4of' ? 'on' : ''}" data-act="setDefense" data-v="4of">4 outfielders</button>
      <button class="${s.defense === 'sf' ? 'on' : ''}" data-act="setDefense" data-v="sf">Short fielder</button>
      <button class="${s.defense === '11' ? 'on' : ''}" data-act="setDefense" data-v="11">11 fielders</button>
    </div>
    <p class="small muted">4 outfielders and Short fielder are 10 players. SSUSA uses 11 for men 65 to 80 and women 50 to 70.</p>
    <label class="field" for="sRun">Run limit per inning (0 = none)</label>
    <input type="number" id="sRun" min="0" max="30" data-change="setting" data-k="runLimit" data-num="1" value="${s.runLimit}">
    <label class="check"><input type="checkbox" data-change="setting" data-k="openLast" data-bool="1" ${s.openLast ? 'checked' : ''}> Last inning is open (no run limit)</label>
    <label class="field" for="sHr">Home run limit per game (0 = none)</label>
    <input type="number" id="sHr" min="0" max="30" data-change="setting" data-k="hrLimit" data-num="1" value="${s.hrLimit}">
    <label class="field" for="sCr">Courtesy runs per runner per game (0 = no limit)</label>
    <input type="number" id="sCr" min="0" max="30" data-change="setting" data-k="crMax" data-num="1" value="${s.crMax}">
  </div>

  <div class="card">
    <h2 style="margin-top:0">Display</h2>
    <label class="field">Text size</label>
    <div class="seg">
      ${['normal', 'large', 'xl'].map(z => `<button class="${s.size === z ? 'on' : ''}" data-act="setSize" data-v="${z}">${z === 'xl' ? 'Extra large' : z[0].toUpperCase() + z.slice(1)}</button>`).join('')}
    </div>
    <label class="field">Colors</label>
    <div class="seg">
      <button class="${s.theme !== 'dark' ? 'on' : ''}" data-act="setTheme" data-v="light">☀️ Sunlight</button>
      <button class="${s.theme === 'dark' ? 'on' : ''}" data-act="setTheme" data-v="dark">🌙 Night game</button>
    </div>
  </div>

  <div class="card">
    <h2 style="margin-top:0">Share &amp; print</h2>
    <div class="btn-row">
      <button class="btn" data-act="shareImage">📤 Send lineup card</button>
      <button class="btn" data-act="printLineup">🖨️ Lineup card</button>
      <button class="btn" data-act="printBench">🖨️ Bench card</button>
    </div>
    <p class="small muted">Print opens your phone's print screen. Choose "Save as PDF" to keep a copy.</p>
  </div>

  <div class="card">
    <h2 style="margin-top:0">Backup</h2>
    <p class="small muted">Everything is saved on this phone only. Save a backup file before switching phones or clearing your browser.</p>
    <div class="btn-row">
      <button class="btn" data-act="exportData">⬇️ Save backup file</button>
      <button class="btn" data-act="importData">⬆️ Restore from file</button>
    </div>
    <input type="file" id="importFile" accept="application/json,.json" hidden>
  </div>

  <div class="card">
    <h2 style="margin-top:0">Unlock <span class="ok-badge">Unlocked</span></h2>
    <p>Thanks for testing The Dugout! Code: <strong>${esc(S.license.code)}</strong></p>
    <a class="btn primary block" href="../../dugout-feedback.html" target="_blank" rel="noopener">Send beta feedback</a>
  </div>

  <div class="card">
    <h2 style="margin-top:0">Put it on your home screen</h2>
    <p><strong>iPhone:</strong> in Safari, tap the Share button, then <em>Add to Home Screen</em>.</p>
    <p><strong>Android:</strong> in Chrome, tap the ⋮ menu, then <em>Add to Home screen</em> or <em>Install app</em>.</p>
    <p class="small muted">After that it opens like an app and works at the field with no signal.</p>
  </div>

  <div class="card">
    <h2 style="margin-top:0">Start over</h2>
    <button class="btn danger" data-act="resetAll">Erase everything on this phone</button>
  </div>
  <p class="small muted center">The Dugout · Stage 1</p>`;
}

// ---------- Game actions ----------
function snapshot() { undoStack.push(JSON.stringify({ game: S.game, team: savedOpponent(S.game.opponent) })); if (undoStack.length > 40) undoStack.shift(); }
// Older saves can hold a live batting order with a deleted player in it. Drop them so the board and the book agree.
function dropMissingHitters() {
  const g = S.game;
  if (!g || g.ended) return;
  for (let i = g.order.length - 1; i >= 0; i--) if (!player(g.order[i])) removeHitter(g, i);
}
function removeHitter(g, i) {
  if (i === g.batterIdx && weBat(g)) g.rbiSel = 0;
  g.order.splice(i, 1);
  if (i < g.batterIdx) g.batterIdx--;
  if (g.batterIdx >= g.order.length) g.batterIdx = 0;
}
// Undo can bring back anyone who was in this game, so look there too.
const inLiveGame = id => !!S.game && !S.game.ended && [JSON.stringify(S.game), ...undoStack].some(s => s.includes(`"${id}"`));
function gameAct(fn) { snapshot(); fn(S.game); save(); render(); }

// Save whatever is typed in the "Batter: # / name" boxes onto the current opponent spot.
function applyCurOpp(done) {
  const g = S.game, nEl = $('#curNum'), nmEl = $('#curName');
  if (!g || weBat(g) || !nEl || !nmEl) { done(); return; }
  const i = (g.oppIdx || 0) % oppSize(g), next = (g.oppLineup || []).slice();
  while (next.length <= i) next.push({ num: '', name: '' });
  next[i] = { num: nEl.value.trim(), name: nmEl.value.trim() };
  setOppLineup(next, done);
}
function showCurOpp() {
  const g = S.game, id = 'o' + ((g.oppIdx || 0) % oppSize(g) + 1), svg = $('.spray svg[data-act]');
  document.querySelectorAll('.js-who').forEach(el => { el.textContent = oppLabel(g, id); });
  if (!svg) return;
  const t = document.createElement('div');
  t.innerHTML = sprayChart(playsBy(g, id.slice(1) - 1), g.loc, true, scoutLogs(g, id));
  svg.innerHTML = t.querySelector('svg').innerHTML;
}
const oppEntry = (list, i) => { const e = (list || [])[i] || {}; return { num: (e.num || '').trim(), name: (e.name || '').trim() }; };
// Change their lineup as one Undo step. If somebody already batted under the old name since it was put there,
// ask whether this is a new batter (those hits keep the old name) or a fix (only those hits get the new name).
// Each lineup entry remembers how many plays there were when it was typed (since), so earlier hits never change.
function setOppLineup(next, done) {
  const g = S.game, plays = g.oppAb || [], total = Math.max(next.length, (g.oppLineup || []).length);
  const was = Array.from({ length: total }, (_, i) => oppEntry(g.oppLineup, i)), now = Array.from({ length: total }, (_, i) => oppEntry(next, i));
  const since = i => ((g.oppLineup || [])[i] || {}).since || 0;
  const spots = now.map((e, i) => i).filter(i => now[i].num !== was[i].num || now[i].name !== was[i].name);
  if (!spots.length) { done(); return; }
  const recent = i => plays.filter((p, k) => p.pid === 'o' + (i + 1) && k >= since(i));
  const fix = new Set(), toAsk = [];
  for (const i of spots) {
    const a = was[i], b = now[i];
    if (!a.name && (!a.num || a.num === b.num)) fix.add(i); // filling in a blank
    else if (a.name && sameText(a.name, b.name) && !(a.num && b.num && a.num !== b.num)) fix.add(i);
    else if (recent(i).length) toAsk.push(i);
  }
  const apply = () => {
    snapshot();
    const renamed = [...fix].map(i => [i, recent(i)]);
    for (const [i, list] of renamed) for (const p of list) p.who = { ...now[i] };
    g.oppLineup = now.map((e, i) => ({ ...e, since: spots.includes(i) && !fix.has(i) ? plays.length : since(i) }));
    rememberOppTeam(g); save();
    document.querySelectorAll('[data-act="undo"]').forEach(u => { u.disabled = false; });
    if (toAsk.length) render(); else showCurOpp();
    done();
  };
  const show = e => esc([e.name, e.num && '#' + e.num].filter(Boolean).join(' ') || 'blank');
  const step = k => {
    if (k === toAsk.length) { apply(); return; }
    const i = toAsk[k];
    openModal(`${toAsk.length > 1 ? `<p class="small muted">Change ${k + 1} of ${toAsk.length}, spot ${i + 1}</p>` : ''}<h2>${show(was[i])} is now ${show(now[i])}</h2>
      <p>Is this a new batter, or are you fixing a mistake?</p>
      <div style="display:grid;gap:8px;margin-top:10px">
        <button class="btn primary big" id="oppNew">New batter (old hits stay with the old name)</button>
        <button class="btn big" id="oppFix">Just fixing the name</button>
        <button class="btn big" data-act="closeModal">Cancel</button></div>`);
    ui.redrawOnClose = true;
    const answer = fixing => { if (fixing) fix.add(i); ui.redrawOnClose = false; closeModal(); step(k + 1); };
    $('#oppNew').onclick = () => answer(false);
    $('#oppFix').onclick = () => answer(true);
  };
  step(0);
}
function rememberOppTeam(g) {
  const k = oppTeamKey(g.opponent);
  // All blank is only worth remembering when it clears names saved before
  if (!k || !(g.oppLineup || []).length || (!savedOpponent(g.opponent) && !g.oppLineup.some(e => e && (e.name || e.num)))) return;
  S.oppTeams = S.oppTeams || {};
  S.oppTeams[k] = { lineup: Array.from(g.oppLineup, e => ({ num: (e && e.num) || '', name: (e && e.name) || '' })), size: oppSize(g), name: g.opponent };
}
function readGForm() {
  const v = id => { const el = document.getElementById(id); return el ? el.value : undefined; };
  const f = ui.gForm = ui.gForm || {};
  if (document.getElementById('gOpp')) { f.opp = v('gOpp'); f.n = v('gOppN'); f.home = !!document.querySelector('#gHome button[data-v="home"].on'); }
  const r = f.rules = Object.assign({}, f.rules);
  if (document.getElementById('gTime')) { r.timeMin = Math.max(0, Math.round(+v('gTime') || 0)); r.timeMode = v('gTMode') || 'open'; }
  if (document.getElementById('gRun')) { r.runLimit = Math.max(0, Math.round(+v('gRun') || 0)); r.openFrom = Math.max(0, Math.round(+v('gOpen') || 0)); r.hrLimit = Math.max(0, Math.round(+v('gHr') || 0)); }
  if (document.getElementById('gRating')) { r.rating = v('gRating'); r.age = v('gAge') || r.age || '50'; }
  if (document.getElementById('gEq')) {
    const kind = v('gEqKind') || 'r5';
    r.eqTeam = v('gEq'); r.eqRuns = r.eqTeam ? +(kind.match(/\d/) || [0])[0] : 0; r.eqField = !!r.eqTeam && kind.includes('f');
  }
  return f;
}
function startGame() {
  if (!unlocked()) return;
  const begin = () => {
    const f = readGForm();
    const opp = f.opp || '';
    const home = !!f.home;
    const savedTeam = savedOpponent(opp);
    const fr = f.rules || {};
    const rules = f.type === 'tournament'
      ? { type: 'tournament', runLimit: fr.runLimit || 0, openFrom: fr.openFrom || 0, hrLimit: fr.hrLimit || 0, rating: fr.rating || '', age: fr.age || '50', timeMin: fr.timeMin || 0, timeMode: fr.timeMode || 'open' }
      : { type: 'league', ...leagueLimits(), rating: '', timeMin: fr.timeMin || 0, timeMode: fr.timeMode || 'open' };
    Object.assign(rules, { eqTeam: fr.eqTeam || '', eqRuns: fr.eqRuns || 0, eqField: !!fr.eqField });
    S.game = {
      id: uid(), opponent: opp.trim(), home, date: Date.now(), rules, openNow: 0,
      half: 0, us: 0, them: 0, outs: 0, batterIdx: 0,
      order: activeOrder().slice(), halfRuns: {}, themHalfRuns: {}, hr: 0, cr: [], ended: false, ab: [], rbiSel: 0,
      oppAb: [], oppIdx: 0, loc: null, oppLineup: savedTeam ? savedTeam.lineup.map(b => ({ ...b })) : [],
      oppSize: f.n ? Math.min(14, Math.max(1, Math.round(+f.n))) : defaultOppSize(savedTeam),
    };
    giveEq(S.game);
    if (rules.type === 'tournament') S.lastRules = { ...rules, ...NO_EQ };
    ui.gForm = { type: rules.type, rules: { ...rules, ...NO_EQ } }; ui.viewOpp = 0;
    S.clock = null; if (rules.timeMin > 0) startClock(rules.timeMin);
    S.gamesStarted++;
    undoStack = [];
    save(); render(); window.scrollTo(0, 0);
  };
  // Warn about unfinished defense, but don't block
  const N = S.settings.innings, absent = {};
  let set = 0, bad = 0;
  for (let n = 1; n <= N; n++) {
    const ids = assigned(S.lineup.defense[n] || {});
    if (ids.length) set++;
    if (inningWarnings(n).length) bad++;
    for (const id of new Set(ids)) if (!isHere(id)) (absent[id] = absent[id] || []).push(n);
  }
  const gone = Object.keys(absent);
  if (!set) confirmBox('Defense isn\'t set for any inning yet. Start anyway?', 'Start game', begin);
  else if (gone.length) confirmBox(`${gone.map(id => `${pName(id)} is marked out but still on defense (inning ${absent[id].join(', ')})`).join('. ')}. Start anyway?`, 'Start game', begin);
  else if (bad === N) confirmBox('Every inning has an open or doubled-up spot on defense. Start anyway?', 'Start game', begin);
  else begin();
}
function courtesyModal() {
  const g = S.game;
  const order = g.order.filter(id => player(id));
  if (!order.length) return;
  const justBatted = order[(g.batterIdx - 1 + order.length) % order.length];
  const nextUp = new Set([0, 1, 2].map(k => order[(g.batterIdx + k) % order.length]));
  const uses = {};
  for (const c of g.cr) uses[c.runner] = (uses[c.runner] || 0) + 1;
  const max = S.settings.crMax;
  const candidates = order.slice().sort((a, b) => (nextUp.has(a) - nextUp.has(b)) || ((uses[a] || 0) - (uses[b] || 0)));
  openModal(`<h2>Courtesy runner</h2>
    <label class="field" for="crFor">Running for</label>
    <select id="crFor" data-autofocus="no">${order.map(id => `<option value="${id}" ${id === justBatted ? 'selected' : ''}>${esc(pLabel(id))}</option>`).join('')}</select>
    <label class="field">Runner</label>
    <p class="small muted">Players due up in the next 3 are listed last. Check your league's courtesy runner rule.</p>
    <ul class="plist">${candidates.map(id => {
      const u = uses[id] || 0;
      const atMax = max && u >= max;
      return `<li><div class="grow"><div class="pname">${esc(pLabel(id))}</div>
        <div class="pmeta">${u} run(s) this game${nextUp.has(id) ? ' · due up soon' : ''}${atMax ? ' · at limit' : ''}</div></div>
        <button class="btn ${atMax || nextUp.has(id) ? '' : 'primary'}" data-act="pickRunner" data-id="${id}" ${atMax ? 'disabled' : ''}>Runs</button></li>`;
    }).join('')}</ul>
    <button class="btn block" data-act="closeModal">Cancel</button>`);
}
function subsModal() {
  const g = S.game;
  const inGame = g.order.filter(id => player(id));
  const notIn = S.players.filter(p => !inGame.includes(p.id));
  openModal(`<h2>Lineup changes</h2>
    <p class="small muted">Take someone out (injury, left early) or add a late arrival to the end of the order.</p>
    <h3>In the batting order</h3>
    <ul class="plist">${inGame.map((id, i) => `<li><div class="order-num">${i + 1}</div><div class="grow pname">${esc(pLabel(id))}</div>
      <button class="btn danger" data-act="subOut" data-id="${id}">Take out</button></li>`).join('')}</ul>
    ${notIn.length ? `<h3>Not in the order</h3><ul class="plist">${notIn.map(p => `<li><div class="grow pname">${esc(pLabel(p.id))}</div>
      <button class="btn primary" data-act="subIn" data-id="${p.id}">Add</button></li>`).join('')}</ul>` : ''}
    <button class="btn block" data-act="closeModal">Done</button>`);
}

// ---------- Share / print ----------
function lineupRows() {
  const order = activeOrder();
  const N = S.settings.innings;
  return order.map((id, i) => {
    const pos = [];
    for (let n = 1; n <= N; n++) {
      const d = S.lineup.defense[n] || {};
      const k = Object.keys(d).find(key => d[key] === id && positions().includes(key));
      pos.push(k || '—');
    }
    return { i: i + 1, id, label: pLabel(id), pos };
  });
}
function printLineup() {
  const rows = lineupRows();
  const N = S.settings.innings;
  $('#printArea').innerHTML = `<h1>${esc(S.settings.teamName || 'Lineup')}</h1>
    <p class="sub">${esc(new Date().toLocaleDateString())}${S.game && !S.game.ended && S.game.opponent ? ' · vs ' + esc(S.game.opponent) : ''}</p>
    <table><thead><tr><th class="c">#</th><th>Player</th>${Array.from({ length: N }, (_, k) => `<th class="c">${k + 1}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr><td class="c">${r.i}</td><td>${esc(r.label)}</td>${r.pos.map(p => `<td class="c">${p}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  setTimeout(() => window.print(), 50);
}
function printBench() {
  const N = S.settings.innings;
  $('#printArea').innerHTML = `<h1>${esc(S.settings.teamName || 'Team')} — Bench card</h1>
    <p class="sub">${esc(new Date().toLocaleDateString())}</p>
    <h3>Batting order</h3>
    <table><tbody>${activeOrder().map((id, i) => `<tr><td class="c" style="width:30pt">${i + 1}</td><td>${esc(pLabel(id))}</td><td style="width:40%"></td></tr>`).join('')}</tbody></table>
    <h3>Defense by inning</h3>
    <table><thead><tr><th>Pos</th>${Array.from({ length: N }, (_, k) => `<th class="c">${k + 1}</th>`).join('')}</tr></thead>
    <tbody>${positions().map(k => `<tr><th>${k}</th>${Array.from({ length: N }, (_, n) => {
      const d = S.lineup.defense[n + 1] || {}; return `<td class="c">${d[k] ? esc(firstName(d[k])) + (isOut(d[k], n + 1) ? ' (OUT)' : '') : ''}</td>`;
    }).join('')}</tr>`).join('')}
    <tr><th>Sits</th>${Array.from({ length: N }, (_, n) => {
      const d = S.lineup.defense[n + 1] || {}; const used = new Set(assigned(d));
      return `<td class="c">${activeOrder().filter(id => !used.has(id) && !isOut(id, n + 1)).map(id => esc(firstName(id))).join(', ')}</td>`;
    }).join('')}</tr></tbody></table>`;
  setTimeout(() => window.print(), 50);
}
async function shareImage() {
  const rows = lineupRows();
  if (!rows.length) { toast('Nobody is in the lineup yet.'); return; }
  const N = S.settings.innings;
  const W = 1080, pad = 48, rowH = 64, headH = 190;
  const H = headH + rowH * (rows.length + 1) + pad * 2;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#0f3d2e'; x.fillRect(0, 0, W, 150);
  x.fillStyle = '#ffffff'; x.font = '900 54px system-ui, Arial'; x.textBaseline = 'middle';
  x.fillText(S.settings.teamName || 'Lineup', pad, 62);
  x.font = '600 30px system-ui, Arial';
  const opp = S.game && !S.game.ended && S.game.opponent ? '  ·  vs ' + S.game.opponent : '';
  x.fillText(new Date().toLocaleDateString() + opp, pad, 115);
  const nameW = 430, colW = (W - pad * 2 - 60 - nameW) / N;
  let y = headH;
  x.fillStyle = '#ebe6d8'; x.fillRect(pad, y, W - pad * 2, rowH);
  x.fillStyle = '#111'; x.font = '800 26px system-ui, Arial';
  x.fillText('#', pad + 16, y + rowH / 2); x.fillText('Player', pad + 60, y + rowH / 2);
  x.textAlign = 'center';
  for (let n = 0; n < N; n++) x.fillText(String(n + 1), pad + 60 + nameW + colW * n + colW / 2, y + rowH / 2);
  x.textAlign = 'left';
  rows.forEach((r, i) => {
    y += rowH;
    if (i % 2) { x.fillStyle = '#f6f3ea'; x.fillRect(pad, y, W - pad * 2, rowH); }
    x.fillStyle = '#111'; x.font = '900 30px system-ui, Arial';
    x.fillText(String(r.i), pad + 14, y + rowH / 2);
    x.font = '700 30px system-ui, Arial';
    let label = r.label; while (x.measureText(label).width > nameW - 10 && label.length > 3) label = label.slice(0, -2) + '…';
    x.fillText(label, pad + 60, y + rowH / 2);
    x.textAlign = 'center'; x.font = '700 24px system-ui, Arial';
    r.pos.forEach((p, n) => { x.fillStyle = p === '—' ? '#999' : '#111'; x.fillText(p, pad + 60 + nameW + colW * n + colW / 2, y + rowH / 2); });
    x.textAlign = 'left';
  });
  x.strokeStyle = '#c9c2ae'; x.lineWidth = 2; x.strokeRect(pad, headH, W - pad * 2, rowH * (rows.length + 1));
  x.fillStyle = '#777'; x.font = '600 20px system-ui, Arial';
  x.fillText('Made with The Dugout', pad, H - pad / 2);

  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  const file = new File([blob], 'lineup.png', { type: 'image/png' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: (S.settings.teamName || 'Team') + ' lineup' });
      return;
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'lineup.png';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Lineup card saved as an image.');
}

// ---------- Actions ----------
const actions = {
  closeModal,
  goto(el) {
    ui.tab = el.dataset.tab;
    if (el.dataset.sub) ui.lineupTab = el.dataset.sub;
    if (el.dataset.inn) ui.inning = +el.dataset.inn;
    closeModal(); render(); window.scrollTo(0, 0);
  },
  // Roster
  addPlayer() { openModal(playerForm()); },
  editPlayer(el) { openModal(playerForm(player(el.dataset.id))); },
  chip(el) { el.classList.toggle('on'); },
  savePlayer(el) {
    const name = $('#fName').value.trim();
    if (!name) { toast('Enter a name.'); $('#fName').focus(); return; }
    const data = {
      name, num: $('#fNum').value.trim(),
      pos: [...document.querySelectorAll('#fPos .chip.on')].map(c => c.dataset.v),
      note: $('#fNote').value.trim(), needsCR: $('#fCR').checked,
    };
    const id = el.dataset.id;
    const twin = S.players.find(q => q.id !== id && sameText(q.name, name) && String(q.num ?? '').trim() === data.num);
    if (twin && el.dataset.warned !== name + data.num) {
      el.dataset.warned = name + data.num;
      toast(`You already have ${name} ${data.num ? `#${data.num}` : 'with no number'}. Change the number, or tap Save again.`);
      $('#fNum').focus(); return;
    }
    if (id) Object.assign(player(id), data);
    else { const p = { id: uid(), ...data }; S.players.push(p); S.here[p.id] = true; }
    syncOrder(); save(); closeModal(); render();
    if (!id) toast(`${name} added.`);
  },
  deletePlayer(el) {
    const p = player(el.dataset.id);
    if (inLiveGame(p.id)) {
      openModal(`<h2>${esc(p.name)} is in this game</h2>
        <p>To take them out of the batting order, use <strong>Lineup changes</strong> on the Game tab. You can delete them after the game ends.</p>
        <button class="btn primary block" data-act="closeModal">OK</button>`);
      return;
    }
    confirmBox(`Delete ${p.name}?`, 'Delete', () => {
      S.players = S.players.filter(x => x.id !== p.id);
      delete S.here[p.id];
      syncOrder(); cleanDefense(); save(); render();
    }, true);
  },
  toggleHere(el) { const id = el.dataset.id; S.here[id] = !isHere(id); save(); render(); },
  allHere() { for (const p of S.players) S.here[p.id] = true; save(); render(); },
  // Lineup
  lineupTab(el) { ui.lineupTab = el.dataset.v; render(); },
  moveUp(el) { moveInOrder(el.dataset.id, -1); },
  moveDown(el) { moveInOrder(el.dataset.id, 1); },
  inning(el) { ui.inning = +el.dataset.v; render(); },
  autofill() {
    autofillInning(ui.inning); save(); render();
    const open = positions().filter(k => !inningDef(ui.inning)[k]);
    toast(open.length ? `Not enough fielders. Still open: ${open.join(', ')}` : `Inning ${ui.inning} filled.`);
  },
  copyNext() {
    const n = ui.inning;
    copyDefense(n, [n + 1], () => { ui.inning = n + 1; toast(`Copied to inning ${n + 1}.`); });
  },
  copyRest() {
    const n = ui.inning, to = [];
    for (let i = n + 1; i <= S.settings.innings; i++) to.push(i);
    copyDefense(n, to, () => toast('Copied to all later innings.'));
  },
  clearInning() { confirmBox(`Clear inning ${ui.inning}?`, 'Clear', () => { S.lineup.defense[ui.inning] = {}; save(); render(); }, true); },
  saveLineup() {
    openModal(`<h2>Save lineup</h2><label class="field" for="slName">Name</label>
      <input type="text" id="slName" placeholder="e.g. Saturday game 1" autocomplete="off">
      <div class="btn-row" style="margin-top:16px"><button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" data-act="saveLineupGo">Save</button></div>`);
  },
  saveLineupGo() {
    const name = $('#slName').value.trim() || `Lineup ${S.saved.length + 1}`;
    const defense = JSON.parse(JSON.stringify(S.lineup.defense));
    if (eqFielder() && S.settings.defense === 'sf') for (const d of Object.values(defense)) if (d.CF && d.LCF === d.CF) delete d.LCF;
    S.saved.unshift({ id: uid(), name, date: Date.now(), order: activeOrder(), defense });
    save(); closeModal(); render(); toast('Lineup saved.');
  },
  loadLineup(el) {
    const s = S.saved.find(x => x.id === el.dataset.id);
    const thisGame = S.regular && S.game && !S.game.ended;
    confirmBox(thisGame ? `Load the defense from "${s.name}" for this game? Your regular lineup won't change.` : `Load "${s.name}"? This replaces the current lineup.`, 'Load', () => {
      if (thisGame) {
        S.lineup.defense = JSON.parse(JSON.stringify(s.defense)); seatEq();
        cleanDefense(); save(); ui.lineupTab = 'defense'; render(); toast('Loaded for this game.');
        return;
      }
      const rest = S.lineup.order.filter(id => !s.order.includes(id));
      S.lineup.order = s.order.filter(id => player(id)).concat(rest);
      S.lineup.defense = JSON.parse(JSON.stringify(s.defense));
      if (S.regular) { S.regular.defense = JSON.parse(JSON.stringify(s.defense)); seatEq(); }
      cleanDefense(); save(); ui.lineupTab = 'order'; render(); toast('Lineup loaded.');
    });
  },
  deleteLineup(el) {
    const s = S.saved.find(x => x.id === el.dataset.id);
    confirmBox(`Delete "${s.name}"?`, 'Delete', () => { S.saved = S.saved.filter(x => x.id !== s.id); save(); render(); }, true);
  },
  shareImage() { shareImage(); },
  printLineup() { printLineup(); },
  printBench() { printBench(); },
  // Game
  gType(el) { readGForm().type = el.dataset.v; render(); },
  savePreset() {
    readGForm();
    openModal(`<h2>Save these rules</h2>
      <label class="field" for="psName">Name</label>
      <input type="text" id="psName" maxlength="40" placeholder="e.g. SSUSA 5 runs, open 7th" autocomplete="off">
      <div class="btn-row" style="margin-top:16px"><button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" data-act="savePresetGo">Save</button></div>`);
  },
  savePresetGo() {
    const name = $('#psName').value.trim(), r = (ui.gForm || {}).rules || {};
    if (!name) { toast('Enter a name.'); $('#psName').focus(); return; }
    closeModal();
    S.presets = (S.presets || []).filter(q => q.name !== name);
    S.presets.push({ name, runLimit: r.runLimit || 0, openFrom: r.openFrom || 0, hrLimit: r.hrLimit || 0, rating: r.rating || '', age: r.age || '50', timeMin: r.timeMin || 0, timeMode: r.timeMode || 'open' });
    save(); render(); toast('Saved.');
  },
  openNow() { gameAct(g => { g.openOnly = [...(g.openOnly || []), inningOf(g)]; }); toast(`Inning ${inningOf(S.game)} only is open. Undo if that was a mistake.`); },
  openFromThis() { gameAct(g => { g.openNow = inningOf(g); }); closeModal(); toast('This inning and later ones are open.'); },
  openFromNext() { gameAct(g => { g.openNow = inningOf(g) + 1; }); closeModal(); toast('The next inning will be open.'); },
  clockStart() {
    openModal(`<h2>Start the game clock</h2>
      <label class="field" for="ckMin">Time limit in minutes</label>
      <input type="number" id="ckMin" min="1" max="240" value="55" inputmode="numeric">
      <div class="btn-row" style="margin-top:16px"><button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" data-act="clockGo">Start clock</button></div>`);
  },
  clockGo() {
    const m = Math.round(+$('#ckMin').value);
    if (!m || m < 1 || m > 240) { toast('Enter 1 to 240 minutes.'); return; }
    closeModal(); startClock(m); render();
  },
  clockToggle() { const c = S.clock; if (!c) return; if (c.paused) { c.pausedMs += Date.now() - c.pausedAt; c.paused = false; } else { c.paused = true; c.pausedAt = Date.now(); } save(); render(); },
  segPick(el) { el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); },
  startGame() { startGame(); },
  rbiPick(el) { S.game.rbiSel = +el.dataset.v; save(); render(); },
  result(el) {
    const res = el.dataset.v;
    const go = () => {
      const over = res === 'HR' && hrIsOut(S.game, weBat(S.game) ? 'us' : 'opp');
      gameAct(g => recordAb(g, weBat(g) ? 'us' : 'opp', res));
      if (over) toast('Over the home run limit, so it\'s an out.');
      window.scrollTo(0, 0);
    };
    applyCurOpp(() => {
      const g = S.game, lim = limitFor(g);
      if (g.outs >= 3) confirmBox(`There are already 3 outs. Record this ${res} anyway?`, 'Record it', go);
      else if (lim && g.capPlay === g.half && runsThisHalf(g) >= lim) confirmBox(`The run limit is ${lim}, so this side is done. Record this ${res} anyway?`, 'Record it', go);
      else go();
    });
  },
  spray(el) {
    const svg = el.closest('svg') || el, r = svg.getBoundingClientRect(), e = lastClick;
    if (!e || !r.width) return;
    const x = Math.max(0, Math.min(400, Math.round((e.clientX - r.left) / r.width * 400)));
    const y = Math.max(0, Math.min(360, Math.round((e.clientY - r.top) / r.height * 360)));
    S.game.loc = { x, y }; save(); render();
  },
  clearLoc() { S.game.loc = null; save(); render(); },
  oppLineup() { oppLineupModal(); },
  saveOppLineup() {
    const g = S.game, n = oppSize(g), lineup = [];
    for (let i = 0; i < n; i++) lineup.push({ num: ($('#olNum' + i) || {}).value?.trim() || '', name: ($('#olName' + i) || {}).value?.trim() || '' });
    closeModal();
    lineup.push(...(g.oppLineup || []).slice(n)); // spots hidden by a shorter lineup are kept
    setOppLineup(lineup, () => { render(); toast('Their lineup saved.'); });
  },
  oppSpots(el) {
    const g = S.game, size = Math.min(14, Math.max(1, oppSize(g) + +el.dataset.d));
    if (size === oppSize(g)) return;
    const upDropped = (g.oppIdx || 0) >= size;
    const go = () => gameAct(x => { x.oppSize = size; if (upDropped) { x.oppIdx = 0; x.rbiSel = 0; x.loc = null; } });
    if (upDropped) confirmBox(`Spot ${g.oppIdx + 1} is up now. Remove it and go to spot 1?`, 'Remove it', go); else go();
  },
  nextBatter() {
    applyCurOpp(() => gameAct(g => {
      if (weBat(g)) { const len = g.order.length; if (len) g.batterIdx = (g.batterIdx + 1) % len; }
      else g.oppIdx = ((g.oppIdx || 0) + 1) % oppSize(g);
      g.rbiSel = 0; g.loc = null;
    }));
    window.scrollTo(0, 0);
  },
  outs() {
    if (S.game.outs < 3) { gameAct(g => { g.outs++; }); return; }
    openModal(`<h2>There are 3 outs. Change it?</h2>
      <div class="btn-row" style="margin-top:12px">${[0, 1, 2].map(n => `<button class="btn big" data-act="setOuts" data-v="${n}">${n} out${n === 1 ? '' : 's'}</button>`).join('')}</div>
      <button class="btn block" style="margin-top:12px" data-act="closeModal">Keep 3 outs</button>`);
  },
  setOuts(el) { closeModal(); gameAct(g => { g.outs = +el.dataset.v; }); },
  hr() {
    const n = S.game.hr;
    openModal(`<h2>Our home runs: ${n}</h2>
      <p class="small muted">Tapping HR for a batter already adds one. Use this only to fix the count.</p>
      <div class="btn-row" style="margin-top:12px"><button class="btn big" data-act="setHr" data-d="-1" ${n ? '' : 'disabled'}>− Take one off</button>
      <button class="btn big" data-act="setHr" data-d="1">＋ Add one</button></div>
      <button class="btn block" style="margin-top:12px" data-act="closeModal">Cancel</button>`);
  },
  setHr(el) { closeModal(); gameAct(g => { g.hr = Math.max(0, g.hr + +el.dataset.d); }); },
  fixRuns(el) { ui.fixOk = []; fixRunsModal(el.dataset.who || (weBat(S.game) ? 'us' : 'them')); },
  fixEq(el) {
    const n = +el.dataset.n;
    gameAct(g => setEq(g, n, !eqOn(g, n)));
    fixRunsModal(rulesOf(S.game).eqTeam);
  },
  fixRun(el) {
    const who = el.dataset.who, d = +el.dataset.d, h = +el.dataset.h, n = Math.floor(h / 2) + 1;
    const key = who === 'us' ? 'halfRuns' : 'themHalfRuns', had = S.game[key][h] || 0, lim = limitFor(S.game, n);
    if (d < 0 && !(S.game[who] > 0 && had > 0)) return;
    const past = h !== S.game.half, known = ui.fixOk || [];
    const go = () => { ui.fixOk = past ? [...known, h] : known; gameAct(g => { g[who] += d; g[key][h] = had + d; }); fixRunsModal(who); };
    const name = who === 'us' ? S.settings.teamName || 'Us' : S.game.opponent || 'Them';
    const check = past && !known.includes(h) ? `Change inning ${n} for ${name}? It isn't the half being played.` : '';
    const ask = d < 0 ? check : h === S.game.half && S.game.outs >= 3 ? 'There are already 3 outs. Add a run anyway?'
      : lim && had >= lim ? `The run limit is ${lim}. Add another run in inning ${n} anyway?` : check;
    if (!ask) { go(); return; }
    confirmBox(ask, d > 0 ? 'Add run' : 'Take it away', go);
    const back = $('#modalBody [data-act="closeModal"]');
    delete back.dataset.act; back.onclick = () => { ui.fixOk = known; fixRunsModal(who); };
  },
  score(el) {
    const d = +el.dataset.d, who = el.dataset.who;
    if (d < 0 && S.game[who] === 0) return;
    if (d < 0 && scoreHalf(S.game, who, d) < 0 && eqCount(S.game)) { fixRunsModal(who); return; } // only equalizer runs left to take
    const go = () => gameAct(g => {
      const runs = who === 'us' ? g.halfRuns : g.themHalfRuns;
      const half = scoreHalf(g, who, d);
      g[who] += d;
      if (half >= 0) runs[half] = Math.max(0, (runs[half] || 0) + d);
    });
    const ask = scoreQuestion(S.game, who, d);
    const other = scoreHalf(S.game, who, d) !== S.game.half
      ? `<button class="btn block" style="margin-top:10px" data-act="fixRuns" data-who="${who}">Pick a different inning</button>` : '';
    if (ask) confirmBox(ask, d > 0 ? 'Add run' : 'Take it away', go, false, other); else go();
  },
  endHalf() { let eq; gameAct(g => { if (g.outs) g.played = { ...g.played, [g.half]: 1 }; g.half++; g.outs = 0; g.rbiSel = 0; g.loc = null; eq = giveEq(g); }); window.scrollTo(0, 0); toast(`${eq ? `Equalizer: +1 for ${rulesOf(S.game).eqTeam === 'us' ? S.settings.teamName || 'us' : S.game.opponent || 'them'}. ` : ''}${halfName(S.game)} ${inningOf(S.game)} — ${weBat(S.game) ? 'we bat' : 'we\'re in the field'}`); },
  undo() {
    if (!undoStack.length) return;
    const was = JSON.parse(undoStack.pop()), key = oppTeamKey(was.game.opponent);
    S.game = upgradeGame(was.game);
    if (was.wasOut) S.here[was.wasOut] = false;
    if (was.team) S.oppTeams[key] = was.team; else delete S.oppTeams[key];
    save(); render();
  },
  courtesy() { courtesyModal(); },
  pickRunner(el) {
    const forId = $('#crFor').value, runner = el.dataset.id;
    if (forId === runner) { toast('Pick a different runner — a player can\'t run for their own spot.'); return; }
    closeModal();
    gameAct(g => { g.cr.push({ runner, for: forId, inning: inningOf(g), half: g.half }); });
    toast(`${pName(runner)} runs for ${pName(forId)}.`);
  },
  subs() { subsModal(); },
  subOut(el) {
    const id = el.dataset.id;
    gameAct(g => {
      const i = g.order.indexOf(id);
      if (i < 0) return;
      removeHitter(g, i);
    });
    subsModal();
  },
  subIn(el) {
    const id = el.dataset.id, wasOut = !isHere(id);
    snapshot();
    if (wasOut) { undoStack.push(JSON.stringify({ ...JSON.parse(undoStack.pop()), wasOut: id })); S.here[id] = true; }
    S.game.order.push(id); save(); render(); subsModal();
    if (wasOut) toast(`${pName(id)} is marked here again.`);
  },
  endGame() {
    const finish = unplayed => {
      const g = S.game;
      for (const n of unplayed) setEq(g, n, 0);
      if (unplayed.length) g.eqBack = unplayed; // for Reopen
      if (eqFielder()) g.eqDefense = JSON.parse(JSON.stringify(S.lineup.defense)); // for Reopen
      g.ended = true;
      if (S.clock) g.clock = S.clock.paused ? S.clock : { ...S.clock, paused: true, pausedAt: Date.now() };
      S.clock = null;
      const names = {}; (g.ab || []).forEach(a => { names[a.pid] = histName(a.pid); });
      S.history.unshift({ date: g.date, opponent: g.opponent, us: g.us, them: g.them, ab: g.ab || [], names, order: g.order.slice(), oppAb: g.oppAb || [], oppSize: oppSize(g), oppLineup: g.oppLineup || [] });
      g.names = names;
      rememberOppTeam(g);
      save(); render(); window.scrollTo(0, 0);
    };
    confirmBox('End this game?', 'End game', () => {
      const g = S.game;
      const doubt = eqInDoubt(g), unplayed = [];
      const name = rulesOf(g).eqTeam === 'us' ? S.settings.teamName || 'Us' : g.opponent || 'Them';
      const askInning = k => {
        if (k === doubt.length) { finish(unplayed); return; }
        const n = doubt[k];
        openModal(`<h2>Was inning ${n} played?</h2>
          <p>Nothing is recorded in it. ${esc(name)} got an equalizer run when it started.</p>
          <button class="btn primary block" id="eqNo">No, take that run off</button>
          <button class="btn block" style="margin-top:10px" id="eqYes">Yes, keep the run</button>
          <button class="btn block" style="margin-top:10px" data-act="closeModal">Cancel</button>`);
        $('#eqNo').onclick = () => { closeModal(); unplayed.push(n); askInning(k + 1); };
        $('#eqYes').onclick = () => { closeModal(); askInning(k + 1); };
      };
      askInning(0);
    });
  },
  allPlays() { ui.allPlays = !ui.allPlays; render(); },
  showAllGames() { ui.allGames = true; render(); },
  deleteGame(el) {
    const h = S.history[+el.dataset.i];
    if (!h) return;
    confirmBox(`Delete the ${new Date(h.date).toLocaleDateString()} game vs ${h.opponent || 'Them'} (${h.us}–${h.them})? Its at-bats come out of season stats. This can't be undone.`, 'Delete game', () => {
      S.history = S.history.filter(x => x !== h);
      if (S.game && S.game.ended && S.game.date === h.date) { S.game = null; undoStack = []; }
      save(); render(); toast('Game deleted.');
    }, true);
  },
  reopenGame() {
    confirmBox('Reopen this game? You can fix it, then end it again.', 'Reopen', () => {
      const g = S.game;
      if (ui.gForm && ui.gForm.rules) Object.assign(ui.gForm.rules, NO_EQ);
      syncEq();
      S.history.shift(); // it goes back in when the game is ended again
      g.ended = false;
      for (const n of g.eqBack || []) setEq(g, n, 1);
      delete g.eqBack;
      S.clock = g.clock || null; delete g.clock;
      const all = [JSON.stringify(g.order), ...undoStack.map(s => JSON.stringify(JSON.parse(s).game.order))].flatMap(s => JSON.parse(s));
      if (all.some(id => !player(id))) undoStack = []; // someone was deleted since, so Undo can't go back safely
      dropMissingHitters();
      save(); render(); window.scrollTo(0, 0);
    });
  },
  // More
  setDefense(el) { if (el.dataset.v === '11') seatCenter(); S.settings.defense = el.dataset.v; cleanDefense(); save(); render(); },
  setSize(el) { S.settings.size = el.dataset.v; save(); render(); },
  setTheme(el) { S.settings.theme = el.dataset.v; save(); render(); },
  exportData() {
    const all = { ...S, undo: undoStack };
    const blob = new Blob([JSON.stringify({ ...all, check: fnv1a(JSON.stringify(all)) }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dugout-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Backup file saved.');
  },
  importData() { $('#importFile').click(); },
  enterCode() {
    openModal(`<h2>Enter unlock code</h2>
      <label class="field" for="codeIn">Code from your purchase</label>
      <input type="text" id="codeIn" placeholder="DUG-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false">
      <div class="btn-row" style="margin-top:16px"><button class="btn" data-act="closeModal">Cancel</button>
      <button class="btn primary" data-act="checkCode">Unlock</button></div>`);
  },
  checkCode() {
    const raw = $('#codeIn').value;
    if (!validCode(raw)) { toast('That code doesn\'t look right. Check it and try again.'); return; }
    const c = normalizeCode(raw);
    S.license = { code: `DUG-${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`, unlocked: true };
    save(); closeModal(); render(); toast('Unlocked! Unlimited games.');
  },
  resetAll() {
    confirmBox('Erase all players, lineups and games on this phone? This can\'t be undone.', 'Erase everything', () => {
      const keep = S.license; const used = S.gamesStarted;
      S = freshState(); S.license = keep; S.gamesStarted = used;
      undoStack = []; save(); ui.tab = 'roster'; render();
    }, true);
  },
};
function copyDefense(from, to, done) {
  const src = inningDef(from);
  const differs = d => positions().some(k => d[k] && d[k] !== src[k]);
  const lost = to.filter(n => differs(S.lineup.defense[n] || {}));
  const go = () => { for (const n of to) S.lineup.defense[n] = { ...src }; done(); save(); render(); };
  if (!lost.length) { go(); return; }
  confirmBox(lost.length === 1 ? `Inning ${lost[0]} already has a defense. Replace it?` : `Innings ${lost.join(', ')} already have a defense. Replace them?`, 'Replace', go, true);
}
function moveInOrder(id, dir) {
  const act = activeOrder();
  const i = act.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= act.length) return;
  const other = act[j];
  const o = S.lineup.order;
  const a = o.indexOf(id), b = o.indexOf(other);
  [o[a], o[b]] = [o[b], o[a]];
  save(); render();
}

const changes = {
  curOpp() { applyCurOpp(() => {}); },
  viewOpp(el) { ui.viewOpp = +el.value || 0; render(); },
  gPreset(el) { const q = (S.presets || [])[+el.value]; if (!q) return; const f = readGForm(); f.type = 'tournament'; f.rules = { ...f.rules, runLimit: q.runLimit, openFrom: q.openFrom, hrLimit: q.hrLimit, rating: q.rating || '', age: q.age || '50', timeMin: q.timeMin, timeMode: q.timeMode }; render(); },
  gSsusa() { const f = readGForm(); if (f.rules.rating) Object.assign(f.rules, ssusaRules(f.rules.rating, f.rules.age)); render(); },
  gEq(el) {
    const f = readGForm();
    if (el.id === 'gEq' && f.rules.eqTeam) f.home = f.rules.eqTeam === 'them'; // whoever gives it is the home team
    save(); render();
  },
  setPos(el) {
    const d = inningDef(ui.inning);
    if (el.value) d[el.dataset.pos] = el.value; else delete d[el.dataset.pos];
    save(); render();
  },
  setting(el) {
    const k = el.dataset.k;
    let v = el.dataset.bool ? el.checked : el.value;
    if (el.dataset.num) { v = Math.max(0, Math.round(+v || 0)); if (k === 'innings') v = Math.min(12, Math.max(1, v)); }
    if (typeof v === 'string') v = v.trim();
    S.settings[k] = v; save(); render();
  },
};

// ---------- Wiring ----------
let lastClick = null;
document.addEventListener('click', e => {
  lastClick = e;
  const tab = e.target.closest('.tabs button');
  if (tab) { ui.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled && actions[el.dataset.act]) { e.preventDefault(); actions[el.dataset.act](el); return; }
  if (e.target.id === 'modal') closeModal();
});
document.addEventListener('input', e => {
  if (e.target.id === 'gOpp') $('#gOppN').placeholder = defaultOppSize(savedOpponent(e.target.value));
});

document.addEventListener('change', e => {
  const el = e.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el);
  if (e.target.id === 'importFile' && e.target.files[0]) {
    const f = e.target.files[0];
    f.text().then(txt => {
      let data;
      try { data = JSON.parse(txt); } catch (err) { toast('That file isn\'t a Dugout backup.'); return; }
      const next = readBackup(data);
      if (!next) { toast('That backup file is damaged or isn’t from Dugout. Nothing was changed.'); return; }
      const undo = next.undo || []; delete next.undo;
      confirmBox(`Restore ${next.players.length} players from this backup? It replaces what's on this phone.`, 'Restore', () => {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); }
        catch (err) { toast('Could not save the backup on this phone.'); return; }
        S = next;
        undoStack = undo; if (S.game && !S.game.ended) ui.tab = 'game'; ui.inning = 1; ui.viewOpp = 0; ui.gForm = null;
        dropMissingHitters(); save();
        render(); toast('Backup restored.');
      });
    });
    e.target.value = '';
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
  if (e.key === 'Enter' && !$('#modal').hidden && e.target.tagName === 'INPUT') {
    const primary = $('#modalBody .btn.primary[data-act]');
    if (primary) { e.preventDefault(); primary.click(); }
  }
});

// Open on the Game tab if a game is in progress
if (S.game && !S.game.ended) ui.tab = 'game';
dropMissingHitters();
render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
