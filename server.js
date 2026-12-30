const http = require('http');
const fs = require('fs');
const path = require('path');
let Server;
try {
  ({ Server } = require('socket.io'));
} catch (e) {
  console.log('Модуль socket.io не найден — устанавливаю (npm install socket.io)…');
  try {
    require('child_process').execSync('npm install socket.io --no-audit --no-fund --loglevel=error', { stdio: 'inherit', cwd: __dirname });
  } catch (e2) {
    console.error('Не удалось установить socket.io автоматически:', e2.message);
    console.error('На Render пропишите Build Command: npm install socket.io (и Start Command: node server.js).');
    process.exit(1);
  }
  ({ Server } = require('socket.io'));
}

const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, 'index.html');

const server = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/' || u === '/index.html') {
    fs.readFile(INDEX, (e, b) => {
      if (e) { res.writeHead(500); res.end('index.html not found'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(b);
    });
  } else if (u === '/health') { res.writeHead(200); res.end('ok'); }
  else { res.writeHead(404); res.end('not found'); }
});

const io = new Server(server, { cors: { origin: '*' }, pingInterval: 2000, pingTimeout: 8000 });

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, a, b, d) => (typeof v === 'number' && isFinite(v) ? clamp(v, a, b) : d);
const r2 = (v) => Math.round(v * 100) / 100;

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function fRx(v, a) { const c = Math.cos(a), s = Math.sin(a); return { x: v.x, y: v.y * c - v.z * s, z: v.y * s + v.z * c }; }
function fRy(v, a) { const c = Math.cos(a), s = Math.sin(a); return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c }; }
function fRz(v, a) { const c = Math.cos(a), s = Math.sin(a); return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z }; }
function invRot(v, rx, ry, rz) { return fRz(fRy(fRx(v, -rx), -ry), -rz); }

function driedPct(ms) {
  if (ms <= 0) return 0;
  if (ms < 10000) return ms / 10000 * 20;
  if (ms < 20000) return 20 + (ms - 10000) / 10000 * 30;
  if (ms < 30000) return 50 + (ms - 20000) / 10000 * 50;
  return 100;
}
const dryPct = (at) => driedPct(Date.now() - at);

function genTrees(seed) {
  const rnd = mulberry32(seed);
  const trees = [];
  let tries = 0;
  while (trees.length < 64 && tries < 6000) {
    tries++;
    const a = rnd() * Math.PI * 2;
    const r = 17 + Math.sqrt(rnd()) * 58;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.hypot(x, z) < 16) continue;
    if (trees.some(t => Math.hypot(t.x - x, t.z - z) < 4.6)) continue;
    trees.push({
      id: 't' + trees.length, x: r2(x), z: r2(z), s: r2(0.85 + rnd() * 0.4), rot: r2(rnd() * 6.28),
      hp: 6, maxHp: 6, fallen: false, cuts: [], fallDir: r2(rnd() * 6.283)
    });
  }
  return trees;
}

const rooms = new Map();

function newRoom(code) {
  const seed = (Math.random() * 1e9) | 0;
  const trees = genTrees(seed);
  const room = {
    code, seed, trees, treeMap: new Map(trees.map(t => [t.id, t])),
    items: new Map(), bench: { stage: 0, by: '' }, players: new Map(),
    nextItem: 1, nextSpot: 1, pingVals: new Map(), timers: {}, delTimer: null
  };
  room.timers.snap = setInterval(() => snap(room), 33);
  room.timers.stats = setInterval(() => statsTick(room), 2000);
  rooms.set(code, room);
  console.log('room created:', code, 'trees:', trees.length);
  return room;
}

function pub(pl) {
  return { id: pl.id, name: pl.name, x: pl.x, y: pl.y, z: pl.z, ry: pl.ry, anim: pl.anim, seq: pl.seq, tool: pl.tool, carry: pl.carry };
}

function snap(room) {
  const p = [];
  for (const pl of room.players.values()) {
    p.push([pl.id, r2(pl.x), r2(pl.y), r2(pl.z), r2(pl.ry), pl.anim | 0, pl.seq | 0, pl.tool | 0, pl.carry | 0]);
  }
  if (p.length) io.to(room.code).emit('snap', { p });
}

function statsTick(room) {
  for (const id of room.players.keys()) {
    const s = io.sockets.sockets.get(id);
    if (!s) continue;
    const t0 = process.hrtime.bigint();
    s.timeout(2500).emit('ping:srv', (err) => {
      if (err) { room.pingVals.set(id, 999); return; }
      room.pingVals.set(id, Number(process.hrtime.bigint() - t0) / 1e6);
    });
  }
  setTimeout(() => {
    if (rooms.get(room.code) !== room) return;
    let sum = 0, n = 0;
    for (const v of room.pingVals.values()) { sum += v; n++; }
    io.to(room.code).emit('stats', { srvPing: n ? Math.round(sum / n) : -1, players: room.players.size, tick: 30 });
  }, 450);
}

io.on('connection', (socket) => {
  socket.on('join', (m, ack) => {
    try {
      if (socket.data.room) leaveRoom(socket);
      const name = (String((m && m.name) || 'Игрок').trim().slice(0, 16)) || 'Игрок';
      const code = (String((m && m.room) || 'ЛЕС').trim().toUpperCase().replace(/[^A-ZА-ЯЁ0-9_-]/g, '').slice(0, 8)) || 'ЛЕС';
      let room = rooms.get(code);
      if (!room) room = newRoom(code);
      else {
        if (room.delTimer) { clearTimeout(room.delTimer); room.delTimer = null; }
        if (!room.timers.snap) room.timers.snap = setInterval(() => snap(room), 33);
        if (!room.timers.stats) room.timers.stats = setInterval(() => statsTick(room), 2000);
      }
      socket.data.room = code;
      socket.join(code);
      const id = socket.id;
      const pl = { id, name, x: 0, y: 0, z: 5.5, ry: Math.PI, anim: 0, seq: 0, tool: 1, carry: 0 };
      room.players.set(id, pl);
      socket.emit('init', {
        id, room: code, now: Date.now(), seed: room.seed, trees: room.trees,
        items: [...room.items.values()], bench: room.bench,
        players: [...room.players.values()].filter(p => p.id !== id).map(pub)
      });
      socket.to(code).emit('pjoin', pub(pl));
      if (typeof ack === 'function') ack({ ok: true, room: code });
    } catch (e) {
      if (typeof ack === 'function') ack({ ok: false, err: String(e) });
    }
  });

  socket.on('st', (a) => {
    const room = rooms.get(socket.data.room); if (!room || !Array.isArray(a)) return;
    const pl = room.players.get(socket.id); if (!pl) return;
    pl.x = num(a[0], -120, 120, pl.x);
    pl.y = num(a[1], -5, 60, pl.y);
    pl.z = num(a[2], -120, 120, pl.z);
    pl.ry = num(a[3], -50, 50, pl.ry);
    pl.anim = num(a[4], 0, 12, 0) | 0;
    pl.seq = num(a[5], 0, 1e9, 0) | 0;
    pl.tool = num(a[6], 0, 7, 0) | 0;
    pl.carry = num(a[7], 0, 4, 0) | 0;
  });

  socket.on('tree:hit', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const t = room.treeMap.get(m.id); if (!t || t.fallen || t.hp <= 0) return;
    t.hp--;
    const cut = { y: r2(0.15 + Math.random() * 0.6), a: r2(Math.random() * 6.283) };
    t.cuts.push(cut);
    let logs = null;
    if (t.hp <= 0) {
      t.fallen = true;
      logs = [];
      const dx = Math.cos(t.fallDir), dz = Math.sin(t.fallDir);
      for (let i = 0; i < 3; i++) {
        const d = 0.9 + i * 1.35;
        const it = {
          id: 'i' + (room.nextItem++), kind: 'log', x: r2(t.x + dx * d), y: 0.4, z: r2(t.z + dz * d),
          rx: 0, ry: r2(-t.fallDir + (i - 1) * 0.35), rz: 0, bark: true, sanded: false, fixed: false, glue: []
        };
        room.items.set(it.id, it);
        logs.push(it);
      }
    }
    io.to(room.code).emit('tree:hit', { id: t.id, hp: t.hp, cut, fallen: t.fallen, fallDir: t.fallDir, logs });
  });

  socket.on('item:pickup', (m, ack) => {
    const ok = (res) => { if (typeof ack === 'function') ack(res); };
    const room = rooms.get(socket.data.room); if (!room || !m) return ok({ ok: false });
    const it = room.items.get(m.id); if (!it) return ok({ ok: false });
    if (it.fixed) return ok({ ok: false, fixed: true });
    room.items.delete(m.id);
    io.to(room.code).emit('item:remove', { id: m.id });
    ok({ ok: true, item: { kind: it.kind, bark: !!it.bark, sanded: !!it.sanded } });
  });

  socket.on('item:drop', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const p = m.pose || {};
    const kind = m.kind === 'log' ? 'log' : 'piece';
    const it = {
      id: 'i' + (room.nextItem++), kind,
      x: num(p.x, -120, 120, 0), y: num(p.y, 0.12, 40, 0.5), z: num(p.z, -120, 120, 0),
      rx: num(p.rx, -50, 50, 0), ry: num(p.ry, -50, 50, 0), rz: num(p.rz, -50, 50, 0),
      bark: kind === 'log' ? true : !!m.bark, sanded: !!m.sanded, fixed: false, glue: []
    };
    room.items.set(it.id, it);
    io.to(room.code).emit('item:add', it);
  });

  socket.on('glue:add', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const it = room.items.get(m.itemId); if (!it) return;
    if (!Array.isArray(m.p) || it.glue.length >= 6) return;
    const wx = num(m.p[0], -200, 200, 0), wy = num(m.p[1], -20, 60, 0), wz = num(m.p[2], -200, 200, 0);
    const loc = invRot({ x: wx - it.x, y: wy - it.y, z: wz - it.z }, it.rx, it.ry, it.rz);
    const s = {
      id: 'g' + (room.nextSpot++),
      x: r2(clamp(loc.x, -0.95, 0.95)), y: r2(clamp(loc.y, -0.95, 0.95)), z: r2(clamp(loc.z, -0.95, 0.95)),
      at: Date.now(), used: false
    };
    it.glue.push(s);
    io.to(room.code).emit('glue:add', { itemId: it.id, spot: s });
  });

  socket.on('glue:scrape', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const it = room.items.get(m.itemId); if (!it) return;
    const i = it.glue.findIndex(s => s.id === m.spotId);
    if (i < 0) return;
    if (it.glue[i].used) return;
    if (dryPct(it.glue[i].at) < 100) return;
    it.glue.splice(i, 1);
    io.to(room.code).emit('glue:scrape', { itemId: it.id, spotId: m.spotId });
  });

  socket.on('glue:stick', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const it = room.items.get(m.itemId); if (!it) return;
    const spot = it.glue.find(s => s.id === m.spotId);
    if (!spot || spot.used || dryPct(spot.at) >= 100) return;
    const p = m.pose || {};
    const kind = m.kind === 'log' ? 'log' : 'piece';
    const it2 = {
      id: 'i' + (room.nextItem++), kind,
      x: num(p.x, -120, 120, 0), y: num(p.y, 0.05, 40, 0.4), z: num(p.z, -120, 120, 0),
      rx: num(p.rx, -50, 50, 0), ry: num(p.ry, -50, 50, 0), rz: num(p.rz, -50, 50, 0),
      bark: kind === 'log' ? true : !!m.bark, sanded: !!m.sanded, fixed: true, glue: []
    };
    spot.used = true;
    it.fixed = true;
    room.items.set(it2.id, it2);
    io.to(room.code).emit('glue:used', { itemId: it.id, spotId: spot.id });
    io.to(room.code).emit('item:add', it2);
  });

  socket.on('nail:stick', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const it = room.items.get(m.itemId); if (!it) return;
    const p = m.pose || {};
    const kind = m.kind === 'log' ? 'log' : 'piece';
    const it2 = {
      id: 'i' + (room.nextItem++), kind,
      x: num(p.x, -120, 120, 0), y: num(p.y, 0.05, 40, 0.4), z: num(p.z, -120, 120, 0),
      rx: num(p.rx, -50, 50, 0), ry: num(p.ry, -50, 50, 0), rz: num(p.rz, -50, 50, 0),
      bark: kind === 'log' ? true : !!m.bark, sanded: !!m.sanded, fixed: true, glue: []
    };
    it.fixed = true;
    room.items.set(it2.id, it2);
    io.to(room.code).emit('item:add', it2);
  });

  socket.on('bench:set', (m) => {
    const room = rooms.get(socket.data.room); if (!room || !m) return;
    const pl = room.players.get(socket.id);
    const st = num(m.stage, 0, 4, -1) | 0;
    if (st < 0) return;
    const cur = room.bench.stage;
    const okTransition = (st === cur + 1) || (st === 0 && cur === 4) || (st === 0 && cur === 1);
    if (!okTransition) return;
    room.bench.stage = st;
    room.bench.by = pl ? pl.id : '';
    io.to(room.code).emit('bench', { stage: st, name: pl ? pl.name : '', by: room.bench.by });
  });

  socket.on('ping:me', (t, ack) => { if (typeof ack === 'function') ack(t); });

  socket.on('disconnect', () => { leaveRoom(socket); });
});

function leaveRoom(socket) {
  const code = socket.data.room;
  if (!code) return;
  socket.data.room = null;
  try { socket.leave(code); } catch (e) { }
  const room = rooms.get(code);
  if (!room) return;
  if (room.players.delete(socket.id)) {
    room.pingVals.delete(socket.id);
    socket.to(code).emit('pleave', { id: socket.id });
  }
  if (room.players.size === 0) {
    clearInterval(room.timers.snap);
    clearInterval(room.timers.stats);
    room.timers.snap = null;
    room.timers.stats = null;
    room.delTimer = setTimeout(() => {
      if (rooms.get(code) === room && room.players.size === 0) {
        rooms.delete(code);
        console.log('room closed:', code);
      }
    }, 120000);
  }
}

server.listen(PORT, () => {
  console.log('Build Simulator server listening on :' + PORT);
});
