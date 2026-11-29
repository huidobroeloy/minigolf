// GameClient methods: Power-up slots: add, use, discard, special move, Return to the Past slot, aerial targeting.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import { POWERUPS } from '../../powerups/registry.js';
import { sfx } from '../../core/audio.js';
import { Targeting } from '../targeting.js';
import { stats } from '../stats.js';
import { MAX_INV, HUNTER_TOOLS } from './constants.js';

export class InventoryMethods {
  // ---------- power-ups ----------
  renderInventory() { this.ui.renderInventory(this.inventory, this.special, { rewind: this.players.get(this.myId)?.out ? null : this.rewindSlot, hunter: this.hunter ? { energy: this.hunter.energy, tools: HUNTER_TOOLS } : null }); }

  /** What's in a slot: 0–2 are the inventory, 'S' is the special move (until it's used), 'H:id' a hunter tool. */
  slotItem(i) {
    if (typeof i === 'string' && i.startsWith('H:')) {
      const id = i.slice(2);
      return this.hunter && this.hunter.energy >= (HUNTER_TOOLS[id] ?? 999) ? id : null;
    }
    if (i === 'S') return this.special && !this.special.used ? this.special.id : null;
    return this.inventory[i];
  }

  consumeSlot(i) {
    if (typeof i === 'string' && i.startsWith('H:')) { this.hunter.energy -= HUNTER_TOOLS[i.slice(2)] ?? 0; this.renderInventory(); sfx.play('use'); return; }
    if (i === 'S') { this.special.used = true; this.renderInventory(); sfx.play('use'); stats.add('specials'); return; }
    this.inventory.splice(i, 1);
    this.renderInventory();
    sfx.play('use');
    stats.add('powerups');
  }

  addPowerup(id, source) {
    if (this.hunter) return;
    if (this.inventory.length >= MAX_INV) {
      this.ui.toast(`Inventory full — ${POWERUPS[id].icon} ${POWERUPS[id].name} discarded`);
      sfx.play('discard');
      return;
    }
    this.inventory.push(id);
    this.renderInventory();
    this.ui.flashSlot(this.inventory.length - 1);
    if (source === 'pickup') { sfx.play('pickup'); this.ui.toast(`${POWERUPS[id].icon} ${POWERUPS[id].name}`); }
  }

  discardSlot(i) {
    if (i === 'S' || !this.inventory[i]) return;
    const id = this.inventory.splice(i, 1)[0];
    this.renderInventory();
    this.ui.toast(`Discarded ${POWERUPS[id].name}`);
    sfx.play('discard');
  }

  useSlot(i) {
    if (i === 'R') return this.rewindShot();
    if (this.hunter && typeof i === 'number') i = `H:${Object.keys(HUNTER_TOOLS)[i]}`; // keys 1–4 are the hunter's tools
    if (this.hunter && i === 'S') i = 'H:swarm';
    if (typeof i === 'string' && i.startsWith('H:') && !this.slotItem(i))
      return this.ui.toast(
        `⚡ Not enough energy (${Math.floor(this.hunter?.energy ?? 0)}/${HUNTER_TOOLS[i.slice(2)]})`,
      );
    if (this.relayWaiting && typeof i === 'number' && ['self', 'aura'].includes(POWERUPS[this.slotItem(i)]?.kind))
      return this.ui.toast('🏃 Wait for your turn with the team ball');
    if (i === 'S' && this.special?.used && this.phase === 'hole') return this.ui.toast('★ Special move already used on this course');
    const id = this.slotItem(i);
    if (!id || this.phase !== 'hole') return;
    if (this.effects.locked) return this.ui.toast('You can\'t skip this ad 📺');
    const def = POWERUPS[id];
    const myActive = this.ball && this.ball.state !== 'holed' && this.ball.state !== 'sinking';
    const consume = () => this.consumeSlot(i);
    if ((def.kind === 'self' || def.kind === 'aura' || def.needSelf) && !myActive) return this.ui.toast('Your ball is already in the cup');
    if (id === 'returnpast' && !this.preShot) return this.ui.toast('Nothing to undo yet — take a shot first');
    if (id === 'firewall' && this.effects.shield) return this.ui.toast('Your Firewall is already up');
    if (def.kind === 'one') {
      const targets = [...this.players.values()].filter((p) => p.id !== this.myId && p.connected !== false && (def.allowHoled || !p.holed));
      if (!targets.length) return this.ui.toast('No valid targets');
      this.cancelAim();
      this.ui.pickTarget(`${def.icon} ${def.name} — choose a player`, targets, (tid) => {
        if (!tid || this.slotItem(i) !== id) return;
        consume();
        this.link.send({ t: 'use', pu: id, target: tid, special: i === 'S' });
      });
      return;
    }
    if (def.aim) { this.cancelAim(); this.startTargeting(id, i); return; }
    consume();
    this.link.send({ t: 'use', pu: id, params: {}, special: i === 'S' });
  }

  // ---------- aerial targeting ----------
  startTargeting(id, slot) {
    if (this.targeting) this.targeting.dispose();
    this.targeting = new Targeting(this, id, slot);
  }

  finishTargeting(params) {
    const t = this.targeting;
    if (!t) return;
    if (t.id === 'arrow') { const p = this.ball.pos; params = { ...params, from: [p.x, p.y, p.z] }; }
    if (t.id === 'telekinesis') {
      const s = this.telekinesisSpot(params.pos);
      if (s.err) { this.ui.toast(s.err); return; }
    }
    if (t.id === 'agent') {
      // pick the monster here, so every client takes over the same one
      const i = this.agentTargetAt(params.pos);
      if (i < 0) { this.ui.toast('👾 Click right next to a monster'); return; }
      params = { ...params, i };
    }
    if (this.slotItem(t.slot) === t.id) {
      this.consumeSlot(t.slot);
      this.link.send({ t: 'use', pu: t.id, params, special: t.slot === 'S', hunter: typeof t.slot === 'string' && t.slot.startsWith('H:') });
    }
    this.cancelTargeting();
  }

  cancelTargeting() {
    if (!this.targeting) return;
    this.targeting.dispose();
    this.targeting = null;
  }
}
