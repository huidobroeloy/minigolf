// GameClient methods: Ball trails, cup celebrations, ace fireworks and confetti.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';
import { sfx } from '../../core/audio.js';
import { trailParticle } from '../stats.js';

export class CelebrationMethods {
  /** Glowing dotted trail behind fast balls (yours and the ghosts'). */
  trail(p, color, r, style = 'default') {
    this.effects.particles?.spawn(trailParticle(style, p, color, r, this.simTime ?? 0));
  }

  /** Rings in the player's colour rise out of the cup, sparkles burst, the flag spins. */
  cupCelebration(color, isGhost, at = null) {
    const c = at || this.course.cup;
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    for (let i = 0; i < 4; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.03, 6, 36), mat);
      r.rotation.x = Math.PI / 2;
      g.add(r);
    }
    g.position.set(c.x, c.y, c.z);
    this.scene.add(g);
    (this.celebrations ||= []).push({ g, mat, t: 0 });
    for (let i = 0; i < (isGhost ? 20 : 40); i++) {
      const a = Math.random() * Math.PI * 2;
      this.effects.particles?.spawn({
        pos: [c.x, c.y + 0.1, c.z],
        vel: [Math.cos(a) * 1.6, 2 + Math.random() * 3, Math.sin(a) * 1.6],
        color: i % 2 ? color : '#ffffff',
        size: 0.14,
        life: 1.1,
        gravity: 2,
      });
    }
    this.course.towerFor(this.course.nearestCup(c))?.userData.flash(this.simTime);
    if (!isGhost) this.cam.dist = Math.max(2.2, this.cam.dist * 0.75);
  }

  updateCelebrations(dt) {
    if (!this.celebrations) return;
    for (const c of this.celebrations) {
      c.t += dt;
      c.g.children.forEach((r, i) => {
        const k = Math.max(0, c.t - i * 0.12);
        r.position.y = k * 1.8;
        r.scale.setScalar(1 + k * 0.8);
      });
      c.mat.opacity = Math.min(c.maxOp ?? 0.9, Math.max(0, 0.9 - c.t * 0.6));
    }
    this.celebrations = this.celebrations.filter((c) => { if (c.t > 1.6) { this.scene.remove(c.g); return false; } return true; });
  }

  /** Hole-in-one: a tower-style pillar of light and fireworks over the cup. */
  aceFireworks() {
    const c = this.ball?.sinkCup || this.course.cup;
    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.5, 16, 32, 1, true),
      new THREE.MeshBasicMaterial({
        color: this.me.color,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    pillar.position.set(c.x, c.y + 7, c.z);
    this.scene.add(pillar);
    (this.celebrations ||= []).push({ g: pillar, mat: pillar.material, t: -1.2, maxOp: 0.28 });
    for (let burst = 0; burst < 5; burst++) {
      setTimeout(() => {
        if (!this.course) return;
        const h = 3 + Math.random() * 3, ox = (Math.random() - 0.5) * 3, oz = (Math.random() - 0.5) * 3;
        const cols = ['#ffd24d', '#ff4dc4', '#4dfff3', this.me.color, '#ffffff'];
        for (let i = 0; i < 50; i++) {
          const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI - Math.PI / 2, s = 3 + Math.random() * 2;
          this.effects.particles?.spawn({
            pos: [c.x + ox, c.y + h, c.z + oz],
            vel: [Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + 1, Math.sin(a) * Math.cos(e) * s],
            color: cols[burst % cols.length],
            size: 0.2,
            life: 1.4,
            gravity: 3,
            drag: 0.8,
          });
        }
        sfx.play('bumper');
      }, burst * 260);
    }
  }

  confetti(n) {
    const c = this.ball?.sinkCup || this.course.cup;
    const cols = ['#ff4d4d', '#ffd24d', '#3ddc84', '#4da6ff', '#ff4dc4', '#ffffff'];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 5;
      this.effects.particles?.spawn({
        pos: [c.x, c.y + 0.3, c.z],
        vel: [Math.cos(a) * s * 0.5, 4 + Math.random() * 6, Math.sin(a) * s * 0.5],
        color: cols[i % cols.length],
        size: 0.18,
        life: 2.2,
        gravity: 7,
        drag: 0.6,
      });
    }
  }
}
