// GameClient methods: XANA's Agent (steering a monster) and XANA Possession (taking someone's shot).
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import { AGENT_PROOF } from '../../monsters/index.js';
import { sfx } from '../../core/audio.js';

export class AgentMethods {
  // ---------- XANA's Agent ----------
  /** Index of the monster nearest q that the Agent can take over (within 2.5), or -1. */
  agentTargetAt(q) {
    let best = -1, bd = 2.5;
    const t = this.course.time ?? 0;
    this.course.monsters.forEach((m, i) => {
      if (m.slashed || AGENT_PROOF.has(m.spec.type) || (m.agent && t < m.agent.until)) return;
      const s = m.model.position, d = Math.hypot(s.x - q[0], s.z - q[2]);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  startAgent(i, m) {
    this.cancelAim();
    const p = m.agent.pos;
    // fliers keep their height above the floor
    const fy = this.course.floorYAt(p.x, p.z);
    this.agentCtl = { i, m, keys: new Set(), joy: null, alt: fy === null ? 0 : p.y - fy, sent: 0 };
    this.ui.bigToast('👾 YOU ARE XANA\'S AGENT', 'WASD / arrows or drag to steer · 12 s · Esc to stop', 'good');
  }

  endAgent() {
    if (!this.agentCtl) return;
    const m = this.agentCtl.m;
    if (m.agent) m.agent.until = Math.min(m.agent.until, this.course.time ?? 0);
    this.link.send({ t: 'agentPos', i: this.agentCtl.i, p: { ...m.agent?.pos }, end: 1 });
    this.agentCtl = null;
  }

  /** Drive the monster: keys move it relative to the camera, a drag works like a joystick. */
  steerAgent(dt) {
    const a = this.agentCtl, m = a.m, t = this.course.time ?? 0;
    if (!m.agent || t >= m.agent.until || m.slashed) { this.agentCtl = null; this.ui.toast('👾 The monster slips back to XANA'); return; }
    const k = a.keys;
    let fx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let fz = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    if (a.joy) { fx = Math.max(-1, Math.min(1, a.joy.dx / 60)); fz = Math.max(-1, Math.min(1, -a.joy.dy / 60)); }
    const L = Math.hypot(fx, fz);
    if (L > 0.1) {
      const yaw = this.cam.yaw, sp = 3.2 * Math.min(1, L) * dt;
      const dx = (Math.sin(yaw) * fz - Math.cos(yaw) * fx) / L * sp, dz = (Math.cos(yaw) * fz + Math.sin(yaw) * fx) / L * sp;
      const p = m.agent.pos, nx = p.x + dx, nz = p.z + dz;
      const fy = this.course.floorYAt(nx, nz);
      // stays on the course: no walking off edges or up cliffs
      if (fy !== null && Math.abs(fy + a.alt - p.y) < 1.2) m.agent.pos = { x: nx, y: fy + a.alt, z: nz, ry: Math.atan2(dx, dz) };
    }
    a.sent += dt;
    if (a.sent > 1 / 15) { a.sent = 0; this.link.send({ t: 'agentPos', i: a.i, p: m.agent.pos }); }
  }

  // ---------- XANA Possession ----------
  /** I'm XANA: aim from my victim's ball and take their next shot. */
  startPossessing(target) {
    this.cancelAim();
    this.possessing = { target, until: performance.now() + 15000, yaw0: this.cam.yaw };
    this.ui.setPossessing?.(this.nameOf(target));
    this.ui.bigToast('👁️ YOU ARE XANA', `aim and shoot for ${this.nameOf(target)} · 15 s`, 'good');
  }

  endPossessing() {
    if (!this.possessing) return;
    this.possessing = null;
    this.ui.setPossessing?.(null);
  }

  /** XANA has my ball: I can't shoot until it fires (or 15 s pass and it fires at random). */
  becomePossessed(from, fromName) {
    this.cancelAim();
    this.possessedBy = from;
    this.possessedUntil = performance.now() + 15500;
    this.ui.bigToast('👁️ POSSESSED', `${fromName} controls your ball`, 'bad');
    sfx.play('debuff');
  }

  endPossessed() {
    this.possessedBy = null;
    this.possessedUntil = 0;
    delete this.effects.pending.possession;
    this.effects.applyBallMods();
  }

  /** XANA's shot arrives (or time ran out): fire it on my ball as soon as it's still. */
  onPossessShot(m) {
    if (!this.possessedBy || !this.ball || this.ball.state === 'holed') return;
    this.possessQueued = m;
  }

  updatePossession() {
    if (this.possessing && performance.now() > this.possessing.until) { this.endPossessing(); this.ui.toast('👁️ Possession over'); }
    if (!this.possessedBy) return;
    const b = this.ball;
    if (!b || b.state === 'holed' || b.state === 'sinking') return this.endPossessed();
    if (!this.possessQueued && performance.now() > this.possessedUntil) {
      this.possessQueued = { yaw: Math.random() * Math.PI * 2, power: 0.3 + Math.random() * 0.5, random: true };
    }
    if (this.possessQueued && b.state === 'idle' && !this.falling && !b.frozen) {
      const q = this.possessQueued;
      this.possessQueued = null;
      this.endPossessed();
      this.cam.yaw = q.yaw;
      this.fireShot(q.yaw, Math.max(0.05, Math.min(1, q.power)));
      this.ui.bigToast('👁️ XANA SHOT FOR YOU', q.random ? 'nobody aimed… it went somewhere' : 'hope you like where it went', 'bad');
    }
  }
}
