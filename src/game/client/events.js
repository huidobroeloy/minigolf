// GameClient methods: Seeded hole events: XANA boss on the green and the Marabounta takeover.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';
import { BALL_R } from '../../physics/ball.js';
import { pointInPoly } from '../../course/geometry.js';
import { loop } from '../../holes/helpers.js';
import { RNG } from '../../core/rng.js';
import { sfx } from '../../core/audio.js';

export class EventMethods {
  /** Boss event: the boss walks in on a seeded loop round the green (never within 3 of a cup). */
  spawnBoss() {
    const ev = this.bossEvent, co = this.course, def = this.def;
    ev.spawned = true;
    const rng = new RNG(ev.seed);
    const cups = [def.cup, ...(def.cups || [])];
    const farFromCups = (x, z) => cups.every((c) => Math.hypot(x - c[0], z - c[2]) >= 3);
    const clearOfCups = (a, b2) => cups.every((c) => {
      const dx = b2[0] - a[0], dz = b2[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const k = Math.max(0, Math.min(1, ((c[0] - a[0]) * dx + (c[2] - a[1]) * dz) / L2));
      return Math.hypot(c[0] - a[0] - dx * k, c[2] - a[1] - dz * k) >= 2.5;
    });
    // the green: the floor the cup is on
    const green = co.floors.find((f) => pointInPoly(def.cup[0], def.cup[2], f.poly) && Math.abs(f.y - def.cup[1]) < 0.6) || co.floors[0];
    const pts = [];
    for (let tries = 0; tries < 400 && pts.length < 5; tries++) {
      const xs = green.poly.map((p) => p[0]), zs = green.poly.map((p) => p[1]);
      const x = rng.range(Math.min(...xs), Math.max(...xs)), z = rng.range(Math.min(...zs), Math.max(...zs));
      if (!pointInPoly(x, z, green.poly) || !farFromCups(x, z)) continue;
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ox, oz]) => !pointInPoly(x + ox, z + oz, green.poly))) continue;
      if (pts.length && !clearOfCups(pts[pts.length - 1], [x, z])) continue; // it walks straight between them
      pts.push([x, z]);
    }
    while (pts.length > 2 && !clearOfCups(pts[pts.length - 1], pts[0])) pts.pop(); // and back to the start
    if (pts.length < 2 || !clearOfCups(pts[pts.length - 1], pts[0])) return; // nowhere to walk on this green: XANA keeps it home
    const y = green.y, name = { kolossus: 'Kolossus', scyphozoa: 'giant Scyphozoa', megatanks: 'Megatank swarm' }[ev.kind];
    if (ev.kind === 'kolossus') co.addMonster({ type: 'kolossusRoam', path: loop(pts, 0.8, y), boss: true });
    if (ev.kind === 'scyphozoa') {
      const r = def.route, g = r && r.length >= 2 ? r[r.length - 2] : [def.tee[0], def.tee[2]];
      const gy = co.floorYAt(g[0], g[1]) ?? def.tee[1];
      co.addMonster({ type: 'scyphozoa', path: loop(pts, 1.0, y + 3.4), scale: 1.8, period: 6, grab: [g[0], gy + 0.3, g[1]], boss: true });
    }
    if (ev.kind === 'megatanks') for (let k = 0; k < 3; k++) co.addMonster({ type: 'megatank', path: loop(pts, 1.1, y, k / 3), boss: true });
    sfx.play('siren');
    this.cam.shake = Math.max(this.cam.shake, 0.8);
    this.ui.bigToast('⚠️ XANA ATTACK', `a ${name} is coming onto the green!`, 'bad');
    this.ui.comms.say('boss', { boss: name }, { force: true });
  }

  /** The Marabounta takeover: it hatches, cuts down XANA's monsters as it reaches them, and engulfs a ball left in it. */
  stepSwarm(dt) {
    const sw = this.swarm, t = this.simTime;
    if (!sw.warned && t >= sw.ev.at - 2) {
      sw.warned = true;
      sfx.play('siren');
      this.cam.shake = Math.max(this.cam.shake, 0.5);
      this.ui.bigToast('🌑 MARABOUNTA', 'Jérémie’s program is out of control: beat it to the tower!', 'bad');
      this.ui.comms.say('swarm', {}, { force: true });
    }
    if (t < sw.ev.at) return;
    // it destroys XANA's monsters without discrimination (bosses shrug it off)
    for (const m of this.course.monsters) {
      if (m.slashed || m.spec?.boss || m.spec?.type === 'fang' || !m.model) continue;
      const p = m.model.position;
      if (sw.covered(p.x, p.z, t)) this.effects.cutOut(m, t, 9999, '#ff2a55');
    }
    const b = this.ball;
    if (!b || this.falling || this.swarmedOut || this.relayWaiting || this.hunter) return;
    if (b.state !== 'idle' && b.state !== 'moving') { this.swarmT = 0; return; }
    if (sw.full(t)) return this.swarmOut();
    // a rolling ball can cross it (slowly); one that sits in it for 2 s is engulfed
    const p = b.pos, y = this.course.floorYAt(p.x, p.z);
    const onIt = y != null && p.y - y < 0.5 && sw.covered(p.x, p.z, t);
    if (!onIt || b.state === 'moving') { this.swarmT = 0; return; }
    if (this.swarmT === 0) this.ui.toast('🌑 The Marabounta is engulfing your ball: shoot!');
    this.swarmT += dt;
    if (this.swarmT > 2) this.swarmDevirt();
  }

  /** Engulfed: devirtualized (+1, life points back to 100) and rematerialized just ahead of the tide. */
  swarmDevirt() {
    const b = this.ball, sw = this.swarm;
    this.swarmT = 0;
    const at = sw.spawnAhead(this.simTime);
    if (!at) return this.swarmOut();
    this.endTrip();
    const fid = ++this.fallId;
    this.falling = true;
    this.dissolve.burst(b.mesh.position, '#ff2a55', { r: b.radius, n: 72 });
    b.state = 'gone';
    b.body.setEnabled(false);
    b.mesh.visible = false;
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.cancelAim();
    this.addStrokes(1);
    this.lp = 100;
    this.showLP(100);
    this.stat('swarmed');
    sfx.play('debuff');
    this.ui.bigToast('🌑 ENGULFED', 'The Marabounta devirtualized you · Jérémie put you back ahead of it · +1', 'bad');
    this.sendState(true);
    setTimeout(() => {
      if (this.ball !== b || fid !== this.fallId) return;
      this.falling = false;
      const p = sw.spawnAhead(this.simTime) || at;
      b.place(new THREE.Vector3(p[0], p[1] + BALL_R + 0.02, p[2]));
      this.cam.snapTo(b.mesh.position);
      this.virtualize(b.mesh.position);
      this.onRest();
    }, 900);
  }

  /** The tide reached the tower before you: you're out of this hole (scored like running out of time). */
  swarmOut() {
    const b = this.ball;
    if (this.swarmedOut || !b) return;
    this.swarmedOut = true;
    this.endTrip();
    this.dissolve.burst(b.mesh.position, '#ff2a55', { r: b.radius, n: 72 });
    this.sendState(true);
    b.state = 'gone';
    b.body.setEnabled(false);
    b.mesh.visible = false;
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.cancelAim();
    this.link.send({ t: 'swarmed' });
    this.ui.bigToast('🌑 SWALLOWED', 'The Marabounta covered the whole sector before you reached the tower', 'bad');
  }
}
