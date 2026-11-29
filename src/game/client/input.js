// GameClient methods: Mouse, touch and keyboard: aiming, the power drag, camera, hotkeys.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';
import { sfx } from '../../core/audio.js';
import { MAX_INV, EMOTES } from './constants.js';

export class InputMethods {
  // ---------- input ----------
  bindInput() {
    const inp = this.input;
    const tactical = () => this.cam.mode === 'tactical';
    this.disposers.push(inp.on('pointerdown', (e) => {
      sfx.unlock();
      if (this.phase !== 'hole') return;
      if (this.flyover) { this.skipFlyover(); return; }
      if (inp.pointers.size >= 2) {
        this.cancelAim();
        this.rotating = true;
        if (this.targeting) this.targeting.dragging = false;
        this.pinch = this.pinchDist();
        return;
      }
      if (this.targeting && e.button === 0) { this.targeting.down(e); return; }
      if (this.agentCtl && e.button === 0) { this.agentCtl.joy = { sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 }; return; }
      if (e.button === 2) this.rightDown = { x: e.clientX, y: e.clientY };
      if (e.button === 0 && this.canShoot()) {
        this.aim = { sx: e.clientX, sy: e.clientY, power: 0 };
      } else if (e.button === 0 || e.button === 2 || e.button === 1) {
        this.rotating = true;
      }
    }));
    this.disposers.push(inp.on('pointermove', (e, p) => {
      if (this.targeting && this.course && inp.pointers.size < 2 && !(p && p.button === 2)) this.targeting.move(e);
      if (!p) return;
      if (this.agentCtl?.joy) { this.agentCtl.joy.dx = e.clientX - this.agentCtl.joy.sx; this.agentCtl.joy.dy = e.clientY - this.agentCtl.joy.sy; return; }
      const ts = this.effects.timeScale();
      if (inp.pointers.size >= 2 && tactical()) {
        const d = this.pinchDist();
        if (this.pinch && d) this.cam.tacZoom(this.pinch / d);
        this.pinch = d;
        this.cam.pan((p.dx || 0) * 0.5, (p.dy || 0) * 0.5);
        return;
      }
      if (inp.pointers.size >= 2 && this.cam.view === 'aerial') {
        const d = this.pinchDist();
        if (this.pinch && d) this.cam.aerialZoom(this.pinch / d);
        this.pinch = d;
        this.cam.aerialPan((p.dx || 0) * 0.5, (p.dy || 0) * 0.5);
        return;
      }
      const inv = this.effects.has('xanafied') ? 1 : -1; // XANA flips your controls
      if (this.aim) {
        if (!this.canShoot()) { this.cancelAim(); return; }
        // full power always arrives before the screen edge, wherever you pressed (phones!)
        const h = window.innerHeight;
        const room = inv > 0 ? this.aim.sy : h - this.aim.sy; // Possession flips it: drag up
        const range = Math.max(70, Math.min(220, h * 0.22, room * 0.8));
        let pw = (e.clientY - this.aim.sy) / range;
        if (inv > 0) pw = -pw;
        if (this.effects.has('stun')) pw += Math.sin(performance.now() / 95) * 0.3; // the bar won't sit still
        this.aim.power = Math.max(0, Math.min(1, pw));
        this.cam.rotate(inv * (p.dx || 0) * 0.0022 * ts);
        this.ui.setPower(this.aim.power);
      } else if (this.rotating) {
        if (tactical()) this.cam.pan(p.dx || 0, p.dy || 0);
        else if (this.cam.view === 'aerial') this.cam.aerialPan(p.dx || 0, p.dy || 0);
        else {
          this.cam.rotate(inv * (p.dx || 0) * 0.006 * ts);
          this.cam.tilt((p.dy || 0) * 0.004 * ts);
        }
      }
    }));
    this.disposers.push(inp.on('pointerup', (e) => {
      if (this.targeting && e.button === 0 && inp.pointers.size === 0) this.targeting.up(e);
      if (e.button === 2 && this.rightDown && this.targeting) {
        // a right click without dragging cancels targeting (the item is kept)
        if (Math.hypot(e.clientX - this.rightDown.x, e.clientY - this.rightDown.y) < 6) this.cancelTargeting();
      }
      this.rightDown = null;
      if (this.agentCtl) this.agentCtl.joy = null;
      if (this.aim) {
        const pw = this.aim.power;
        this.cancelAim();
        if (pw > 0.03) this.shoot(pw);
      }
      if (inp.pointers.size === 0) { this.rotating = false; this.pinch = null; }
    }));
    this.disposers.push(inp.on('wheel', (e) => {
      if (tactical()) this.cam.tacZoom(e.deltaY > 0 ? 1.12 : 0.89);
      else if (this.cam.view === 'aerial') this.cam.aerialZoom(e.deltaY > 0 ? 1.12 : 0.89);
      else this.cam.zoom(e.deltaY > 0 ? 1.1 : 0.9);
    }));
    this.disposers.push(inp.on('keydown', (e) => this.onKey(e)));
    this.disposers.push(inp.on('keyup', (e) => {
      this.agentCtl?.keys.delete(e.code);
      if (e.code === 'Space' && this.spaceCharge) {
        const pw = this.spaceCharge.power;
        this.cancelAim();
        if (pw > 0.03) this.shoot(pw);
      }
    }));
  }

  pinchDist() {
    const pts = [...this.input.pointers.values()];
    return pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : null;
  }

  onKey(e) {
    sfx.unlock();
    if (this.flyover && this.phase === 'hole') { this.skipFlyover(); return; }
    if (e.code === 'KeyH') return this.ui.toggleHelp();
    if (e.code === 'KeyM') return this.app.toggleMute();
    if (e.code === 'Escape') {
      if (this.targeting) return this.cancelTargeting();
      if (this.agentCtl) { this.endAgent(); return this.ui.toast('👾 You let the monster go'); }
      if (this.possessing) { this.endPossessing(); return this.ui.toast('👁️ You let go'); }
      if (this.cam.mode === 'tactical') { this.cam.mode = 'chase'; return; }
      if (this.ui.overlayOpen && !this.effects.locked && !this.falling) return this.ui.closeOverlay();
      if (this.aim || this.spaceCharge) return this.cancelAim();
      return this.ui.toggleSettings();
    }
    if (this.phase !== 'hole') return;
    if (
      this.agentCtl &&
      ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)
    ) {
      this.agentCtl.keys.add(e.code);
      return;
    }
    const digit = { Digit1: 0, Digit2: 1, Digit3: 2, Numpad1: 0, Numpad2: 1, Numpad3: 2, Digit4: 'S', Numpad4: 'S', Digit5: 'R', Numpad5: 'R' }[e.code];
    if (digit !== undefined) return e.shiftKey ? this.discardSlot(digit) : this.useSlot(digit);
    if (e.code === 'KeyC') return this.cycleView();
    const emo = { Digit7: 0, Digit8: 1, Digit9: 2, Digit0: 3 }[e.code];
    if (emo !== undefined && performance.now() - this.lastEmote > 1200) {
      this.lastEmote = performance.now();
      return this.link.send({ t: 'emote', e: EMOTES[emo] });
    }
    if (e.code === 'Tab') return this.cycleSpectate();
    if (e.code === 'Space' && this.canShoot() && !this.aim) {
      this.spaceCharge = { t: 0, power: 0 };
    }
    if (this.debug) {
      if (e.code === 'KeyP') this.ui.debugGrant((id) => { this.inventory.length >= MAX_INV && this.inventory.shift(); this.addPowerup(id, 'debug'); });
      if (e.code === 'KeyK' && this.ball) {
        const c = this.course.cup;
        this.ball.place(
          new THREE.Vector3(c.x - Math.sin(this.cam.yaw) * 1.5, c.y + 0.25, c.z - Math.cos(this.cam.yaw) * 1.5),
        );
      }
      if (e.code === 'KeyL' && this.ball) {
        const p = this.ball.pos;
        console.log('ball', p.x.toFixed(2), p.y.toFixed(2), p.z.toFixed(2), 'yaw', this.cam.yaw.toFixed(3));
      }
    }
  }
}
