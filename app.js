import { Chess } from './lib/chess.js';

// ---------- Einstellungen & Speicher ----------
const LS_SETTINGS = 'rochade.settings';
const LS_GAME = 'rochade.game';

const DEFAULT_SETTINGS = { hintColor: 'w', human: 'on', thinkMs: '1500', markFrom: 'off', hintStyle: 'coords' };
const settings = { ...DEFAULT_SETTINGS, ...readJSON(LS_SETTINGS, {}) };

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveSettings() { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); }

// ---------- Spielzustand ----------
let game = new Chess();
let orientation = 'w';
let names = { w: 'Weiß', b: 'Schwarz' };
let log = [];            // pro Halbzug: { color, san, uci, hint, peeked }
let selected = null;
let hint = null;         // { fen, move, from, to }
let holding = false;
const peekedFens = new Set();

function saveGame() {
  const moves = game.history({ verbose: true }).map(m => ({ from: m.from, to: m.to, promotion: m.promotion }));
  localStorage.setItem(LS_GAME, JSON.stringify({ moves, orientation, names, log, peeked: [...peekedFens] }));
}

function loadGame() {
  const saved = readJSON(LS_GAME, null);
  if (!saved) return;
  try {
    for (const m of saved.moves || []) game.move(m);
    orientation = saved.orientation === 'b' ? 'b' : 'w';
    names = { ...names, ...(saved.names || {}) };
    log = Array.isArray(saved.log) ? saved.log.slice(0, game.history().length) : [];
    (saved.peeked || []).forEach(f => peekedFens.add(f));
  } catch {
    game = new Chess();
    log = [];
  }
}

// ---------- Figuren-Sprite ----------
async function loadSprite() {
  const res = await fetch('pieces.svg');
  document.getElementById('sprite').innerHTML = await res.text();
}

function pieceSvg(color, type, cls = 'piece') {
  return `<svg class="${cls}" viewBox="0 0 40 40"><use href="#${color}${type}"></use></svg>`;
}

// ---------- Engine (Stockfish 19 lite, lokal im Browser) ----------
class Engine {
  constructor(path) {
    this.ready = false;
    this.busy = false;
    this.pending = null;
    this.current = null;
    this.lines = [];
    this.failed = false;
    try {
      this.worker = new Worker(path);
      this.worker.onmessage = e => this.onLine(String(e.data));
      this.worker.onerror = () => { this.failed = true; };
      this.send('uci');
      this.send('setoption name MultiPV value 3');
      this.send('isready');
    } catch {
      this.failed = true;
    }
  }

  send(cmd) { this.worker && this.worker.postMessage(cmd); }

  analyze(fen, ms, callback) {
    this.pending = { fen, ms, callback };
    if (this.busy) this.send('stop');
    else this.kick();
  }

  cancel() {
    this.pending = null;
    if (this.busy) { this.current.callback = null; this.send('stop'); }
  }

  kick() {
    if (!this.ready || this.busy || !this.pending) return;
    this.current = this.pending;
    this.pending = null;
    this.busy = true;
    this.lines = [];
    this.send('position fen ' + this.current.fen);
    this.send('go movetime ' + this.current.ms);
  }

  onLine(line) {
    if (line === 'readyok') { this.ready = true; this.kick(); return; }
    if (line.startsWith('info') && line.includes(' pv ') && line.includes(' multipv ')) {
      if (line.includes('lowerbound') || line.includes('upperbound')) return;
      const t = line.split(' ');
      const idx = parseInt(t[t.indexOf('multipv') + 1], 10) - 1;
      const si = t.indexOf('score');
      const kind = t[si + 1];
      const val = parseInt(t[si + 2], 10);
      const score = kind === 'mate' ? (val > 0 ? 100000 - val : -100000 - val) : val;
      const pv = t.slice(t.indexOf('pv') + 1);
      const depth = parseInt(t[t.indexOf('depth') + 1], 10);
      this.lines[idx] = { move: pv[0], score, depth };
      return;
    }
    if (line.startsWith('bestmove')) {
      const best = line.split(' ')[1];
      const done = this.current;
      const lines = this.lines.filter(Boolean);
      this.busy = false;
      this.current = null;
      if (!this.pending && done && done.callback && best && best !== '(none)') {
        if (!lines.length || lines[0].move !== best) lines.unshift({ move: best, score: lines[0]?.score ?? 0 });
        done.callback(lines);
      }
      this.kick();
    }
  }
}

const engine = new Engine('engine/stockfish-19-lite-single.js');

// Deterministischer Zufall pro Stellung, damit der Hinweis beim erneuten Drücken gleich bleibt
function seededRandom(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

function chooseMove(fen, lines) {
  const best = lines[0];
  if (settings.human !== 'on' || lines.length < 2) return best.move;
  if (Math.abs(best.score) > 50000) return best.move;        // Matt gefunden: immer nehmen
  const alts = lines.slice(1, 3).filter(l => best.score - l.score <= 70 && l.score > -50000);
  if (!alts.length) return best.move;
  const rnd = seededRandom(fen);
  if (rnd() < 0.35) return alts[Math.floor(rnd() * alts.length)].move;
  return best.move;
}

function requestHint() {
  hint = null;
  renderHint();
  if (settings.hintColor === 'off' || game.isGameOver() || game.turn() !== settings.hintColor) {
    engine.cancel();
    return;
  }
  const fen = game.fen();
  engine.analyze(fen, parseInt(settings.thinkMs, 10) || 1500, lines => {
    if (game.fen() !== fen) return;
    const move = chooseMove(fen, lines);
    hint = { fen, move, from: move.slice(0, 2), to: move.slice(2, 4) };
    if (holding || settings.hintStyle === 'coords') peekedFens.add(fen);
    renderHint();
  });
}

// ---------- Rendering ----------
const boardEl = document.getElementById('board');
const FILES = 'abcdefgh';
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const START_COUNT = { p: 8, n: 2, b: 2, r: 2, q: 1 };

function squareAt(row, col) {
  return orientation === 'w' ? FILES[col] + (8 - row) : FILES[7 - col] + (row + 1);
}

function buildBoard() {
  boardEl.innerHTML = '';
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = squareAt(r, c);
      const el = document.createElement('div');
      const fileIdx = FILES.indexOf(sq[0]);
      const rank = parseInt(sq[1], 10);
      el.className = 'sq ' + ((fileIdx + rank) % 2 === 0 ? 'l' : 'd');
      el.dataset.sq = sq;
      if (r === 7) el.insertAdjacentHTML('beforeend', `<span class="coord file">${sq[0]}</span>`);
      if (c === 0) el.insertAdjacentHTML('beforeend', `<span class="coord rank">${sq[1]}</span>`);
      boardEl.appendChild(el);
    }
  }
}

function render() {
  const hist = game.history({ verbose: true });
  const last = hist[hist.length - 1];
  const legalTargets = selected ? game.moves({ square: selected, verbose: true }) : [];
  let kingInCheck = null;
  if (game.inCheck()) {
    for (const row of game.board()) for (const p of row) if (p && p.type === 'k' && p.color === game.turn()) kingInCheck = p.square;
  }

  for (const el of boardEl.children) {
    const sq = el.dataset.sq;
    el.querySelectorAll('svg.piece, .dot, .ring').forEach(n => n.remove());
    el.classList.toggle('last', !!last && (last.from === sq || last.to === sq));
    el.classList.toggle('sel', selected === sq);
    el.classList.toggle('check', kingInCheck === sq);
    const p = game.get(sq);
    if (p) el.insertAdjacentHTML('beforeend', pieceSvg(p.color, p.type));
    const mv = legalTargets.find(m => m.to === sq);
    if (mv) el.insertAdjacentHTML('beforeend', p ? '<div class="ring"></div>' : '<div class="dot"></div>');
  }

  renderPlayers();
  renderMoves();
  renderStatus();
  renderHint();
}

function renderHint() {
  boardEl.querySelectorAll('.hint').forEach(n => n.remove());
  boardEl.querySelectorAll('.coord.hl').forEach(n => n.classList.remove('hl'));
  if (!hint || hint.fen !== game.fen()) return;
  if (settings.hintStyle === 'coords') {
    // Zielfeld steckt in den Brettkoordinaten: Buchstabe und Zahl des Zielfelds sind minimal kräftiger
    for (const c of boardEl.querySelectorAll('.coord')) {
      if ((c.classList.contains('file') && c.textContent === hint.to[0]) ||
          (c.classList.contains('rank') && c.textContent === hint.to[1])) c.classList.add('hl');
    }
    return;
  }
  if (!holding) return;
  const add = sq => boardEl.querySelector(`[data-sq="${sq}"]`)?.insertAdjacentHTML('beforeend', '<div class="hint"></div>');
  add(hint.to);
  if (settings.markFrom === 'on') add(hint.from);
}

function renderPlayers() {
  const counts = { w: {}, b: {} };
  for (const row of game.board()) for (const p of row) if (p) counts[p.color][p.type] = (counts[p.color][p.type] || 0) + 1;
  const material = { w: 0, b: 0 };
  for (const c of ['w', 'b']) for (const t in VALUES) material[c] += (counts[c][t] || 0) * VALUES[t];

  const fill = (el, color) => {
    const opp = color === 'w' ? 'b' : 'w';
    el.classList.toggle('active', game.turn() === color && !game.isGameOver());
    el.querySelector('.swatch').className = 'swatch ' + color;
    el.querySelector('.pname').textContent = names[color];
    let html = '';
    for (const t of ['q', 'r', 'b', 'n', 'p']) {
      const missing = Math.max(0, START_COUNT[t] - (counts[opp][t] || 0));
      for (let i = 0; i < missing; i++) html += pieceSvg(opp, t, '');
    }
    const diff = material[color] - material[opp];
    if (diff > 0) html += `<span class="diff">+${diff}</span>`;
    el.querySelector('.captured').innerHTML = html;
  };
  const bottom = orientation;
  const top = orientation === 'w' ? 'b' : 'w';
  fill(document.getElementById('playerBottom'), bottom);
  fill(document.getElementById('playerTop'), top);
}

function renderMoves() {
  const el = document.getElementById('moves');
  const sans = game.history();
  if (!sans.length) { el.innerHTML = '<span class="empty">Noch keine Züge</span>'; return; }
  let html = '';
  sans.forEach((san, i) => {
    if (i % 2 === 0) html += `<span class="n">${i / 2 + 1}.</span>`;
    html += `<span class="m${i === sans.length - 1 ? ' cur' : ''}">${san}</span>`;
  });
  el.innerHTML = html;
  el.scrollLeft = el.scrollWidth;
}

function renderStatus() {
  const el = document.getElementById('status');
  const side = names[game.turn()];
  if (game.isCheckmate()) el.textContent = `Schachmatt. ${names[game.turn() === 'w' ? 'b' : 'w']} gewinnt`;
  else if (game.isStalemate()) el.textContent = 'Patt. Remis';
  else if (game.isDraw()) el.textContent = 'Remis';
  else if (game.inCheck()) el.textContent = `Schach! ${side} am Zug`;
  else el.textContent = `${side} am Zug`;
}

// ---------- Eingabe auf dem Brett ----------
boardEl.addEventListener('click', e => {
  const el = e.target.closest('.sq');
  if (!el) return;
  onSquare(el.dataset.sq);
});

async function onSquare(sq) {
  if (game.isGameOver()) return;
  const piece = game.get(sq);
  if (selected) {
    const moves = game.moves({ square: selected, verbose: true }).filter(m => m.to === sq);
    if (moves.length) {
      let promotion;
      if (moves.some(m => m.promotion)) {
        promotion = await askPromotion(game.turn());
        if (!promotion) { selected = null; render(); return; }
      }
      makeMove(selected, sq, promotion);
      return;
    }
    if (piece && piece.color === game.turn() && sq !== selected) { selected = sq; render(); return; }
    selected = null;
    render();
    return;
  }
  if (piece && piece.color === game.turn()) { selected = sq; render(); }
}

function makeMove(from, to, promotion) {
  const fen = game.fen();
  const color = game.turn();
  let m;
  try { m = game.move({ from, to, promotion }); } catch { selected = null; render(); return; }
  const hinted = hint && hint.fen === fen && color === settings.hintColor ? hint.move : null;
  log.push({ color, san: m.san, uci: from + to + (promotion || ''), hint: hinted, peeked: peekedFens.has(fen) });
  selected = null;
  saveGame();
  render();
  requestHint();
  if (game.isGameOver()) setTimeout(showGameOver, 350);
}

function askPromotion(color) {
  const wrap = document.getElementById('promo');
  const box = document.getElementById('promoBox');
  box.innerHTML = ['q', 'r', 'b', 'n'].map(t => `<button data-p="${t}">${pieceSvg(color, t, '')}</button>`).join('');
  wrap.hidden = false;
  return new Promise(resolve => {
    wrap.onclick = e => {
      const b = e.target.closest('button');
      wrap.hidden = true;
      wrap.onclick = null;
      resolve(b ? b.dataset.p : null);
    };
  });
}

// ---------- Aktionen ----------
function undo() {
  if (!game.history().length) return;
  game.undo();
  log.pop();
  selected = null;
  saveGame();
  render();
  requestHint();
}

function flip() {
  orientation = orientation === 'w' ? 'b' : 'w';
  saveGame();
  buildBoard();
  render();
}

function newGame() {
  game = new Chess();
  log = [];
  peekedFens.clear();
  selected = null;
  saveGame();
  render();
  requestHint();
}

function confirmNewGame() {
  if (!game.history().length) return newGame();
  showDialog('Neue Partie?', '<p>Die aktuelle Partie wird beendet.</p>', [
    { label: 'Abbrechen' },
    { label: 'Neue Partie', primary: true, run: newGame },
  ]);
}

function editNames() {
  showDialog('Spielernamen', `
    <label class="small">Weiß</label><input class="name-input" id="nameW" maxlength="20" value="${escapeHtml(names.w)}">
    <label class="small">Schwarz</label><input class="name-input" id="nameB" maxlength="20" value="${escapeHtml(names.b)}">`, [
    { label: 'Abbrechen' },
    { label: 'Speichern', primary: true, run: () => {
      names.w = document.getElementById('nameW').value.trim() || 'Weiß';
      names.b = document.getElementById('nameB').value.trim() || 'Schwarz';
      saveGame();
      render();
    } },
  ]);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

document.getElementById('undoBtn').onclick = undo;
document.getElementById('flipBtn').onclick = flip;
document.getElementById('newBtn').onclick = confirmNewGame;

const menu = document.getElementById('menu');
document.getElementById('menuBtn').onclick = () => { menu.hidden = false; };
menu.onclick = e => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  menu.hidden = true;
  if (action === 'new') confirmNewGame();
  if (action === 'undo') undo();
  if (action === 'flip') flip();
  if (action === 'names') editNames();
};

// ---------- Dialoge ----------
function showDialog(title, bodyHtml, buttons) {
  const wrap = document.getElementById('dialog');
  document.getElementById('dialogTitle').textContent = title;
  document.getElementById('dialogBody').innerHTML = bodyHtml;
  const btns = document.getElementById('dialogButtons');
  btns.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'btn' + (b.primary ? ' primary' : '');
    el.textContent = b.label;
    el.onclick = () => { wrap.hidden = true; b.run && b.run(); };
    btns.appendChild(el);
  }
  wrap.hidden = false;
}

function showGameOver() {
  let title = 'Remis';
  let text = 'Die Partie endet unentschieden.';
  if (game.isCheckmate()) {
    title = 'Schachmatt';
    text = `${names[game.turn() === 'w' ? 'b' : 'w']} gewinnt.`;
  } else if (game.isStalemate()) text = 'Patt.';
  else if (game.isThreefoldRepetition()) text = 'Dreifache Stellungswiederholung.';
  else if (game.isInsufficientMaterial()) text = 'Zu wenig Material zum Mattsetzen.';
  else if (game.isDrawByFiftyMoves()) text = '50-Züge-Regel.';
  showDialog(title, `<p>${text}</p>`, [{ label: 'Ansehen' }, { label: 'Neue Partie', primary: true, run: newGame }]);
}

function showReveal() {
  const helped = log.map((e, i) => ({ ...e, no: Math.floor(i / 2) + 1 })).filter(e => e.hint);
  const peeked = helped.filter(e => e.peeked);
  const followed = peeked.filter(e => e.uci === e.hint);
  const pct = peeked.length ? Math.round((followed.length / peeked.length) * 100) : 0;
  const rows = helped.map(e => {
    const status = !e.peeked ? '<span class="no">selbst</span>'
      : e.uci === e.hint ? '<span class="ok">Engine ✓</span>' : '<span class="no">abgewichen</span>';
    return `<span class="no">${e.no}${e.color === 'w' ? '.' : '...'}</span><span>${e.san}</span>${status}`;
  }).join('');
  const body = helped.length ? `
    <p>Ich hatte heimlich Stockfish 19 als Souffleur. ${settings.hintStyle === 'coords' ? 'Das Zielfeld stand die ganze Zeit in den Brettkoordinaten: Buchstabe und Zahl des besten Felds waren einen Tick kräftiger.' : 'Wenn ich unten auf meine Leiste gedrückt habe, hat mir ein winziger Punkt das beste Feld gezeigt.'}</p>
    <p class="bigstat">${followed.length} / ${peeked.length}</p>
    <p class="small">Mal gespickt und den Engine-Zug gespielt (${pct}%)</p>
    <div class="reveal-list">${rows}</div>`
    : '<p>Ich hatte heimlich Stockfish 19 als Souffleur. In dieser Partie gab es aber noch keine Hinweise.</p>';
  showDialog('Auflösung 😄', body, [{ label: 'Weiterspielen' }, { label: 'Neue Partie', primary: true, run: newGame }]);
}

// ---------- Versteckte Bedienung ----------
// Halten der unteren Spielerleiste zeigt den Hinweis, Loslassen versteckt ihn
const holdZone = document.getElementById('playerBottom');
const startHold = e => {
  e.preventDefault();
  holding = true;
  if (hint && hint.fen === game.fen()) peekedFens.add(hint.fen);
  else if (settings.hintColor === game.turn()) peekedFens.add(game.fen());
  renderHint();
};
const endHold = () => {
  if (!holding) return;
  holding = false;
  renderHint();
  saveGame();
};
holdZone.addEventListener('pointerdown', startHold);
holdZone.addEventListener('pointerup', endHold);
holdZone.addEventListener('pointercancel', endHold);
holdZone.addEventListener('pointerleave', endHold);
holdZone.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('blur', endHold);
document.addEventListener('visibilitychange', endHold);

// Logo: dreimal tippen = Auflösung, lange drücken = Einstellungen
const logo = document.getElementById('logo');
let tapCount = 0;
let tapTimer = null;
let pressTimer = null;
let longPressed = false;
logo.addEventListener('pointerdown', e => {
  e.preventDefault();
  longPressed = false;
  pressTimer = setTimeout(() => { longPressed = true; tapCount = 0; openSecret(); }, 900);
});
logo.addEventListener('pointerup', () => {
  clearTimeout(pressTimer);
  if (longPressed) return;
  tapCount++;
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => { tapCount = 0; }, 600);
  if (tapCount >= 3) { tapCount = 0; showReveal(); }
});
logo.addEventListener('pointercancel', () => clearTimeout(pressTimer));
logo.addEventListener('contextmenu', e => e.preventDefault());

const secret = document.getElementById('secret');
function openSecret() {
  for (const seg of secret.querySelectorAll('.seg')) {
    for (const b of seg.children) b.classList.toggle('on', settings[seg.dataset.key] === b.dataset.val);
  }
  document.getElementById('engineState').textContent = engine.failed ? 'Engine konnte nicht geladen werden.'
    : engine.ready ? 'Engine bereit.' : 'Engine lädt…';
  secret.hidden = false;
}
secret.addEventListener('click', e => {
  const b = e.target.closest('.seg button');
  if (!b) return;
  const key = b.parentElement.dataset.key;
  settings[key] = b.dataset.val;
  for (const s of b.parentElement.children) s.classList.toggle('on', s === b);
  saveSettings();
});
document.getElementById('secretClose').onclick = () => {
  secret.hidden = true;
  requestHint();
};

// ---------- Start ----------
(async () => {
  loadGame();
  try { await loadSprite(); } catch {}
  buildBoard();
  render();
  requestHint();
})();
