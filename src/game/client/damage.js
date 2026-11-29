// GameClient methods: Life points, monster hits, the XANA-eye weak point, vaporize and freeze.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';
import { sfx } from '../../core/audio.js';
import { stats } from '../stats.js';
import { EYE_SIDE, WEAK_SPEED, WEAK_PROOF } from './constants.js';

export class DamageMethods {
  // ---------- XANA's monsters ----------
  onMonsterHit(kind, dmg = 20) {
    const e = this.effects;
    if (this.oddShield && (dmg > 0 || kind === 'vaporize' || kind === 'freeze' || kind === 'guardian' || kind === 'xanafy' || kind === 'venom')) {
      this.oddShield = false;
      this.oddShieldUsed = this.def.sector;
      this.ui.bigToast('🛡️ ODD\'S SHIELD', 'it blocked the hit', 'good');
      sfx.play('bumper');
      return;
    }
    if (this.coreShield && (dmg > 0 || kind === 'vaporize' || kind === 'freeze' || kind === 'guardian' || kind === 'xanafy' || kind === 'venom')) {
      this.coreShield = false;
      this.ui.bigToast('💠 CORE SHIELD', 'it absorbed the hit', 'good');
      sfx.play('bumper');
      return;
    }
    if (['venom', 'freeze', 'xanafy', 'shark'].includes(kind)) this.ui.comms.say(kind);
    if (kind !== 'vaporize' && dmg > 0) this.damageLP(dmg);
    switch (kind) {
      case 'venom':
        e.pending.venom = true; e.applyBallMods();
        this.ui.toast('🟢 Hornet venom: your next shot is weaker and shakier');
        sfx.play('debuff');
        break;
      case 'freeze':
        this.freezeBall(3, 'ice', 'a Blok');
        break;
      case 'xanafy':
        e.pending.xanafied = true; e.applyBallMods();
        this.ui.bigToast('🔴 XANA-FIED', 'the Scyphozoa scrambled your controls for one shot', 'bad');
        sfx.play('debuff');
        break;
      case 'vaporize':
        this.lp = 0;
        this.showLP(0, 100);
        this.vaporize();
        break;
      case 'guardian':
        this.freezeBall(4, 'guardian', 'a Guardian');
        break;
      case 'grip':
        this.ui.toast('🦑 The Kalamar\'s pincers have your ball!');
        break;
      case 'marabounta':
        if (!this.maraToastT || this.simTime - this.maraToastT > 6) {
          this.maraToastT = this.simTime;
          this.ui.toast('🌿 The Marabounta is eating your ball! Get it out');
        }
        break;
      case 'stomp':
        this.ui.toast('🗿 The Kolossus stomped you!');
        this.cam.shake = Math.max(this.cam.shake, 1.0);
        break;
      case 'magma':
        this.ui.toast('🌋 Hit by a magma bomb!');
        this.cam.shake = Math.max(this.cam.shake, 0.7);
        break;
      case 'ninja':
        this.ui.toast('🥷 Slashed by a Ninja!');
        sfx.play('wall', 4);
        break;
      case 'mine':
        this.ui.toast('💣 A Manta mine went off!');
        this.cam.shake = Math.max(this.cam.shake, 0.6);
        break;
      case 'shark':
        this.ui.toast('🦈 Rammed by a Shark!');
        sfx.play('wall', 4);
        break;
      default:
        sfx.play('wall', 3);
    }
  }

  /** Lyoko life points: monster hits cost the show's values; at 0 you're devirtualized. */
  damageLP(dmg) {
    if (!this.ball || this.ball.state === 'holed' || this.falling) return;
    const before = this.lp ?? 100;
    this.lp = Math.max(0, before - dmg);
    this.showLP(this.lp, dmg);
    if (this.lp <= 0) {
      this.ui.bigToast('💥 DEVIRTUALIZED', 'your life points hit zero · +1 stroke', 'bad');
      this.vaporize(true);
    } else if (this.lp <= 30 && before > 30) {
      this.ui.toast('⚠️ Life points low! One more hit and you\'re devirtualized');
      this.ui.comms.say('lowLP', {}, { force: true });
      sfx.play('beep');
    } else this.ui.comms.say('hit', { lp: this.lp });
  }

  /**
   * The XANA eye is every monster's weak point: ram one with a fast ball (over WEAK_SPEED) and it's
   * devirtualized for 20 s (+5 LP). Your client only, like the monsters' attacks on your ball.
   */
  checkWeakPoints(ball) {
    if (ball.state !== 'moving' || ball.mods.ghost) return;
    const v = ball.vel;
    const speed = Math.hypot(v.x, v.z);
    if (speed < 1.5) return;
    const fast = speed >= WEAK_SPEED;
    const t = this.course.time ?? 0;
    for (const m of this.course.monsters) {
      if (m.slashed || !m.model?.visible || WEAK_PROOF.has(m.spec.type)) continue;
      if (!fast && m.spec.type !== 'creeper') continue;
      const p = m.model.position;
      if (Math.hypot(ball.pos.x - p.x, ball.pos.z - p.z) > 0.95 + ball.radius || Math.abs(ball.pos.y - p.y) > 1.4) continue;
      // the eye's side: in front (+1) or on the back (-1) of the way it faces
      const side = EYE_SIDE[m.spec.type];
      if (side) {
        const ry = m.model.rotation.y, dx = ball.pos.x - p.x, dz = ball.pos.z - p.z, d = Math.hypot(dx, dz) || 1;
        if (((dx * Math.sin(ry) + dz * Math.cos(ry)) / d) * side < 0.2) {
          if (!this.eyeHintT || t - this.eyeHintT > 10) {
            this.eyeHintT = t;
            this.ui.toast(side > 0 ? '👁️ Hit it in the eye: from the front!' : '👁️ Its eye is on its back!');
          }
          continue;
        }
      }
      this.effects.cutOut(m, t, 20, '#ff2a2a');
      this.healLP(5);
      sfx.play('jackpot');
      this.ui.toast(`🎯 Right in the eye! ${m.spec.type[0].toUpperCase() + m.spec.type.slice(1)} devirtualized · +5 LP`);
      stats.add('slashed');
    }
  }

  /** The LP bar, plus the red danger screen when one more hit would devirtualize you. */
  showLP(lp, delta = 0) {
    this.ui.setLP(lp, delta);
    const live = this.ball && this.ball.state !== 'holed' && this.ball.state !== 'sinking' && this.phase === 'hole';
    document.body.classList.toggle('lp-critical', !!live && lp > 0 && lp <= (this.maxHit ?? 20));
    this.sendState(true);
  }

  healLP(n) {
    this.lp = Math.min(100, (this.lp ?? 100) + n);
    this.showLP(this.lp, -n);
  }

  /** The Megatank's beam: the ball is vaporized, +1 stroke, back to the last safe spot. */
  vaporize(quiet = false) {
    const b = this.ball;
    if (b && b.state !== 'holed') { this.ui.comms.say('vaporized', {}, { force: true }); stats.add('devirt'); }
    if (!b || b.state === 'holed' || b.state === 'sinking' || this.falling) return;
    this.endTrip();
    const fid = ++this.fallId;
    this.falling = true;
    const p = b.mesh.position.clone();
    this.dissolve.burst(p, '#ff3b1f', { r: b.radius, n: 72 });
    for (let i = 0; i < 24; i++) {
      this.effects.particles?.spawn({
        pos: [p.x + (Math.random() - 0.5) * 0.3, p.y + Math.random() * 0.3, p.z + (Math.random() - 0.5) * 0.3],
        vel: [(Math.random() - 0.5) * 3, 1 + Math.random() * 3, (Math.random() - 0.5) * 3],
        color: i % 3 ? '#ff3b1f' : '#ffd0c0',
        size: 0.13,
        life: 1.1,
        gravity: 1,
      });
    }
    b.state = 'gone';
    b.body.setEnabled(false);
    b.mesh.visible = false;
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.cancelAim();
    this.addStrokes(1);
    this.stat('vaporized');
    sfx.play('splash');
    if (!quiet) this.ui.bigToast('☢️ VAPORIZED', 'XANA devirtualized your ball · +1 stroke', 'bad');
    this.sendState(true);
    setTimeout(() => {
      if (this.ball !== b || fid !== this.fallId) return;
      this.falling = false;
      b.respawnAtSafe();
      this.lp = 100;
      this.showLP(100);
      this.cam.snapTo(b.mesh.position);
      this.virtualize(b.mesh.position);
      this.onRest();
    }, 1000);
  }

  // ---------- Freeze / Lyoko Guardian ----------
  freezeBall(secs, kind, fromName) {
    const b = this.ball;
    if (!b || b.state === 'holed' || b.state === 'sinking') return;
    this.cancelAim();
    b.frozen = true;
    this.frozenUntil = performance.now() + secs * 1000;
    if (this.iceBlock) this.scene.remove(this.iceBlock);
    const g = new THREE.Group();
    if (kind === 'guardian') {
      g.add(
        new THREE.Mesh(
          new THREE.SphereGeometry(0.55, 24, 16),
          new THREE.MeshPhysicalMaterial({
            color: '#f4f8ff',
            transparent: true,
            opacity: 0.35,
            roughness: 0.1,
            transmission: 0.4,
            depthWrite: false,
          }),
        ),
      );
      for (let i = 0; i < 2; i++) {
        const r = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.015, 6, 40), new THREE.MeshBasicMaterial({ color: '#ff2a2a' }));
        r.rotation.x = Math.PI / 2 + i * 0.9;
        g.add(r);
      }
    } else {
      g.add(
        new THREE.Mesh(
          new THREE.BoxGeometry(0.62, 0.62, 0.62),
          new THREE.MeshPhysicalMaterial({
            color: '#bfeaff',
            transparent: true,
            opacity: 0.55,
            roughness: 0.05,
            depthWrite: false,
          }),
        ),
      );
    }
    g.userData.kind = kind;
    this.iceBlock = g;
    this.scene.add(g);
    sfx.play('debuff');
    this.ui.bigToast(kind === 'guardian' ? '🔮 TRAPPED IN A GUARDIAN' : '🧊 FROZEN', `${fromName} · ${secs} s`, 'bad');
  }

  unfreeze() {
    if (!this.ball?.frozen) return;
    this.ball.frozen = false;
    this.frozenUntil = 0;
    if (this.iceBlock) {
      const p = this.iceBlock.position;
      for (let i = 0; i < 30; i++)
        this.effects.particles?.spawn({
          pos: [p.x, p.y, p.z],
          vel: [(Math.random() - 0.5) * 3, Math.random() * 3, (Math.random() - 0.5) * 3],
          color: this.iceBlock.userData.kind === 'guardian' ? '#ffffff' : '#bfeaff',
          size: 0.12,
          life: 0.8,
          gravity: 6,
        });
      this.scene.remove(this.iceBlock);
      this.iceBlock = null;
    }
    sfx.play('stick');
  }

  updateFrozen(t) {
    if (!this.iceBlock) return;
    this.iceBlock.position.copy(this.ball.mesh.position);
    this.iceBlock.rotation.y = this.iceBlock.userData.kind === 'guardian' ? t * 1.5 : 0;
    if (performance.now() > this.frozenUntil) this.unfreeze();
  }
}
