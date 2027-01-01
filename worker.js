// Online rooms for Ludo 3D: the server rolls the dice and checks every move.
export default {
  fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/ws\/([A-Z0-9]{4,6})$/);
    if (!m) return new Response('Ludo 3D server is running');
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
  }
};
const SAFE = new Set([0, 13, 26, 39, 8, 21, 34, 47]);
const DEF = { six: 1, x6: 1, xc: 1, safe: 1, exact: 1, s3: 0, need: 4 };

export class Room {
  constructor() { this.players = []; this.g = null; this.timer = null; }
  fetch() {
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    ws.addEventListener('message', e => { try { this.on(ws, JSON.parse(e.data)); } catch (x) {} });
    const gone = () => this.leave(ws);
    ws.addEventListener('close', gone); ws.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }
  send(ws, m) { try { ws && ws.send(JSON.stringify(m)); } catch (e) {} }
  all(m) { this.players.forEach(p => this.send(p.ws, m)); }
  lobby() { const names = this.players.map(p => p.name); this.players.forEach((p, you) => this.send(p.ws, { t: 'lobby', names, you })); }
  leave(ws) {
    const p = this.players.find(p => p.ws === ws);
    if (!p) return;
    p.ws = null;
    if (!this.g) { this.players = this.players.filter(x => x !== p); this.lobby(); return; }
    if (this.players.every(x => !x.ws)) { clearTimeout(this.timer); this.players = []; this.g = null; return; }
    if (this.g.seats[this.g.cur] === this.g.seats[this.players.indexOf(p)]) this.wait();
  }
  on(ws, m) {
    const g = this.g;
    if (m.t === 'hello') {
      let p = this.players.find(p => p.token === m.token);
      if (!p) {
        if (g) return this.send(ws, { t: 'err', m: 'That match has already started.' });
        if (this.players.length >= 4) return this.send(ws, { t: 'err', m: 'That room is full.' });
        this.players.push(p = { token: String(m.token) });
      }
      p.ws = ws; p.name = String(m.name || 'Player').slice(0, 14);
      return g ? this.sync(p) : this.lobby();
    }
    const i = this.players.findIndex(p => p.ws === ws);
    if (i < 0) return;
    if (m.t === 'start' && !g && i === 0 && this.players.length > 1) return this.start(m);
    if (!g) return;
    const c = g.seats[i];
    if (m.t === 'back') { g.bot[c] = 0; this.all({ t: 'bot', c, on: false }); if (g.seats[g.cur] === c) { this.sync(this.players[i]); this.wait(); } return; }
    if (g.seats[g.cur] !== c || g.bot[c]) return;
    if (m.t === 'roll' && g.phase === 'roll') this.roll();
    else if (m.t === 'pick' && g.phase === 'pick' && g.ms.includes(m.k)) this.move(m.k);
  }
  start(m) {
    const n = this.players.length, seats = n === 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
    const rules = { ...DEF };
    for (const k in DEF) if (m.rules && k in m.rules) rules[k] = +m.rules[k] || 0;
    rules.need = Math.min(4, Math.max(1, rules.need));
    this.g = { seats, rules, tm: [0, 15, 30].includes(m.tm) ? m.tm : 30, cur: 0, fin: [], bot: {}, six: 0, phase: 'roll', ms: [],
      pos: [0, 1, 2, 3].map(c => seats.includes(c) ? [-1, -1, -1, -1] : []) };
    this.players.forEach(p => this.sync(p));
    this.wait();
  }
  sync(p) {
    const g = this.g;
    this.send(p.ws, { t: 'sync', seats: g.seats, you: this.players.indexOf(p), pos: g.pos, cur: g.cur, fin: g.fin, tm: g.tm, need: g.rules.need, phase: g.phase, ms: g.ms });
  }
  // Starts the clock for whoever must act next.
  wait() {
    clearTimeout(this.timer);
    const g = this.g, i = g.cur, c = g.seats[i], p = this.players[i];
    const auto = g.bot[c] || !p.ws;
    if (!auto && !g.tm) return;
    this.timer = setTimeout(() => {
      if (!g.bot[c]) { g.bot[c] = 1; this.all({ t: 'bot', c, on: true }); }
      if (g.phase === 'roll') this.roll(); else this.move(this.best(c));
    }, auto ? 2500 : (g.tm + 4) * 1000);
  }
  roll() {
    const g = this.g, c = g.seats[g.cur], R = g.rules;
    const r = 1 + crypto.getRandomValues(new Uint32Array(1))[0] % 6;
    g.six = r === 6 ? g.six + 1 : 0;
    const s3 = !!(R.s3 && g.six >= 3);
    g.r = r;
    g.ms = s3 ? [] : [0, 1, 2, 3].filter(k => { const p = g.pos[c][k]; return p < 0 ? (R.six ? r === 6 : true) : (R.exact ? p + r <= 56 : p < 56); });
    g.phase = 'pick';
    this.all({ t: 'roll', r, c, ms: g.ms, s3 });
    clearTimeout(this.timer);
    if (g.ms.length === 0) this.timer = setTimeout(() => this.next(), 1800);
    else if (g.ms.length === 1) this.timer = setTimeout(() => this.move(g.ms[0]), 1500);
    else this.wait();
  }
  best(c) {
    const g = this.g;
    const score = k => { const p = g.pos[c][k], t = p < 0 ? 0 : Math.min(p + g.r, 56); return (t === 56 ? 100 : 0) + (p < 0 ? 50 : 0) + t; };
    return g.ms.slice().sort((a, b) => score(b) - score(a))[0];
  }
  move(k) {
    clearTimeout(this.timer);
    const g = this.g, c = g.seats[g.cur], R = g.rules, p = g.pos[c][k];
    const to = p < 0 ? 0 : Math.min(p + g.r, 56), cap = [];
    g.pos[c][k] = to; g.ms = [];
    const cell = (c * 13 + to) % 52;
    if (to <= 50 && !(R.safe && SAFE.has(cell)))
      g.seats.forEach(d => d !== c && g.pos[d].forEach((o, j) => {
        if (o >= 0 && o <= 50 && (d * 13 + o) % 52 === cell) { g.pos[d][j] = -1; cap.push([d, j]); }
      }));
    this.all({ t: 'move', c, k, to, cap });
    if (g.pos[c].filter(x => x === 56).length >= R.need) {
      g.fin.push(c);
      if (g.seats.length - g.fin.length <= 1) {
        g.fin.push(...g.seats.filter(x => !g.fin.includes(x)));
        this.all({ t: 'win', fin: g.fin });
        this.g = null; this.players = this.players.filter(p => p.ws);
        return;
      }
      this.all({ t: 'fin', c, place: g.fin.length });
      return this.next();
    }
    if ((g.r === 6 && R.x6) || (cap.length && R.xc) || to === 56) this.turn(); else this.next();
  }
  next() {
    const g = this.g;
    g.six = 0;
    do g.cur = (g.cur + 1) % g.seats.length; while (g.fin.includes(g.seats[g.cur]));
    this.turn();
  }
  turn() {
    const g = this.g;
    g.phase = 'roll';
    this.all({ t: 'turn', c: g.seats[g.cur] });
    this.wait();
  }
}
