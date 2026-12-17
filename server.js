// Ludo Rooms — zero-dependency server. Run: node server.js
const http = require('http'), fs = require('fs'), path = require('path');
const START = [0, 13, 26, 39];                       // track index where each color enters (red, green, yellow, blue)
const SAFE = new Set([0, 13, 26, 39, 8, 21, 34, 47]); // start squares + stars
const SEAT = [0, 2, 1, 3];                           // join order -> color (2 players sit opposite)
const rooms = new Map();
const clean = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const can = (x, d) => x !== 56 && (x < 0 ? d === 6 : x + d <= 56);

function view(r, me) {
  return { code: r.code, phase: r.phase, turn: r.turn, dice: r.dice, rolled: r.rolled, mov: r.mov,
           winner: r.winner, you: me, players: r.players.map(p => ({ c: p.c, on: p.on, tk: p.tk })) };
}
function push(r) {
  r.players.forEach((p, i) => { if (p.res) p.res.write('data:' + JSON.stringify(view(r, i)) + '\n\n'); });
  auto(r);
}
// run fn later, but only if nothing else happened in the room meanwhile
function later(r, fn, ms) { const s = r.seq; setTimeout(() => { if (r.seq === s && rooms.get(r.code) === r) fn(); }, ms); }
// disconnected players don't block the game: play for them
function auto(r) {
  if (r.phase !== 'play' || r.players[r.turn].on) return;
  later(r, () => { if (!r.rolled) roll(r); else if (r.mov.length) move(r, r.mov[0]); }, 1500);
}
function next(r, extra) {
  r.seq++;
  if (!extra) { r.turn = (r.turn + 1) % r.players.length; r.sixes = 0; }
  r.rolled = false; r.mov = [];
  push(r);
}
function roll(r) {
  if (r.phase !== 'play' || r.rolled) return;
  r.seq++;
  const p = r.players[r.turn];
  r.dice = 1 + Math.floor(Math.random() * 6);
  r.rolled = true;
  r.sixes = r.dice === 6 ? r.sixes + 1 : 0;
  r.mov = r.sixes === 3 ? [] : [0, 1, 2, 3].filter(t => can(p.tk[t], r.dice)); // three 6s in a row = lose turn
  if (!r.mov.length) later(r, () => next(r, false), 1300);
  push(r);
}
function move(r, t) {
  r.seq++;
  const p = r.players[r.turn], d = r.dice, x = p.tk[t], n = x < 0 ? 0 : x + d;
  p.tk[t] = n;
  let extra = d === 6 || n === 56;                    // bonus turn: six, or token reached home
  if (n <= 50) {
    const a = (START[p.c] + n) % 52;
    if (!SAFE.has(a)) for (const q of r.players) if (q !== p)
      q.tk.forEach((y, u) => { if (y >= 0 && y <= 50 && (START[q.c] + y) % 52 === a) { q.tk[u] = -1; extra = true; } });
  }
  if (p.tk.every(v => v === 56)) { r.phase = 'over'; r.winner = r.turn; r.rolled = false; r.mov = []; return push(r); }
  next(r, extra);
}

http.createServer((q, s) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/api/events') {                // join + live stream
    const code = clean(u.searchParams.get('room')), pid = (u.searchParams.get('pid') || '').replace(/[^\w-]/g, '').slice(0, 40);
    if (!code || pid.length < 6) { s.writeHead(400); return s.end(); }
    s.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    let r = rooms.get(code);
    if (!r) rooms.set(code, r = { code, players: [], phase: 'lobby', turn: 0, dice: 0, rolled: false, mov: [], sixes: 0, winner: -1, seq: 0 });
    let p = r.players.find(x => x.id === pid);
    if (!p) {
      if (r.phase !== 'lobby' || r.players.length >= 4) { s.write('data:{"err":"This room is full or already playing."}\n\n'); return s.end(); }
      r.players.push(p = { id: pid, c: SEAT[r.players.length], tk: [-1, -1, -1, -1], on: true });
    }
    if (p.res) try { p.res.end(); } catch {}
    p.res = s; p.on = true;
    q.on('close', () => {
      if (p.res !== s) return;
      p.res = null; p.on = false;
      if (r.phase === 'lobby') { r.players.splice(r.players.indexOf(p), 1); r.players.forEach((x, i) => x.c = SEAT[i]); }
      if (!r.players.some(x => x.on)) setTimeout(() => { if (!r.players.some(x => x.on) && rooms.get(code) === r) rooms.delete(code); }, 300000);
      else push(r);
    });
    return push(r);
  }
  if (u.pathname === '/api/act' && q.method === 'POST') {
    let b = ''; q.on('data', c => { if (b.length < 1e4) b += c; });
    q.on('end', () => {
      try {
        const a = JSON.parse(b), r = rooms.get(clean(a.room)), i = r ? r.players.findIndex(x => x.id === a.pid) : -1;
        if (i >= 0) {
          if (a.type === 'start' && i === 0 && r.phase === 'lobby' && r.players.length > 1) {
            Object.assign(r, { phase: 'play', turn: 0, dice: 0, rolled: false, mov: [], sixes: 0, winner: -1 });
            r.players.forEach(p => p.tk = [-1, -1, -1, -1]); r.seq++; push(r);
          } else if (a.type === 'again' && r.phase === 'over') {
            r.players = r.players.filter(p => p.on); r.players.forEach((p, k) => p.c = SEAT[k]);
            r.phase = 'lobby'; r.seq++; push(r);
          } else if (r.phase === 'play' && i === r.turn) {
            if (a.type === 'roll') roll(r);
            else if (a.type === 'move' && r.rolled && r.mov.includes(a.t)) move(r, a.t);
          }
        }
      } catch {}
      s.writeHead(204); s.end();
    });
    return;
  }
  fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
    s.writeHead(e ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); s.end(d);
  });
}).listen(process.env.PORT || 3000, () => console.log('Ludo running on port ' + (process.env.PORT || 3000)));

setInterval(() => rooms.forEach(r => r.players.forEach(p => p.res && p.res.write(':\n\n'))), 20000); // keep-alive
