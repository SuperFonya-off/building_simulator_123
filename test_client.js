const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const PORT = 3999;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const srv = spawn(process.execPath, ['server.js'], { env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: ['ignore', 'pipe', 'pipe'] });
let srvOut = '';
srv.stdout.on('data', d => { srvOut += d; });
srv.stderr.on('data', d => { srvOut += d; });

(async () => {
  await wait(900);
  const a = io('http://localhost:' + PORT, { transports: ['websocket'] });
  const b = io('http://localhost:' + PORT, { transports: ['websocket'] });
  const rec = { a: {}, b: {} };
  for (const [n, s] of [['a', a], ['b', b]]) {
    for (const ev of ['init', 'pjoin', 'pleave', 'snap', 'stats', 'tree:hit', 'item:add', 'item:remove', 'glue:add', 'glue:used', 'glue:scrape', 'bench']) {
      s.on(ev, (m) => { rec[n][ev] = rec[n][ev] || []; rec[n][ev].push(m); });
    }
  }
  await Promise.all([new Promise(r => a.on('connect', r)), new Promise(r => b.on('connect', r))]);
  const join = (s, name, room) => new Promise(r => s.timeout(4000).emit('join', { name, room }, (err, res) => { console.log('join', name, err ? 'ERR' : JSON.stringify(res)); r(); }));
  await join(a, 'Тест1', 'ТЕСТ');
  await wait(200);
  a.emit('join', { name: 'Тест1', room: 'ТЕСТ' });
  await wait(200);
  await join(b, 'Тест2', 'ТЕСТ');
  await wait(300);
  const initA = rec.a.init[rec.a.init.length - 1], initB = rec.b.init[rec.b.init.length - 1];
  console.log('trees:', initA.trees.length, 'A players:', initA.players.length, 'B players:', initB.players.length, 'pjoin on A:', rec.a.pjoin ? rec.a.pjoin.length : 0);
  a.emit('st', [1.25, 0, 2.5, 3.14, 1, 5, 2, 0]);
  await wait(250);
  const snaps = rec.b.snap || [];
  console.log('snaps on B:', snaps.length, 'last:', JSON.stringify(snaps[snaps.length - 1].p));
  await new Promise(r => a.emit('ping:me', 42, (t) => { console.log('ping:me ack:', t); r(); }));
  await wait(2600);
  console.log('stats on A:', JSON.stringify(rec.a.stats && rec.a.stats[rec.a.stats.length - 1]));
  // tree chopping
  const treeId = initA.trees[0].id;
  for (let i = 0; i < 6; i++) { a.emit('tree:hit', { id: treeId }); await wait(60); }
  await wait(150);
  const hits = rec.a['tree:hit'] || [];
  const last = hits[hits.length - 1];
  console.log('tree hits on A:', hits.length, 'hp:', last.hp, 'fallen:', last.fallen, 'logs:', last.logs ? last.logs.length : 0, 'cuts:', hits.length);
  const logId = last.logs[0].id;
  const pk = await new Promise(r => a.emit('item:pickup', { id: logId }, (res) => r(res)));
  console.log('pickup log:', JSON.stringify(pk));
  a.emit('item:drop', { kind: 'log', bark: true, sanded: false, pose: { x: 2, y: 0.4, z: 2, rx: 0, ry: 1, rz: 0 } });
  await wait(150);
  const added = (rec.a['item:add'] || [])[rec.a['item:add'].length - 1];
  console.log('item:add after drop:', JSON.stringify(added));
  // glue
  a.emit('glue:add', { itemId: added.id, p: [2, 0.81, 2] });
  await wait(120);
  const ga = (rec.a['glue:add'] || [])[rec.a['glue:add'].length - 1];
  console.log('glue:add:', JSON.stringify(ga));
  a.emit('glue:stick', { itemId: added.id, spotId: ga.spot.id, kind: 'piece', bark: false, sanded: true, pose: { x: 2, y: 1.0, z: 2, rx: 0, ry: 0, rz: 0 } });
  await wait(150);
  console.log('glue:used:', JSON.stringify((rec.a['glue:used'] || [])[rec.a['glue:used'] || []]));
  const glued = (rec.a['item:add'] || [])[rec.a['item:add'].length - 1];
  console.log('glued item fixed:', glued.fixed, 'id:', glued.id);
  const pk2 = await new Promise(r => a.emit('item:pickup', { id: glued.id }, (res) => r(res)));
  console.log('pickup fixed (expect fail):', JSON.stringify(pk2));
  // nail
  b.emit('nail:stick', { itemId: added.id, kind: 'piece', bark: false, sanded: false, pose: { x: 2.2, y: 1.2, z: 2, rx: 0, ry: 0, rz: 0 } });
  await wait(150);
  const nailed = (rec.b['item:add'] || [])[rec.b['item:add'].length - 1];
  console.log('nailed fixed:', nailed.fixed);
  // bench
  for (const st of [2, 1, 3, 4, 0, 1, 2, 3, 4]) { a.emit('bench:set', { stage: st }); await wait(50); }
  console.log('bench events on A:', (rec.a.bench || []).map(x => x.stage).join(','));
  // scrape dried check: fresh glue cannot be scraped
  a.emit('glue:add', { itemId: nailed.id, p: [2.2, 1.41, 2] });
  await wait(100);
  const ga2 = (rec.a['glue:add'] || [])[rec.a['glue:add'].length - 1];
  a.emit('glue:scrape', { itemId: nailed.id, spotId: ga2.spot.id });
  await wait(120);
  console.log('scrape fresh glue (expect 0 events):', (rec.a['glue:scrape'] || []).length);
  // disconnect
  b.close();
  await wait(300);
  console.log('pleave on A:', JSON.stringify(rec.a.pleave));
  console.log('stats players after B leave:', JSON.stringify((rec.a.stats || [])[rec.a.stats.length - 1]));
  a.close();
  await wait(200);
  console.log('--- server log ---\n' + srvOut.trim());
  srv.kill();
  process.exit(0);
})().catch(e => { console.error('TEST FAIL', e); console.log(srvOut); srv.kill(); process.exit(1); });
