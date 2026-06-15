/* ===========================================================
   The Lost Library — a tiny top-down RPG (vanilla JS canvas)
   - Mira (female) is the hero; Theo (male) follows as an NPC.
   - Grid-based collision with an in-browser editor (press B).
   =========================================================== */

const WORLD = 1024;
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

/* ---------- Assets ---------- */
function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Failed to load ' + src));
    img.src = src;
  });
}
const assets = {};
const COLLISION = window.COLLISION;       // { bg1:{grid,cell,door}, bg2:{...} }
const CELL = COLLISION ? COLLISION.bg1.cell : 8;
const SAVE_KEY = 'ydl_collision_v2';

/* Mutable per-room grids (arrays of char arrays) so the editor can paint. */
const grids = {};
function loadGrids() {
  let src = null;
  try { src = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (_) {}
  for (const bg of ['bg1', 'bg2']) {
    const rows = (src && src[bg] && src[bg].grid) ? src[bg].grid : COLLISION[bg].grid;
    grids[bg] = rows.map((r) => r.split(''));
  }
}

/* ---------- Rooms ---------- */
const MAPS = {
  hall: {
    name: 'The Reading Hall',
    bg: 'bg1',
    door: { to: 'study', spawn: { x: 490, y: 620 } },
    books: [ { x: 252, y: 518 }, { x: 716, y: 518 }, { x: 468, y: 778 } ],
  },
  study: {
    name: 'The Quiet Study',
    bg: 'bg2',
    door: { to: 'hall', spawn: { x: 496, y: 262 } },
    books: [ { x: 714, y: 300 }, { x: 302, y: 440 } ],
  },
};

/* ---------- State ---------- */
const game = {
  state: 'play', room: 'hall',
  startTime: 0, collected: 0, total: 0, debug: false,
};

const START = { x: 468, y: 838 };

// Hero (player-controlled) and the follower NPC share this shape.
function makeChar(charKey, drawH) {
  return { charKey, drawH, x: START.x, y: START.y, facing: 1, animTime: 0, moving: false };
}
const player = Object.assign(makeChar('female', 92), {
  speed: 2.8, footHalfW: 10, footH: 10, doorCooldown: 0,
});
const npc = makeChar('male', 90);

// Breadcrumb trail the NPC follows (keeps it on walked-on, walkable ground).
let trail = [];
const FOLLOW_GAP = 52;      // how far behind the hero the NPC trails (px)
const CRUMB_DIST = 5;       // spacing between breadcrumbs (px)

const keys = {};
window.addEventListener('keydown', (e) => {
  ensureAudio();
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (k === 'c') toggleEditor();
  if (k === 'enter' && game.debug) { e.preventDefault(); saveCollision(); }
  if (k === 'r' && game.debug) resetCollision();
  if (k === '[' && game.debug) setBrush(brush - 1);
  if (k === ']' && game.debug) setBrush(brush + 1);
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
});
window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

/* ---------- Audio (all synthesized, no files needed) ---------- */
let audioCtx = null, ambienceOn = false;

// Browsers need a user gesture before audio can play.
function ensureAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if (!ambienceOn) { startAmbience(); ambienceOn = true; }
  } catch (_) {}
}

function noiseBuffer(dur, brown) {
  const n = Math.floor(audioCtx.sampleRate * dur);
  const buf = audioCtx.createBuffer(1, n, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * w) / 1.02; data[i] = last * 3.5; }
    else data[i] = w;
  }
  return buf;
}

// Soft paper rustle (also used for the pickup sound).
function paperSound(dur = 0.32, vol = 0.25) {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  for (let k = 0; k < 2; k++) {
    const src = audioCtx.createBufferSource(); src.buffer = noiseBuffer(dur, false);
    const bp = audioCtx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.value = 2400 + Math.random() * 1600; bp.Q.value = 0.8;
    const hp = audioCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1100;
    const g = audioCtx.createGain();
    const st = t + k * 0.07;
    g.gain.setValueAtTime(0.0001, st);
    g.gain.exponentialRampToValueAtTime(vol, st + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
    src.connect(bp).connect(hp).connect(g).connect(audioCtx.destination);
    src.start(st); src.stop(st + dur);
  }
}

// Gentle chime for the victory moment.
function chime() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [660, 990, 1320].forEach((f, i) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + i * 0.1);
    g.gain.exponentialRampToValueAtTime(0.22, t + i * 0.1 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.1 + 0.4);
    o.connect(g).connect(audioCtx.destination);
    o.start(t + i * 0.1); o.stop(t + i * 0.1 + 0.42);
  });
}

// Quiet library room tone + faint clock tick + occasional distant page turn.
function startAmbience() {
  const src = audioCtx.createBufferSource();
  src.buffer = noiseBuffer(2.2, true); src.loop = true;
  const lp = audioCtx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 430;
  const g = audioCtx.createGain(); g.gain.value = 0.06;
  src.connect(lp).connect(g).connect(audioCtx.destination); src.start();

  const tick = () => {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), gg = audioCtx.createGain();
    o.type = 'square'; o.frequency.value = 1700;
    gg.gain.setValueAtTime(0.0001, t);
    gg.gain.exponentialRampToValueAtTime(0.012, t + 0.004);
    gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(gg).connect(audioCtx.destination); o.start(t); o.stop(t + 0.06);
  };
  setInterval(tick, 1000);

  const flutter = () => { paperSound(0.5, 0.05); setTimeout(flutter, 7000 + Math.random() * 9000); };
  setTimeout(flutter, 6000);
}

/* ---------- Collision ---------- */
function curBg() { return MAPS[game.room].bg; }
function curDoor() { return COLLISION[curBg()].door; }

function rectsOverlap(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}
function footBox(x, y) {
  return { x: x - player.footHalfW, y: y - player.footH, w: player.footHalfW * 2, h: player.footH };
}
function cellWalkable(px, py) {
  const g = grids[curBg()];
  const gx = (px / CELL) | 0, gy = (py / CELL) | 0;
  if (gx < 0 || gy < 0 || gy >= g.length || gx >= g[0].length) return false;
  return g[gy][gx] === '1';
}
// The feet footprint must be entirely on walkable cells.
function canStand(x, y) {
  const w = player.footHalfW, h = player.footH;
  const pts = [
    [x - w, y - h], [x + w, y - h], [x - w, y], [x + w, y],
    [x, y - h], [x, y], [x - w, y - h / 2], [x + w, y - h / 2],
  ];
  for (const [px, py] of pts) if (!cellWalkable(px, py)) return false;
  return true;
}

/* ---------- Update ---------- */
function update(dt) {
  if (game.state !== 'play') return;

  let dx = 0, dy = 0;
  if (keys['arrowleft'] || keys['a']) dx -= 1;
  if (keys['arrowright'] || keys['d']) dx += 1;
  if (keys['arrowup'] || keys['w']) dy -= 1;
  if (keys['arrowdown'] || keys['s']) dy += 1;

  player.moving = (dx || dy) !== 0;
  if (player.moving) {
    if (dx && dy) { const inv = Math.SQRT1_2; dx *= inv; dy *= inv; }
    if (dx < 0) player.facing = -1;
    if (dx > 0) player.facing = 1;
    const nx = player.x + dx * player.speed;
    const ny = player.y + dy * player.speed;
    if (canStand(nx, player.y)) player.x = nx;      // slide along walls
    if (canStand(player.x, ny)) player.y = ny;
    player.animTime += dt * 0.013;
    pushCrumb();
  } else {
    player.animTime += dt * 0.004;
  }

  updateNpc(dt);

  if (player.doorCooldown > 0) player.doorCooldown -= dt;
  checkDoors();
  checkBooks();
}

function pushCrumb() {
  const last = trail[trail.length - 1];
  if (!last || (last.x - player.x) ** 2 + (last.y - player.y) ** 2 > CRUMB_DIST * CRUMB_DIST) {
    trail.push({ x: player.x, y: player.y });
    if (trail.length > 400) trail.shift();
  }
}

function updateNpc(dt) {
  // Aim for a breadcrumb ~FOLLOW_GAP behind the hero.
  let target = null, acc = 0;
  for (let i = trail.length - 1; i > 0; i--) {
    acc += Math.hypot(trail[i].x - trail[i - 1].x, trail[i].y - trail[i - 1].y);
    if (acc >= FOLLOW_GAP) { target = trail[i - 1]; break; }
  }
  if (!target) { npc.moving = false; npc.animTime += dt * 0.004; return; }

  const ddx = target.x - npc.x, ddy = target.y - npc.y;
  const dist = Math.hypot(ddx, ddy);
  if (dist > 4) {
    const step = Math.min(player.speed, dist);
    npc.x += (ddx / dist) * step;
    npc.y += (ddy / dist) * step;
    if (ddx < -0.5) npc.facing = -1;
    if (ddx > 0.5) npc.facing = 1;
    npc.moving = true;
    npc.animTime += dt * 0.013;
  } else {
    npc.moving = false;
    npc.animTime += dt * 0.004;
  }
}

function checkDoors() {
  if (player.doorCooldown > 0) return;
  const d = curDoor();
  const f = footBox(player.x, player.y);
  if (rectsOverlap(f.x, f.y, f.w, f.h, d[0], d[1], d[2], d[3])) {
    const exit = MAPS[game.room].door;
    game.room = exit.to;
    player.x = exit.spawn.x; player.y = exit.spawn.y;
    player.doorCooldown = 700;
    // bring the follower along, just behind the hero
    npc.x = exit.spawn.x; npc.y = exit.spawn.y + 24;
    trail = [{ x: player.x, y: player.y }];
    document.getElementById('roomLabel').textContent = MAPS[game.room].name;
  }
}

function checkBooks() {
  for (const b of MAPS[game.room].books) {
    if (b.taken) continue;
    const dxp = b.x - player.x, dyp = b.y - (player.y - 16);
    if (dxp * dxp + dyp * dyp < 34 * 34) {
      b.taken = true; game.collected++; paperSound();
      document.getElementById('bookCount').textContent = game.collected;
      if (game.collected >= game.total) win();
    }
  }
}

/* ---------- Render ---------- */
function draw(now) {
  ctx.clearRect(0, 0, WORLD, WORLD);
  const map = MAPS[game.room];
  ctx.drawImage(assets[map.bg], 0, 0, WORLD, WORLD);

  const bob = Math.sin(now / 300) * 5;
  const paper = assets.paper;
  const pw = 26, ph = pw * (paper.height / paper.width);
  for (const b of map.books) {
    if (b.taken) continue;
    ctx.save();
    ctx.translate(b.x, b.y + bob);
    ctx.shadowColor = 'rgba(255,232,150,.9)';
    ctx.shadowBlur = 22;
    ctx.drawImage(paper, -pw / 2, -ph / 2, pw, ph);
    ctx.restore();
  }

  // draw whoever is "further back" (smaller y) first
  const order = [player, npc].sort((a, b) => a.y - b.y);
  for (const o of order) drawCharacter(o);

  if (game.debug) drawDebug();
}

function drawCharacter(o) {
  const img = assets[o.charKey];
  const h = o.drawH, w = h * (img.width / img.height);
  const t = o.animTime;
  let hop = 0, sx = 1, sy = 1, lean = 0;
  if (o.moving) {
    hop = Math.abs(Math.sin(t)) * 7;
    sx = 1 + Math.sin(t * 2) * 0.05;
    sy = 1 - Math.sin(t * 2) * 0.06;
    lean = Math.sin(t) * 0.05;
  } else {
    sy = 1 + Math.sin(t) * 0.015;
    sx = 1 - Math.sin(t) * 0.01;
  }
  const shScale = 1 - hop / 30;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.30)';
  ctx.beginPath();
  ctx.ellipse(o.x, o.y - 3, w * 0.30 * shScale, 8 * shScale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // blink reaction: fade out-and-in twice when clicked
  let alpha = 1;
  if (o.blinkStart != null) {
    const e = performance.now() - o.blinkStart;
    if (e > 560) o.blinkStart = null;
    else for (const [s, d] of [[40, 150], [260, 150]])
      if (e >= s && e < s + d) alpha = 1 - Math.sin(Math.PI * (e - s) / d) * 0.85;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(o.x, o.y - hop);
  ctx.rotate(lean);
  ctx.scale(o.facing * sx, sy);
  ctx.drawImage(img, -w / 2, -h, w, h);
  ctx.restore();
}

function drawDebug() {
  const g = grids[curBg()];
  ctx.fillStyle = 'rgba(255,40,40,.32)';
  for (let gy = 0; gy < g.length; gy++)
    for (let gx = 0; gx < g[0].length; gx++)
      if (g[gy][gx] !== '1') ctx.fillRect(gx * CELL, gy * CELL, CELL, CELL);
  const dr = curDoor();
  ctx.fillStyle = 'rgba(80,160,255,.45)';
  ctx.fillRect(dr[0], dr[1], dr[2], dr[3]);
  const f = footBox(player.x, player.y);
  ctx.strokeStyle = '#3cf';
  ctx.strokeRect(f.x, f.y, f.w, f.h);
}

/* ---------- Collision editor ---------- */
let brush = 2;            // brush radius in cells
let painting = 0;        // 0 none, 1 block, 2 erase

function toggleEditor() {
  game.debug = !game.debug;
  document.getElementById('editor').classList.toggle('hidden', !game.debug);
  canvas.classList.toggle('editing', game.debug);
  setBrush(brush);
}
function setBrush(n) {
  brush = Math.max(0, Math.min(8, n));
  document.getElementById('brushSize').textContent = brush;
}
function eventToWorld(e) {
  const r = canvas.getBoundingClientRect();
  return [ (e.clientX - r.left) / r.width * WORLD, (e.clientY - r.top) / r.height * WORLD ];
}
function paintAt(wx, wy, block) {
  const g = grids[curBg()];
  const cx = (wx / CELL) | 0, cy = (wy / CELL) | 0;
  for (let dy = -brush; dy <= brush; dy++)
    for (let dx = -brush; dx <= brush; dx++) {
      const gx = cx + dx, gy = cy + dy;
      if (gx >= 0 && gy >= 0 && gy < g.length && gx < g[0].length)
        g[gy][gx] = block ? '0' : '1';
    }
}
canvas.addEventListener('contextmenu', (e) => { if (game.debug) e.preventDefault(); });
canvas.addEventListener('mousedown', (e) => {
  ensureAudio();
  if (!game.debug) {
    // click the follower (Theo) to make him blink
    if (e.button === 0) {
      const [wx, wy] = eventToWorld(e);
      if (hitsNpc(wx, wy)) npc.blinkStart = performance.now();
    }
    return;
  }
  e.preventDefault();
  painting = e.button === 2 ? 2 : 1;
  const [wx, wy] = eventToWorld(e);
  paintAt(wx, wy, painting === 1);
});

function hitsNpc(wx, wy) {
  const img = assets[npc.charKey];
  const w = npc.drawH * (img.width / img.height);
  return wx > npc.x - w * 0.55 && wx < npc.x + w * 0.55 &&
         wy > npc.y - npc.drawH && wy < npc.y + 10;
}
canvas.addEventListener('mousemove', (e) => {
  if (!game.debug || !painting) return;
  const [wx, wy] = eventToWorld(e);
  paintAt(wx, wy, painting === 1);
});
window.addEventListener('mouseup', () => {
  if (painting) { painting = 0; persistLocal(); status('Edited (auto-saved to this browser). Press S to download.'); }
});

function collisionObject() {
  const obj = {};
  for (const bg of ['bg1', 'bg2'])
    obj[bg] = { grid: grids[bg].map((r) => r.join('')), cell: CELL, door: COLLISION[bg].door };
  return obj;
}
function persistLocal() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(collisionObject())); } catch (_) {}
}
function saveCollision() {
  persistLocal();
  const text = 'window.COLLISION = ' + JSON.stringify(collisionObject()) + ';\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  a.download = 'collision-data.js';
  a.click();
  status('Saved. Replace assets/collision-data.js with the download to keep it permanently.');
}
function resetCollision() {
  localStorage.removeItem(SAVE_KEY);
  for (const bg of ['bg1', 'bg2']) grids[bg] = COLLISION[bg].grid.map((r) => r.split(''));
  status('Reset to the original generated collision.');
}
function status(msg) { document.getElementById('editStatus').textContent = msg; }

/* ---------- Flow ---------- */
function startGame() {
  game.room = 'hall';
  game.collected = 0;
  game.total = Object.values(MAPS).reduce((n, m) => n + m.books.length, 0);
  game.startTime = performance.now();
  for (const m of Object.values(MAPS)) m.books.forEach((b) => (b.taken = false));

  player.x = START.x; player.y = START.y; player.facing = 1; player.animTime = 0;
  player.doorCooldown = 400;
  npc.x = START.x; npc.y = START.y + 30; npc.facing = 1; npc.animTime = 0;
  trail = [{ x: START.x, y: START.y }];

  game.state = 'play';
  document.getElementById('bookCount').textContent = '0';
  document.getElementById('bookTotal').textContent = game.total;
  document.getElementById('roomLabel').textContent = MAPS[game.room].name;
  document.getElementById('winScreen').classList.add('hidden');
  document.getElementById('hud').classList.remove('hidden');
}

function win() {
  game.state = 'win';
  chime();
  const secs = Math.round((performance.now() - game.startTime) / 1000);
  document.getElementById('winStats').textContent =
    `All ${game.total} torn notes assembled into one book — in ${secs}s.`;
  document.getElementById('hud').classList.add('hidden');
  document.getElementById('winScreen').classList.remove('hidden');
}

document.getElementById('restartBtn').addEventListener('click', startGame);

/* ---------- Loop ---------- */
let last = performance.now();
function loop(now) {
  const dt = Math.min(now - last, 50); last = now;
  update(dt);
  draw(now);
  requestAnimationFrame(loop);
}

(async function boot() {
  try {
    if (!COLLISION) throw new Error('collision-data.js missing');
    loadGrids();
    const [bg1, bg2, male, female, paper] = await Promise.all([
      loadImage('assets/bg1.png'), loadImage('assets/bg2.png'),
      loadImage('assets/male.png'), loadImage('assets/female.png'),
      loadImage('assets/paper.png'),
    ]);
    assets.bg1 = bg1; assets.bg2 = bg2; assets.male = male; assets.female = female;
    assets.paper = paper;
    startGame();
    requestAnimationFrame(loop);
  } catch (err) {
    document.body.innerHTML =
      '<p style="color:#f3e6cf;padding:40px;font-family:sans-serif">' +
      'Could not start. Make sure the <code>assets/</code> folder sits next to ' +
      'index.html.<br><br>' + err.message + '</p>';
  }
})();
