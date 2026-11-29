// GameClient methods: Per-hole roles: XANA hunter, team relay turns (who shoots, who waits).
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';
import { sfx } from '../../core/audio.js';

export class RoleMethods {
  /** XANA hunter (no ball: tools and energy instead) and Team relay (one ball per team, turns). */
  applyRoles(m) {
    const mine = m.players?.find((q) => q.id === this.myId);
    this.relayShot = false;
    this.relayWaiting = false;
    this.hunter = mine?.hunter && !this.playoff ? { energy: 60 } : null;
    this.relayTurns = !this.playoff ? m.relay || null : null;
    if (this.hunter) {
      this.hideMyBall();
      this.special = null;
      this.rewindSlot = null;
      this.renderInventory();
      setTimeout(() => this.ui.bigToast('👁️ XANA HUNTER', 'no ball for you this course: possess monsters and lay traps (keys 1–4)', 'good'), 1800);
      return;
    }
    const hunter = m.players?.find((q) => q.hunter);
    if (hunter) setTimeout(() => this.ui.toast(`👁️ ${hunter.name} is XANA's hunter this course`), 1800);
    const tm = this.relayTurns?.[mine?.team];
    if (tm) {
      if (tm.shooter === this.myId) this.relayTakeOver(tm.p, tm.k, false);
      else this.relayWait(tm.shooter);
    }
  }

  /** My ball is out of play (relay teammate's turn, or I'm the hunter). */
  hideMyBall() {
    const b = this.ball;
    if (!b) return;
    b.state = 'gone';
    b.mesh.visible = false;
    b.body.setEnabled(false);
    this.sendState(true);
  }

  relayWait(shooter) {
    this.relayWaiting = true;
    this.hideMyBall();
    this.spectate = shooter;
    if (shooter && shooter !== this.myId) this.ui.setHint(`🏃 Team relay: ${this.nameOf(shooter)} is shooting your team's ball`);
  }

  /** My turn in the relay: the team ball is mine, where my teammate left it. */
  relayTakeOver(p, strokes, announce = true) {
    const b = this.ball;
    this.relayWaiting = false;
    this.spectate = null;
    if (typeof strokes === 'number') { this.strokes = strokes; this.ui.setStrokes(this.strokes, this.def.par); }
    b.body.setEnabled(true);
    b.mesh.visible = true;
    if (p) b.place(new THREE.Vector3(p[0], p[1] + 0.02, p[2]));
    b.state = 'idle';
    this.preShot = null;
    this.cam.snapTo(b.mesh.position);
    if (announce) {
      this.ui.bigToast(
        '🏃 YOUR TURN',
        `the team ball is yours · ${this.strokes} stroke${this.strokes === 1 ? '' : 's'} so far`,
        'good',
      );
      sfx.play('beep');
    }
    this.sendState(true);
  }
}
