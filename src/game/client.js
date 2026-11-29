import * as THREE from 'three';
import { HOLES, SECTOR_NAMES, worldCupLength } from '../holes/index.js';
import { Physics, FIXED_DT } from '../physics/world.js';
import { Ball, BALL_R, aimWobble } from '../physics/ball.js';
import { buildCourse } from '../course/builder.js';
import { ChaseCam, VIEWS, VIEW_INFO } from '../camera/chaseCam.js';
import { Ghosts } from './ghosts.js';
import { Pickups } from './pickups.js';
import { EffectManager } from '../powerups/effects.js';
import { POWERUPS, SPECIALS } from '../powerups/registry.js';
import { DAMAGE } from '../monsters/attacks.js';
import { rollMonsters } from '../holes/monsterRoll.js';
import { rollBoss } from '../holes/bossEvent.js';
import { rollSwarm } from '../holes/swarmEvent.js';
import { MarabountaSwarm } from '../monsters/swarm.js';
import { scoreName, savePrefs } from '../ui/ui.js';
import { sfx } from '../core/audio.js';
import { music } from '../core/music.js';
import { soundtrack } from '../core/soundtrack.js';
import { makeLabel } from '../fx/models.js';
import { Scanner } from './scanner.js';
import { Finale } from './finale.js';
import { TowerTrip } from '../fx/towerCup.js';
import { Weather } from '../fx/weather.js';
import { Dissolve } from '../fx/dissolve.js';
import { stats } from './stats.js';
import { season } from './season.js';
import { XanaFinale } from './xanaFinale.js';
import { characterByColor } from './characters.js';
import { emojiTexture } from '../fx/particles.js';
import { mixin } from './client/mixin.js';
import { RoleMethods } from './client/roles.js';
import { FlyoverMethods } from './client/flyover.js';
import { EventMethods } from './client/events.js';
import { CelebrationMethods } from './client/celebrations.js';
import { DamageMethods } from './client/damage.js';
import { AgentMethods } from './client/agent.js';
import { InventoryMethods } from './client/inventory.js';
import { InputMethods } from './client/input.js';
import { EMOTES, HUNTER_TOOLS, HUNTER_REGEN } from './client/constants.js';

export { EMOTES } from './client/constants.js';

const SEND_INTERVAL = 1 / 15;
// a ball still moving this many seconds after the shot is stopped (see watchStuck)
const AUTO_STOP = 15;
// Telekinesis: how far it moves your ball, and how close to a cup it may drop it
const TK_REACH = 1;
const TK_CUP = 1.5;

export class GameClient {
  constructor(app, link, me, { debug = false, isHost = false } = {}) {
    this.app = app;
    this.renderer = app.renderer;
    this.scene = app.renderer.scene;
    this.ui = app.ui;
    this.input = app.input;
    this.link = link;
    this.me = me;
    this.debug = debug;
    this.isHostPage = isHost;
    this.myId = null;
    this.players = new Map();
    this.phase = 'connecting';
    this.inventory = [];
    this.cam = new ChaseCam(this.renderer.camera);
    this.ghosts = new Ghosts(this.scene);
    this.ghosts.onTrail = (p, color, r, id) => this.trail(p, color, r, this.players.get(id)?.trail);
    this.effects = new EffectManager(this);
    this.dissolve = new Dissolve(this.scene);
    this.sendTimer = 0;
    this.simTime = 0;
    this.aim = null; // {sx, sy, power}
    this.spaceCharge = null;
    this.rotating = false;
    this.targeting = null;
    this.fallId = 0;
    this.trip = null;
    this.preShot = null;
    this.spectate = null;
    this.lastBeep = 99;
    this.disposers = [];
    this.emotes = [];
    this.lastEmote = 0;
    this.makeAimLine();

    link.onMessage = (m) => this.onMessage(m);
    link.onClose = () => this.app.onDisconnect();
    link.send({ t: 'join', name: me.name, color: me.color, token: app.token, trail: app.ui.prefs.trail || 'default' });
    this.bindInput();
    this.ui.on({
      use: (i) => this.useSlot(i),
      discard: (i) => this.discardSlot(i),
      toggleCam: () => this.cycleView(),
      spectate: () => this.cycleSpectate(),
      cancelTarget: () => this.cancelTargeting(),
      start: () => this.link.send({ t: 'start', intro: this.app.ui.prefs.intro !== false }),
      trail: (k) => this.link.send({ t: 'trail', trail: k }),
      team: (team) => this.link.send({ t: 'team', team }),
      settings: (s) => this.link.send({ t: 'settings', settings: s }),
      pick: (color) => this.link.send({ t: 'pick', color }),
      skip: () => this.link.send({ t: 'skip' }),
      tick: () => sfx.play('roulette'),
    });
  }

  // ---------- helpers ----------
  nameOf(id) { return id === this.myId ? 'You' : this.players.get(id)?.name ?? '???'; }

  positionOf(id) {
    if (id === this.myId) return this.ball && this.ball.state !== 'holed' ? this.ball.mesh.position : null;
    return this.ghosts.position(id);
  }

  get isHost() { return !!this.players.get(this.myId)?.host; }

  canShoot() {
    if (this.playoff && this.strokes >= 1) return false;
    if (this.possessing) return !this.flyover && this.phase === 'hole' && !this.targeting && this.cam.mode === 'chase' && !this.ui.overlayOpen;
    if (this.possessedBy || this.ball?.frozen || this.agentCtl) return false;
    return (
      !this.flyover &&
      this.phase === 'hole' &&
      this.ball &&
      this.ball.state === 'idle' &&
      !this.effects.locked &&
      !this.targeting &&
      this.cam.mode === 'chase' &&
      !this.ui.overlayOpen &&
      !this.falling
    );
  }

  // ---------- network ----------
  onMessage(m) {
    switch (m.t) {
      case 'track':
        soundtrack.receive(m);
        break;
      case 'welcome':
        this.myId = m.you;
        this.code = m.code;
        this.me.color = m.color;
        break;
      case 'lobby': {
        this.lobby = m;
        for (const p of m.players) this.upsertPlayer(p);
        const mine = m.players.find((p) => p.id === this.myId);
        if (mine) this.me.color = mine.color;
        if (this.phase === 'connecting' || this.phase === 'lobby' || (this.phase === 'final' && m.phase === 'lobby')) {
          this.phase = 'lobby';
          if (!m.solo) this.ui.showLobby(m, this.myId);
          else if (m.phase === 'lobby') this.link.send({ t: 'start', intro: this.app.ui.prefs.intro !== false });
        }
        break;
      }
      case 'reject':
        this.app.leave(m.reason);
        break;
      case 'matchStart':
        this.inventory = [];
        this.plan = m.plan;
        if (m.intro) {
          this.ui.setScreen('');
          this.app.startIntro({
            players: m.players || [...this.players.values()],
            firstHole: m.plan[0],
            isHost: this.isHost,
            onSkip: () => this.link.send({ t: 'skipIntro' }),
          });
        } else this.ui.showVS(m.players || [...this.players.values()]);
        break;
      case 'hole':
        this.app.endIntro();
        this.loadHole(m);
        break;
      case 'st': {
        const p = this.players.get(m.id);
        if (p) { p.strokes = m.k; }
        this.ghosts.setState(m.id, m);
        this.playersDirty = true;
        break;
      }
      case 'picked': {
        const it = this.pickups?.take(m.pid, this.simTime);
        if (it) this.effects.burst(it.pos, it.cat);
        if (m.by === this.myId && m.pu) this.addPowerup(m.pu, 'pickup');
        break;
      }
      case 'respawn': {
        const it = this.pickups?.respawn(m.pid, m.cat, this.simTime);
        if (it) this.effects.burst(it.pos, it.cat);
        break;
      }
      case 'fx':
        this.effects.apply(m);
        break;
      case 'turn': {
        if (this.relayTurns?.[m.team]) Object.assign(this.relayTurns[m.team], { shooter: m.shooter, p: m.p, k: m.k });
        if (m.team !== this.players.get(this.myId)?.team || this.phase !== 'hole' || this.ball?.state === 'holed') break;
        if (m.shooter === this.myId) this.relayTakeOver(m.p, m.k);
        else this.relayWait(m.shooter);
        break;
      }
      case 'xanaAttack':
        this.effects.xanaAttack(m);
        break;
      case 'agentPos': {
        const mo = this.course?.monsters[m.i];
        if (mo?.agent && mo.agent.by === m.id) {
          mo.agent.target = m.p;
          if (m.end) mo.agent.until = Math.min(mo.agent.until, this.course.time ?? 0);
        }
        break;
      }
      case 'draft':
        // wait for the course's map screen to clear before asking
        clearTimeout(this.draftT);
        this.draftT = setTimeout(() => this.ui.pickDraft(m.options, (pu) => this.link.send({ t: 'draftPick', pu })), this.ui.mapOpen ? 4300 : 300);
        break;
      case 'drafted':
        this.addPowerup(m.pu, 'draft');
        this.ui.bigToast(`${POWERUPS[m.pu].icon} ${POWERUPS[m.pu].name}`, 'drafted for this course', 'good');
        break;
      case 'gift':
        if (m.pu) { this.addPowerup(m.pu, 'steal'); this.ui.bigToast('🦝 Got it!', `stole ${POWERUPS[m.pu].name} from ${this.nameOf(m.from)}`, 'good'); }
        else this.ui.toast(`${this.nameOf(m.from)} had nothing to steal`);
        break;
      case 'refund':
        // a refunded special move goes back to the ★ slot, not the inventory; a hunter tool, to the energy bar
        if (m.hunter && this.hunter) { this.hunter.energy = Math.min(100, this.hunter.energy + (HUNTER_TOOLS[m.pu] ?? 0)); this.renderInventory(); }
        else if (m.special && this.special?.id === m.pu && this.special.used) { this.special.used = false; this.renderInventory(); }
        else this.addPowerup(m.pu, 'refund');
        this.ui.toast(m.reason);
        break;
      case 'holed': {
        const p = this.players.get(m.id);
        if (p) { p.holed = true; p.strokes = m.strokes; }
        this.playersDirty = true;
        if (m.id === this.myId && this.relayWaiting) {
          // Team relay: a teammate holed our ball
          this.relayWaiting = false;
          this.strokes = m.strokes;
          this.ui.setStrokes(this.strokes, this.def.par);
          this.ball.state = 'holed';
          this.ui.bigToast('🏃 TEAM HOLED OUT', `${m.strokes} stroke${m.strokes === 1 ? '' : 's'}`, 'good');
          this.ui.setHint('Your team is in! · <kbd>Tab</kbd> to spectate');
        }
        if (m.id !== this.myId) {
          this.ui.feed(`${p?.name} holed out in ${m.strokes}${m.hio ? ' — HOLE IN ONE!' : ''}`);
          if (this.course) this.cupCelebration(p?.color || '#ffffff', true, this.course.nearestCup(this.ghosts.lastPos(m.id)));
        }
        break;
      }
      case 'emote':
        this.showEmote(m.id, m.e);
        break;
      case 'feed':
        this.ui.feed(m.text);
        break;
      case 'possessShot':
        this.onPossessShot(m);
        break;
      case 'rejoined':
        this.ui.feed(`${m.name} reconnected`);
        break;
      case 'resume':
        // we reconnected mid-hole: keep the strokes we already had
        if (this.ball && this.phase === 'hole') {
          this.strokes = m.strokes || 0;
          this.ui.setStrokes(this.strokes, this.def.par);
          if (m.holed) {
            this.ball.state = 'holed';
            this.ball.mesh.visible = false;
            this.ball.body.setEnabled(false);
            this.ui.setHint('You already holed out · <kbd>Tab</kbd> to spectate');
          }
          this.ui.toast('Reconnected — welcome back!');
        }
        break;
      case 'left':
        this.ghosts.remove(m.id);
        if (this.players.get(m.id)) this.players.get(m.id).connected = false;
        this.ui.feed(`${m.name} left`);
        this.playersDirty = true;
        break;
      case 'holeEnd':
        this.endHole(m);
        break;
      case 'final': {
        this.phase = 'final';
        this.teardownHole();
        this.ui.hideHud();
        this.ui.setScreen('');
        const winners = m.winnerId ? m.standings.filter((p) => p.id === m.winnerId) : m.standings.slice(0, 1);
        stats.add('matches');
        // in Teams every member of the winning side gets the win
        const won = m.teams ? !!m.teams[0]?.members.includes(this.myId) : winners[0]?.id === this.myId;
        if (won) { stats.add('wins'); if (characterByColor(this.me.color)?.id === 'xana') stats.add('xanaWins'); }
        if ((m.plan?.length ?? 0) >= worldCupLength()) stats.add('worldcups');
        // the host's browser keeps the season: every finished multiplayer match
        if (this.isHost && !this.lobby?.solo && m.standings.length > 1)
          season.record(m, {
            format: this.lobby?.settings?.course,
            pars: (m.plan || []).map((i) => HOLES[i]?.par ?? 0),
            ids: (m.plan || []).map((i) => HOLES[i]?.id),
          });
        // XANA won: the catastrophic ending instead of the tower being saved
        const xanaWins = m.teams ? m.teams[0]?.team === 'xana' : characterByColor(winners[0]?.color)?.id === 'xana';
        const show = () => {
          this.finale = null;
          this.app.showBackdrop();
          this.ui.showScoreboard({
            players: m.standings,
            plan: m.plan,
            holeNo: m.plan.length - 1,
            myId: this.myId,
            final: true,
            isHost: this.isHost,
            tiebreak: m.tiebreak,
            xana: xanaWins,
            teams: m.teams,
          });
        };
        this.app.hideBackdrop();
        music.play(xanaWins ? 'xana' : 'finale');
        const F = xanaWins ? XanaFinale : Finale;
        this.finale = new F(this.app, winners, () => { music.play('menu'); show(); });
        break;
      }
    }
  }

  upsertPlayer(p) {
    const cur = this.players.get(p.id) || {};
    this.players.set(p.id, { ...cur, ...p });
    if (this.phase === 'hole' && p.id !== this.myId && p.connected !== false) this.ghosts.ensure(this.players.get(p.id));
    this.playersDirty = true;
  }

  // ---------- hole lifecycle ----------
  teardownHole() {
    this.cancelAim();
    document.body.classList.remove('lp-critical');
    this.weather?.dispose();
    this.weather = null;
    for (const c of this.celebrations || []) this.scene.remove(c.g);
    this.celebrations = [];
    for (const em of this.emotes) this.scene.remove(em.s);
    this.emotes = [];
    if (this.virt) { this.scene.remove(this.virt.g); this.virt = null; }
    this.dissolve.clear();
    if (this.swarm) { this.swarm.dispose(); this.swarm = null; }
    if (this.targeting) { this.targeting.dispose(); this.targeting = null; }
    this.endTrip(true);
    if (this.towerTrip) { this.towerTrip.dispose(); this.towerTrip = null; }
    if (this.scanner) { this.scanner.dispose(); this.scanner = null; }
    this.agentCtl = null;
    this.preShot = null;
    this.clearMarkers();
    this.effects.clear();
    this.ghosts.clear();
    if (this.course) { this.course.dispose(); this.course = null; }
    if (this.ball) { this.ball.dispose(); this.ball = null; }
    if (this.physics) { this.physics.dispose(); this.physics = null; }
    this.pickups = null;
    this.aimGroup.visible = false;
    if (this.iceBlock) { this.scene.remove(this.iceBlock); this.iceBlock = null; }
    this.possessing = null; this.possessedBy = null; this.possessQueued = null;
    this.ui.setPossessing?.(null);
  }

  loadHole(m) {
    this.teardownHole();
    this.app.hideBackdrop();
    // this match's monsters: the sector's typical ones plus a few guests, the same on every client
    const def = rollMonsters(HOLES[m.index], m.seed ?? 1);
    this.def = def;
    // ~1 hole in 6: XANA sends a boss in after 20 s (the same boss, path and timing on every client)
    this.bossEvent = m.playoff ? null : rollBoss(def, m.seed ?? 1);
    // ~1 hole in 8 in the green sectors: the Marabounta takes the whole hole over (never with a boss)
    const swarmEv = m.playoff ? null : rollSwarm(def, m.seed ?? 1);
    this.swarmT = 0;
    this.swarmedOut = false;
    this.holeMsg = m;
    this.phase = 'hole';
    this.playoff = m.playoff || null;
    this.playoffSent = false;
    for (const p of m.players) this.upsertPlayer(p);
    this.physics = new Physics();
    this.course = buildCourse(def, this.physics, this.scene);
    this.swarm = swarmEv ? new MarabountaSwarm(swarmEv, def, this.course, this.scene) : null;
    this.renderer.applyTheme(def.sector, this.course);
    music.play(def.sector);
    this.ball = new Ball(this.physics, this.scene, this.me.color);
    this.ball.onEvent = (type, data) => this.onBallEvent(type, data);
    this.course.localBall = this.ball;
    this.course.myId = this.myId; // XANA's Agent: a monster you drive never fires at you
    this.course.camera = this.cam.camera;
    this.course.onShake = (k) => { this.cam.shake = Math.max(this.cam.shake, k); };
    this.course.onMonsterHit = (kind, dmg) => this.onMonsterHit(kind, dmg);
    this.course.onMegatank = () => this.ui.comms.say('megatank', {}, { force: true });
    this.course.onBoss = (ev, n, of) => {
      if (ev === 'hit')
        this.ui.toast(
          n === 'eye'
            ? `👁️ Eye hit! Now its planted blade, within ${of} s`
            : `🗡️ Blade hit! Now the glowing eye, within ${of} s`,
        );
      if (ev === 'stun') {
        this.ui.bigToast('🗿 KOLOSSUS STUNNED', `the gate to the core is open for ${n} s · go!`, 'good');
        this.cam.shake = Math.max(this.cam.shake, 1.2);
      }
      if (ev === 'recover') this.ui.toast('🗿 The Kolossus is back up · the gate is sealed');
    };
    this.ball.place(this.course.tee.clone().add(new THREE.Vector3(0, BALL_R + 0.02, 0)));
    this.ball.teleportCooldown = 0;
    this.strokes = 0;
    // Lyoko life points carry over between holes (the room keeps them; a new course refills them)
    this.lp = Math.max(1, m.players?.find((q) => q.id === this.myId)?.lp ?? 100);
    // the danger screen comes on when the hardest ordinary hit on this hole would finish you
    // (one-shot attacks like mines, beams and Blok fire rings don't count: they always would)
    this.maxHit = Math.max(20, ...def.parts.filter((p) => p.t === 'monster').flatMap((p) => Object.values(DAMAGE[p.type] || {}).filter((v) => v < 80)));
    this.showLP(this.lp);
    this.shotInProgress = false;
    this.falling = false;
    this.spectate = null;
    this.holeStartLocal = performance.now() - m.elapsed;
    this.duration = m.duration;
    this.simTime = m.elapsed / 1000;
    this.cam.mode = 'chase';
    this.cam.view = VIEWS.includes(this.app.ui.prefs.camView) ? this.app.ui.prefs.camView : 'chase';
    this.ui.setCamButton(this.cam.view);
    this.cam.yaw = def.yaw ?? Math.atan2(this.course.cup.x - this.course.tee.x, this.course.cup.z - this.course.tee.z);
    this.cam.pitch = 0.32; this.cam.dist = 3.4;
    this.cam.snapTo(this.ball.mesh.position);
    this.cam.setOverhead(this.course);
    this.effects.reset(this.course, this.physics, this.scene);
    this.weather?.dispose();
    this.weather = new Weather(this.scene, this.course, def.sector, m.seed ?? 1, this.scene.fog);
    this.pickups = new Pickups(this.course, m.seed, m.pickupCount, m.taken, m.cats);
    this.env = this.makeEnv();
    for (const p of this.players.values()) if (p.id !== this.myId && p.connected !== false) this.ghosts.ensure(p);
    this.ui.showHud({ holeNo: m.holeNo, total: m.total, name: def.name, par: def.par, sectorName: SECTOR_NAMES[def.sector] });
    {
      const prev = this.plan?.[m.holeNo - 1] !== undefined ? HOLES[this.plan[m.holeNo - 1]] : null;
      setTimeout(() => {
        if (!prev || prev.sector !== def.sector) this.ui.comms.say('courseStart', { sector: SECTOR_NAMES[def.sector] }, { force: true });
        else if (Math.random() < 0.35) this.ui.comms.say('holeStart');
      }, 2600);
    }
    // your character's special move: one free use per course. The room remembers which course you
    // used it on, so it stays used through a reload or a rejoin and comes back when a new course starts.
    const sp = SPECIALS[characterByColor(this.me.color)?.id];
    const mine = m.players?.find((q) => q.id === this.myId);
    this.special = sp && !this.playoff ? { id: sp, used: mine?.specialUsed === def.sector } : null;
    // Odd's purple shield (from season 2): it blocks the first monster hit of each course
    this.oddShield = characterByColor(this.me.color)?.id === 'odd' && !this.playoff && this.oddShieldUsed !== def.sector;
    // Return to the Past: one free rewind per course, remembered by the room like the special
    this.rewindSlot = this.playoff ? null : { used: mine?.rewindUsed === def.sector };
    this.preShot = null;
    this.renderInventory();
    // Mirror match: the same power-up for everyone, once per hole
    if (m.mirror && POWERUPS[m.mirror] && this.mirrorHole !== `${m.holeNo}:${m.index}` && !this.players.get(this.myId)?.out) {
      this.mirrorHole = `${m.holeNo}:${m.index}`;
      this.addPowerup(m.mirror, 'mirror');
      setTimeout(() => this.ui.toast(`🪞 Mirror match: everyone has ${POWERUPS[m.mirror].icon} ${POWERUPS[m.mirror].name}`), 1500);
    }
    this.ui.setHostControls(this.isHost && !this.lobby?.solo);
    this.ui.setStrokes(0, def.par);
    this.ui.setStatus([]);
    if (this.players.get(this.myId)?.out && !this.playoff) {
      // eliminated: watch the others
      this.special = null;
      this.renderInventory();
      this.ball.state = 'holed'; this.ball.mesh.visible = false; this.ball.body.setEnabled(false);
      this.ui.banner('💥 DEVIRTUALIZED', 'You were eliminated · spectating (Tab to switch players)');
      setTimeout(() => { if (this.phase === 'hole' && !this.spectate) this.cycleSpectate(); }, 3500);
    } else if (this.playoff) {
      const shooting = this.playoff.shooters.includes(this.myId);
      this.ui.banner(
        'SUDDEN DEATH',
        shooting
          ? `One shot · closest to the pin wins · ${def.name}`
          : `Tiebreak: ${this.playoff.shooters.map((id) => this.nameOf(id)).join(' vs ')}`,
      );
      if (!shooting) { this.ball.state = 'holed'; this.ball.mesh.visible = false; this.ball.body.setEnabled(false); }
    } else {
      // a new course starts: big title card
      const plan = this.plan || [m.index];
      const prev = m.holeNo > 0 ? HOLES[plan[m.holeNo - 1]] : null;
      if (!prev || prev.sector !== def.sector) {
        const starts = plan.filter((hi, i) => i === 0 || HOLES[plan[i - 1]].sector !== HOLES[hi].sector).length;
        const n = plan.slice(0, m.holeNo + 1).filter((hi, i) => i === 0 || HOLES[plan[i - 1]].sector !== HOLES[hi].sector).length;
        const inIt = plan.filter((hi) => HOLES[hi].sector === def.sector);
        const done = [...new Set(plan.slice(0, m.holeNo).map((hi) => HOLES[hi].sector))];
        if (plan.length > 1) {
          this.ui.sectorMap({
            n, total: starts, sector: def.sector, name: SECTOR_NAMES[def.sector], holes: inIt.length,
            par: inIt.reduce((a, hi) => a + HOLES[hi].par, 0), lp: this.lp, done, puMode: this.lobby?.settings?.puMode,
          });
        }
      }
      const inCourse = plan.slice(0, m.holeNo + 1).reverse().findIndex((hi) => HOLES[hi].sector !== def.sector);
      const k = inCourse < 0 ? m.holeNo + 1 : inCourse;
      this.ui.banner(`HOLE ${k} · ${def.name}`, `${SECTOR_NAMES[def.sector]} · Par ${def.par}`);
    }
    this.playersDirty = true;
    this.lastBeep = 99;
    this.virtualize(this.ball.mesh.position);
    // a short flyover from the cup back to the tee so everyone can read the layout
    this.flyover = m.elapsed < 4000 ? this.makeFlyover(def) : null;
    this.applyRoles(m);
  }

  /** Lyoko-style virtualization: rings sweep down around the ball as it materializes. */
  virtualize(p) {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false });
    for (let i = 0; i < 3; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.025, 6, 32), mat);
      r.rotation.x = Math.PI / 2;
      g.add(r);
    }
    g.position.copy(p);
    this.scene.add(g);
    this.virt = { g, t: 0, mat };
    this.dissolve.burst(p, this.me?.color || '#9fe8ff', { r: this.ball?.radius || BALL_R, reverse: true, n: 40 });
    sfx.play('teleport');
  }

  makeEnv() {
    const self = this;
    const out = { x: 0, y: 0, z: 0, wake: false };
    return {
      course: this.course,
      forces(ball) {
        out.x = out.y = out.z = 0; out.wake = false; out.teleport = null; out.launch = null;
        self.course.zoneForces(ball, out);
        self.effects.forces(ball, out, self.simTime);
        self.weather?.force(ball, out, self.simTime);
        return out;
      },
      get decelMul() { return self.effects.decelMul(self.simTime); },
      zoneDecel: (ball) => this.course.zoneDecel(ball) * this.effects.zoneDecel(ball, this.simTime) * (this.swarm?.covered(ball.pos.x, ball.pos.z, this.simTime) ? 2.5 : 1),
      get stickyWalls() { return self.effects.stickyWalls; },
      get bumpers() { return self.effects.bumpers(self.course.bumpers); },
      onHole: () => this.onHoled(),
      onFall: () => this.onFall(),
      onPit: (ball, pit) => this.onPit(pit),
    };
  }

  endHole(m) {
    // record results
    for (const p of m.players) this.upsertPlayer(p);
    const mine = m.results.find((r) => r.id === this.myId);
    if (mine?.timeout && this.phase === 'hole') {
      sfx.play('buzzer'); stats.add('holes');
      this.ui.bigToast('⏰ TIME UP', `scored ${mine.score}${mine.left != null ? ` · ${mine.left} units from the cup` : ''}`, 'bad');
    }
    this.phase = 'between';
    music.play('menu');
    this.teardownHole();
    this.app.showBackdrop();
    this.ui.showScoreboard({ players: m.players, plan: m.plan, holeNo: m.holeNo, results: m.results, myId: this.myId, final: false, isHost: this.isHost });
    if (m.eliminated) {
      const e = m.eliminated, mine = e.id === this.myId;
      setTimeout(
        () =>
          this.ui.bigToast(
            mine ? '💥 YOU ARE DEVIRTUALIZED' : `💥 ${e.name} DEVIRTUALIZED`,
            mine
              ? 'worst score on that course · you can watch the rest'
              : `${e.left} warrior${e.left === 1 ? '' : 's'} left`,
            mine ? 'bad' : 'good',
          ),
        1200,
      );
      sfx.play('buzzer');
    }
    // shot of the hole: the best score (an ace beats everything)
    const done = (m.results || []).filter((r) => !r.timeout && r.score > 0);
    if (done.length >= 2) {
      const best = Math.min(...done.map((r) => r.score));
      const who = done.filter((r) => r.score === best).map((r) => this.nameOf(r.id));
      const par = HOLES[m.plan[m.holeNo]]?.par ?? 3;
      this.ui.bigToast('🏅 SHOT OF THE HOLE', `${who.join(' & ')} · ${best === 1 ? 'HOLE IN ONE' : scoreName(best, par)}`, 'good');
    }
  }

  // ---------- ball events ----------
  onBallEvent(type, data) {
    if (type === 'wall') sfx.play('wall', data.strength);
    else if (type === 'bumper') { sfx.play('bumper'); data.bumper.hitT = this.simTime + 0.25; }
    else if (type === 'stick') sfx.play('stick');
    else if (type === 'vent') sfx.play('whoosh');
    else if (type === 'warp') { sfx.play('teleport'); this.cam.snapTo(this.ball.mesh.position); }
    else if (type === 'lava') { this.ui.toast('🌋 Into the lava!'); this.lavaFall = true; this.ui.comms.say('lava'); }
    else if (type === 'grabbed') this.onGrabbed(data);
    else if (type === 'sinkStart') { sfx.play('cup'); this.cupCelebration(this.me.color, false, this.ball?.sinkCup); }
    else if (type === 'rest') this.onRest();
  }

  /** The Scyphozoa carried your ball off (and kept a power-up). */
  onGrabbed() {
    sfx.play('teleport');
    const i = this.inventory.length ? Math.floor(Math.random() * this.inventory.length) : -1;
    if (i >= 0) {
      const id = this.inventory.splice(i, 1)[0];
      this.renderInventory();
      this.ui.bigToast('SCYPHOZOA!', `dropped your ball back and stole your ${POWERUPS[id].icon} ${POWERUPS[id].name}`, 'bad');
    } else this.ui.bigToast('SCYPHOZOA!', 'grabbed your ball and dropped it back', 'bad');
    this.cam.snapTo(this.ball.mesh.position);
  }

  /** Playoff: report how close your one shot finished. */
  sendPlayoff(holed) {
    if (!this.playoff || this.playoffSent || this.strokes < 1) return;
    this.playoffSent = true;
    const p = this.ball.pos, c = this.course.nearestCup(p);
    this.link.send({ t: 'playoffShot', dist: holed ? 0 : Math.hypot(p.x - c.x, p.z - c.z) });
  }

  onRest() {
    if (this.course) this.course.restAt = this.simTime;
    this.sendPlayoff(false);
    if (this.shotInProgress) {
      this.shotInProgress = false;
      this.effects.onShotEnd();
    }
    // Team relay: my shot is done: the ball goes to the next teammate from here
    if (this.relayShot && this.ball?.state === 'idle') {
      this.relayShot = false;
      const p = this.ball.pos;
      this.sendState(true);
      this.link.send({ t: 'relayRest', p: [p.x, p.y, p.z], k: this.strokes });
      this.relayWait(null);
    }
  }

  onHoled() {
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    document.body.classList.remove('lp-critical');
    // Fortune cups add or take strokes (never below 1)
    const mod = this.ball.sinkCup?.mod;
    this.rawStrokes = this.strokes;
    if (mod) {
      this.strokes = Math.max(1, this.strokes + mod);
      this.ui.setStrokes(this.strokes, this.def.par);
      this.ui.bigToast(
        mod < 0 ? `🍀 ${mod} STROKE${mod < -1 ? 'S' : ''}` : `💸 +${mod} STROKE${mod > 1 ? 'S' : ''}`,
        `the cup says ${mod > 0 ? '+' : ''}${mod}`,
        mod < 0 ? 'good' : 'bad',
      );
    }
    const name = scoreName(this.strokes, this.def.par);
    this.ui.stamp(name, `${this.strokes} stroke${this.strokes === 1 ? '' : 's'}`, this.strokes <= this.def.par ? 'good' : '');
    if (this.rawStrokes === 1) this.aceFireworks();
    if (this.rawStrokes === 1) { sfx.play('hio'); this.stat('hio'); }
    // lifetime stats (achievements)
    stats.add('holes'); stats.add('towers'); stats.add('strokes', this.strokes);
    if (this.rawStrokes === 1) stats.add('aces');
    if (this.strokes <= this.def.par - 3) stats.add('under3');
    if ((this.lp ?? 100) <= 10) stats.add('survivor');
    if (mod < 0) stats.add('fortuneWon', -mod);
    if (this.preShot) { const c = this.ball.sinkCup || this.course.cup; stats.max('longest', Math.hypot(this.preShot.pos.x - c.x, this.preShot.pos.z - c.z)); }
    if (this.rawStrokes === 1) this.ui.comms.say('ace', {}, { force: true });
    else if (this.strokes < this.def.par) this.ui.comms.say('birdie', {}, { force: true });
    else if (this.strokes >= this.def.par + 2) this.ui.comms.say('bogey');
    if (this.strokes < this.def.par || this.strokes === 1) this.confetti(this.strokes === 1 ? 160 : 70);
    this.endTrip(true);
    if (this.playoff) this.sendPlayoff(true);
    else this.link.send({ t: 'holed', strokes: this.strokes });
    const me = this.players.get(this.myId);
    if (me) { me.holed = true; me.strokes = this.strokes; }
    this.playersDirty = true;
    this.sendState(true);
    this.ui.setHint('You\'re in! Keep using power-ups on the others · <kbd>Tab</kbd> to spectate');
    // down the hole and into the tower, to deactivate it
    if (!this.playoff) this.towerTrip = new TowerTrip(this, this.ball.sinkCup || this.course.cup, this.me.color);
  }

  addStrokes(n) {
    this.strokes += n;
    this.ui.setStrokes(this.strokes, this.def.par);
  }

  stat(k, n = 1) { this.link.send({ t: 'stat', k, n }); }

  /** While Triplicate clones are still rolling, losing the main ball isn't final yet. */
  mainLostDuringTrip() {
    if (!this.trip || !this.trip.clones.some((c) => !c.dead && !c.holed)) return false;
    this.trip.mainDead = true;
    this.ball.state = 'gone';
    this.ball.body.setEnabled(false);
    this.ball.mesh.visible = false;
    return true;
  }

  onFall() {
    if (this.falling) return;
    if (this.mainLostDuringTrip()) return;
    const lava = this.lavaFall;
    if (!lava) this.ui.comms.say('fall');
    this.dissolve.burst(this.ball.mesh.position, lava ? '#ff7a1a' : '#3fc6ff', { r: this.ball.radius });
    this.ball.mesh.visible = false;
    this.lavaFall = false;
    this.falling = true;
    const fid = ++this.fallId;
    this.stat('falls');
    this.ball.state = 'gone';
    this.ball.body.setEnabled(false);
    this.addStrokes(1);
    this.lp = 100;
    this.showLP(100);
    sfx.play('splash');
    this.ui.bigToast('💥 DEVIRTUALIZED', `${lava ? 'Into the lava' : 'Lost in the Digital Sea'} · Jérémie rematerialized you · +1`, 'bad');
    this.sendState(true);
    const ball = this.ball;
    setTimeout(() => {
      if (this.ball !== ball || fid !== this.fallId) return;
      this.falling = false;
      this.ball.respawnAtSafe();
      this.cam.snapTo(this.ball.mesh.position);
      this.virtualize(this.ball.mesh.position);
      this.onRest();
    }, 1000);
  }

  onSwallowed(b = this.ball) {
    if (b !== this.ball) { b.dead = true; b.state = 'gone'; b.body.setEnabled(false); b.mesh.visible = false; return; }
    if (this.falling) return;
    if (this.mainLostDuringTrip()) return;
    this.falling = true;
    const fid = ++this.fallId;
    this.stat('swallowed');
    this.ball.state = 'gone';
    this.ball.body.setEnabled(false);
    this.ball.mesh.visible = false;
    this.addStrokes(1);
    this.lp = 100;
    this.showLP(100);
    sfx.play('teleport');
    this.ui.bigToast('🕳️ SWALLOWED', 'Devirtualized by the black hole · +1', 'bad');
    this.sendState(true);
    const ball = this.ball;
    setTimeout(() => {
      if (this.ball !== ball || fid !== this.fallId) return;
      this.falling = false;
      this.ball.respawnAtSafe();
      this.cam.snapTo(this.ball.mesh.position);
      this.virtualize(this.ball.mesh.position);
      this.onRest();
    }, 900);
  }

  onPit(pit) {
    if (this.falling) return;
    if (!pit.fortune) return this.onFall();
    if (this.mainLostDuringTrip()) return;
    this.falling = true;
    const fid = ++this.fallId;
    this.ball.state = 'gone';
    this.ball.body.setEnabled(false);
    this.ball.mesh.visible = false;
    this.cancelAim();
    // weighted fortune: small penalties are more common, rare jackpot
    const r = Math.random();
    const v = r < 0.04 ? 0 : r < 0.32 ? 1 : r < 0.56 ? 2 : r < 0.76 ? 3 : r < 0.9 ? 4 : 5;
    const ball = this.ball;
    this.ui.roulette(v, () => {
      if (this.ball !== ball || fid !== this.fallId) return;
      this.addStrokes(v);
      this.stat('fortune', v);
      sfx.play(v === 0 ? 'hio' : 'jackpot');
      this.ui.bigToast(v === 0 ? 'JACKPOT!' : `+${v} STROKE${v > 1 ? 'S' : ''}`, 'Fortune Falls drops you… somewhere', v === 0 ? 'good' : 'bad');
      const drops = this.def.fortuneDrops;
      let dest;
      if (drops?.length) { const d = drops[Math.floor(Math.random() * drops.length)]; dest = new THREE.Vector3(d[0], d[1], d[2]); }
      else dest = this.course.randomFloorPoint({ pick: (a) => a[Math.floor(Math.random() * a.length)], range: (a, b) => a + Math.random() * (b - a) });
      this.falling = false;
      this.ball.place(dest.add(new THREE.Vector3(0, this.ball.radius + 0.6, 0)), { safe: false });
      this.ball.state = 'moving';
      this.cam.snapTo(this.ball.mesh.position);
      sfx.play('teleport');
      this.onRest();
    });
    this.sendState(true);
  }

  // ---------- shooting ----------
  shoot(power) {
    if (!this.canShoot()) return;
    if (this.possessing) { // XANA Possession: this shot is fired on the victim's ball
      const yaw = this.cam.yaw + this.currentWobble(power);
      this.link.send({ t: 'possessShot', target: this.possessing.target, yaw, power });
      this.ui.bigToast('👁️ XANA strikes', `you shot ${this.nameOf(this.possessing.target)}'s ball`, 'good');
      this.endPossessing();
      return;
    }
    this.fireShot(this.cam.yaw + this.currentWobble(power), power);
  }

  /** Fire my ball at an exact yaw/power (my own shot, or one XANA took for me). */
  fireShot(yaw, power) {
    this.cam.aerial.off.set(0, 0, 0);
    const p0 = this.ball.pos;
    // everything Return to the Past puts back
    this.preShot = {
      pos: new THREE.Vector3(p0.x, p0.y + 0.02, p0.z),
      safe: this.ball.lastSafe.clone(),
      strokes: this.strokes,
      lp: this.lp,
      inventory: [...this.inventory],
    };
    this.addStrokes(1);
    if (this.relayTurns) this.relayShot = true;
    const opts = this.effects.onShoot();
    const dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    this.ball.shoot(dir, power * opts.powerMul, { chip: opts.chip });
    if (opts.glide) this.ball.startGlide(1.8);
    if (opts.fly) this.ball.startFly(8);
    if (opts.hover) this.ball.startGlide(3.5); // Overboard: hovers like the wings, a little longer
    if (opts.triplicate) this.spawnClones(yaw, power * opts.powerMul, opts.chip);
    this.shotInProgress = true;
    sfx.play('putt', power);
    this.sendState(true);
  }

  // ---------- Triplicate ----------
  spawnClones(yaw, power, chip) {
    const from = this.preShot.pos;
    const clones = [];
    for (const off of [-0.21, 0.21]) {
      const c = new Ball(this.physics, this.scene, this.me.color);
      c.material.transparent = true;
      c.material.opacity = 0.65;
      c.setRadius(this.ball.radius);
      Object.assign(c.mods, { ...this.ball.mods, leash: null });
      c.place(from, { safe: false });
      c.onEvent = (type, data) => { if (type === 'wall') sfx.play('wall', data.strength); };
      c.shoot(new THREE.Vector3(Math.sin(yaw + off), 0, Math.cos(yaw + off)), power, { chip });
      clones.push(c);
    }
    const env = Object.create(this.env);
    env.onHole = (b) => { b.holed = true; };
    env.onFall = (b) => { b.dead = true; b.state = 'gone'; b.body.setEnabled(false); b.mesh.visible = false; };
    env.onPit = (b) => env.onFall(b);
    this.trip = { clones, env, mainDead: false };
  }

  stepClones(dt, phase) {
    if (!this.trip) return;
    for (const c of this.trip.clones) {
      if (c.dead || c.holed) continue;
      if (phase === 'pre') c.preStep(dt, this.trip.env);
      else { c.postStep(dt, this.trip.env); c.syncMesh(dt); }
    }
    if (phase === 'post') this.checkTrip();
  }

  /** When every ball has settled: a clone in the cup wins, else the one closest to the cup is kept. */
  checkTrip() {
    const t = this.trip;
    const main = this.ball;
    if (main.state === 'sinking' || main.state === 'holed') return this.endTrip(true);
    const mainSettled = t.mainDead || main.state === 'idle';
    if (!mainSettled || t.clones.some((c) => !c.dead && !c.holed && c.state !== 'idle')) return;
    const winner = t.clones.find((c) => c.holed);
    const cup = winner?.sinkCup || this.course.cup;
    if (winner) {
      this.endTrip(true);
      main.place(new THREE.Vector3(cup.x, cup.y + main.radius, cup.z), { safe: false });
      main.startSink(cup);
      return;
    }
    const cands = t.clones.filter((c) => !c.dead).map((c) => ({ b: c, p: c.pos }));
    if (!t.mainDead) cands.push({ b: main, p: main.pos });
    if (!cands.length) {
      this.endTrip(true);
      main.state = 'moving';
      return this.onFall(); // every ball fell: normal penalty
    }
    cands.sort((a, b) => Math.hypot(a.p.x - cup.x, a.p.z - cup.z) - Math.hypot(b.p.x - cup.x, b.p.z - cup.z));
    const best = cands[0];
    if (best.b !== main) {
      const p = best.p;
      main.place(new THREE.Vector3(p.x, p.y, p.z));
      this.cam.snapTo(main.mesh.position);
      this.ui.toast('🔱 The best of three is kept');
    }
    this.endTrip(true);
    this.onRest();
  }

  endTrip() {
    if (!this.trip) return;
    for (const c of this.trip.clones) c.dispose();
    this.trip = null;
  }

  // ---------- Telekinesis ----------
  nudgeBall(pos) {
    const b = this.ball;
    const s = this.telekinesisSpot(pos);
    if (s.err) {
      // the room already counted the special as used: hand it back
      if (this.special?.id === 'telekinesis' && this.special.used) { this.special.used = false; this.renderInventory(); this.link.send({ t: 'specialBack' }); }
      return this.ui.toast(s.err);
    }
    b.place(new THREE.Vector3(s.x, s.y + b.radius + 0.02, s.z));
    this.cam.snapTo(b.mesh.position);
    sfx.play('teleport');
    this.ui.toast('🌀 Telekinesis');
    this.sendState(true);
  }

  /**
   * Where Telekinesis would put your resting ball for a click at q ([x, y, z]): within 1 unit, on
   * solid ground, and never next to a cup (no free hole-out). Returns { x, y, z } or { err }.
   */
  telekinesisSpot(q) {
    const b = this.ball, p = b?.pos;
    if (!q || !p || b.state !== 'idle') return { err: '🌀 Your ball has to be resting' };
    const dx = q[0] - p.x, dz = q[2] - p.z, d = Math.hypot(dx, dz);
    if (d > TK_REACH + 0.1) return { err: '🌀 Pick a spot within reach of your resting ball' };
    const k = d > TK_REACH ? TK_REACH / d : 1;
    const x = p.x + dx * k, z = p.z + dz * k;
    if (this.course.cups.some((c) => Math.hypot(x - c.x, z - c.z) < TK_CUP)) return { err: '🌀 Too close to the cup for Telekinesis' };
    const y = this.course.floorYAt(x, z);
    if (y === null) return { err: '🌀 Telekinesis needs solid ground' };
    return { x, y, z };
  }

  // ---------- Return to the Past / Devirtualize ----------
  undoShot() {
    const b = this.ball;
    if (!b || b.state === 'holed' || b.state === 'sinking') return;
    if (!this.preShot) return this.ui.toast('Nothing to undo yet');
    this.endTrip();
    this.fallId++;
    this.falling = false;
    this.ui.closeOverlay();
    b.place(this.preShot.pos, { safe: false });
    b.lastSafe.copy(this.preShot.safe);
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.cam.snapTo(b.mesh.position);
    this.ui.flash();
    this.ui.bigToast('⏪ RETURN TO THE PAST', 'your last shot never happened (the stroke did)', 'good');
    sfx.play('teleport');
    this.sendState(true);
  }

  /** Return to the Past, the free one (once per course): the last shot never happened at all. */
  rewindShot() {
    const b = this.ball, ps = this.preShot, r = this.rewindSlot;
    if (!r || this.phase !== 'hole' || !b || b.state === 'holed' || b.state === 'sinking') return;
    if (r.used) return this.ui.toast('⏪ Already used on this course');
    if (!ps) return this.ui.toast('⏪ Nothing to rewind yet: take a shot first');
    if (this.possessedBy || this.agentCtl) return;
    r.used = true;
    this.preShot = null;
    this.endTrip();
    this.fallId++;
    this.falling = false;
    b.frozen = false;
    b.mesh.visible = true;
    b.body.setEnabled(true);
    this.ui.closeOverlay();
    b.place(ps.pos, { safe: false });
    b.lastSafe.copy(ps.safe);
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.strokes = ps.strokes;
    this.ui.setStrokes(this.strokes, this.def.par);
    this.lp = ps.lp;
    this.showLP(this.lp, 0);
    this.inventory = [...ps.inventory];
    this.renderInventory();
    this.link.send({ t: 'rewind' });
    // the show's white dome sweeping out from where it all goes back to
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.6,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    dome.position.copy(b.mesh.position);
    this.dissolve.burst(b.mesh.position, '#ffffff', { r: b.radius, reverse: true, n: 40 });
    this.scene.add(dome);
    const t0 = performance.now();
    const grow = () => {
      const k = (performance.now() - t0) / 900;
      if (k >= 1 || !this.scene) { this.scene?.remove(dome); dome.geometry.dispose(); dome.material.dispose(); return; }
      dome.scale.setScalar(0.5 + k * 30);
      dome.material.opacity = 0.6 * (1 - k);
      requestAnimationFrame(grow);
    };
    grow();
    this.cam.snapTo(b.mesh.position);
    this.ui.flash();
    this.ui.bigToast('⏪ RETURN TO THE PAST', 'your last shot never happened', 'good');
    sfx.play('teleport');
    this.sendState(true);
  }

  devirtualize(fromName) {
    const b = this.ball;
    if (!b || b.state === 'holed' || b.state === 'sinking') return;
    this.endTrip();
    const fid = ++this.fallId;
    this.falling = true;
    const p = b.mesh.position.clone();
    this.dissolve.burst(p, this.me.color, { r: b.radius, n: 72 });
    b.state = 'gone';
    b.body.setEnabled(false);
    b.mesh.visible = false;
    if (this.shotInProgress) { this.shotInProgress = false; this.effects.onShotEnd(); }
    this.cancelAim();
    sfx.play('debuff');
    this.ui.bigToast('💥 DEVIRTUALIZED', `${fromName} sent you back to the tee`, 'bad');
    this.sendState(true);
    setTimeout(() => {
      if (this.ball !== b || fid !== this.fallId) return;
      this.falling = false;
      b.place(this.course.tee.clone().add(new THREE.Vector3(0, BALL_R + 0.02, 0)));
      this.cam.snapTo(b.mesh.position);
      this.virtualize(b.mesh.position);
    }, 900);
  }

  /** The sway the aim line is showing right now (the shot uses exactly this). */
  currentWobble(power) {
    const t = performance.now() / 1000;
    let w = aimWobble(t, power, this.effects.has('steady'));
    if (this.effects.has('venom')) w *= 2;
    if (!this.effects.has('stun')) return w;
    // stunned: a big lurching sway on top
    return w * 4 + Math.sin(t * 5.3) * 0.25 + Math.sin(t * 11.7 + 2) * 0.12;
  }

  cancelAim() {
    this.aim = null;
    this.spaceCharge = null;
    this.ui.setPower(null);
  }

  /** Camera button / C: chase → first person → aerial. */
  cycleView() {
    if (this.targeting) return;
    if (this.cam.mode === 'tactical') this.cam.mode = 'chase';
    const v = this.cam.cycleView();
    this.app.ui.prefs.camView = v;
    savePrefs(this.app.ui.prefs);
    this.ui.setCamButton(v);
    this.ui.toast(`${VIEW_INFO[v].icon} ${VIEW_INFO[v].name}`);
  }

  /** Free map view (power-up targeting uses it). */
  toggleOverhead() {
    if (this.targeting) return;
    if (this.cam.mode === 'tactical') this.cam.mode = 'chase';
    else { this.cancelAim(); this.cam.resetTactical(); this.cam.mode = 'tactical'; }
  }

  /** Big rings + names over every ball while in the aerial view. */
  updateMarkers(t) {
    const show = this.cam.mode === 'tactical' || (this.cam.view === 'aerial' && this.cam.aerial.h > 12);
    if (!this.markers) this.markers = new Map();
    const want = new Map();
    if (show) {
      if (this.ball && this.ball.state !== 'holed') want.set(this.myId, { p: this.ball.mesh.position, color: this.me.color, name: 'YOU' });
      for (const id of this.ghosts.map.keys()) {
        const pos = this.ghosts.position(id);
        if (pos) want.set(id, { p: pos, color: this.players.get(id)?.color || '#fff', name: null });
      }
    }
    for (const [id, m] of this.markers) if (!want.has(id)) { this.scene.remove(m.ring); if (m.label) this.scene.remove(m.label); this.markers.delete(id); }
    for (const [id, w] of want) {
      let m = this.markers.get(id);
      if (!m) {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.42, 0.62, 40),
          new THREE.MeshBasicMaterial({
            color: w.color,
            transparent: true,
            opacity: 0.9,
            depthTest: false,
            side: THREE.DoubleSide,
          }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.renderOrder = 19;
        this.scene.add(ring);
        let label = null;
        if (w.name) { label = makeLabel(w.name, w.color); this.scene.add(label); }
        m = { ring, label };
        this.markers.set(id, m);
      }
      const s = 1 + 0.25 * Math.sin(t * 5);
      m.ring.scale.setScalar(s * Math.max(1, (this.cam.mode === 'tactical' ? this.cam.tac.height : this.cam.aerial.h) / 18));
      m.ring.position.set(w.p.x, w.p.y - 0.15, w.p.z);
      if (m.label) m.label.position.set(w.p.x, w.p.y + 0.6, w.p.z);
    }
  }

  clearMarkers() {
    if (!this.markers) return;
    for (const m of this.markers.values()) { this.scene.remove(m.ring); if (m.label) this.scene.remove(m.label); }
    this.markers.clear();
  }

  showEmote(id, e) {
    if (!EMOTES.includes(e) || !this.course) return;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTexture(e, 128), transparent: true, depthTest: false }));
    s.renderOrder = 11;
    s.scale.set(0.7, 0.7, 1);
    this.scene.add(s);
    this.emotes.push({ id, s, t: 0 });
    if (id !== this.myId) this.ui.feed(`${this.nameOf(id)}: ${e}`);
  }

  updateEmotes(dt) {
    for (const em of this.emotes) {
      em.t += dt;
      const p = this.positionOf(em.id) || (em.id === this.myId ? this.ball?.mesh.position : null);
      if (p) em.s.position.set(p.x, p.y + 0.7 + em.t * 0.4, p.z);
      em.s.material.opacity = Math.min(1, (2.2 - em.t) * 2);
      em.s.scale.setScalar(0.7 * (1 + Math.min(0.3, em.t)));
    }
    this.emotes = this.emotes.filter((em) => { if (em.t > 2.2) { this.scene.remove(em.s); return false; } return true; });
  }

  cycleSpectate() {
    if (!this.ball || this.ball.state !== 'holed') return this.ui.toast('Hole out first, then you can spectate');
    const ids = [...this.ghosts.map.keys()].filter((id) => this.ghosts.position(id));
    if (!ids.length) { this.spectate = null; return; }
    const i = ids.indexOf(this.spectate);
    this.spectate = ids[(i + 1) % ids.length];
    this.ui.toast(`Spectating ${this.nameOf(this.spectate)}`);
  }

  /**
   * Safety net: a ball still moving AUTO_STOP s after the shot (juggled by geysers, drifting in a
   * current, wedged and jittering…) is stopped where it is, or put back on its last safe spot
   * (no penalty) when it isn't resting on solid, safe ground, so nobody ever waits on it.
   */
  watchStuck(dt) {
    const b = this.ball;
    if (b.state !== 'moving' || this.falling || this.trip || this.possessedBy) { this.movingT = 0; return; }
    this.movingT = (this.movingT ?? 0) + dt;
    if (this.movingT < AUTO_STOP) return;
    this.movingT = 0;
    const p = b.pos;
    const solid = b.grounded && !b.groundMeta?.mover && !b.groundMeta?.unsafe && !this.course.unsafeAt?.(p) && !this.course.lavaAt?.(p, b);
    if (solid) {
      b.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.state = 'idle';
      b.restTimer = 0;
    } else b.respawnAtSafe();
    this.cam.snapTo?.(b.mesh.position);
    sfx.play('teleport');
    this.ui.toast('⏸️ Jérémie froze your ball so you can play on');
    this.onRest();
  }

  // ---------- per-frame ----------
  /** Jérémie warns you when a monster is right next to your ball. */
  watchMonsters(dt) {
    this.monsterCheckT = (this.monsterCheckT ?? 0) - dt;
    if (this.monsterCheckT > 0 || !this.ball || this.ball.state === 'holed' || !this.course) return;
    this.monsterCheckT = 1;
    const p = this.ball.pos;
    let best = null, bd = 4.5;
    for (const m of this.course.monsters) {
      if (!m.guns?.length && m.spec.type !== 'megatank') continue;
      const q = m.model?.position;
      if (!q || m.slashed) continue;
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bd && Math.abs(q.y - p.y) < 4) { bd = d; best = m; }
    }
    if (best) this.ui.comms.say('monsterNear', { monster: best.spec.type[0].toUpperCase() + best.spec.type.slice(1) });
  }

  frame(dt) {
    this.watchMonsters(dt);
    if (this.phase !== 'hole' || !this.course) return;
    const ts = this.effects.timeScale();
    // keyboard camera
    const k = this.input;
    const lr = (k.down('KeyA') || k.down('ArrowLeft') ? 1 : 0) - (k.down('KeyD') || k.down('ArrowRight') ? 1 : 0);
    const ud = (k.down('KeyW') || k.down('ArrowUp') ? 1 : 0) - (k.down('KeyS') || k.down('ArrowDown') ? 1 : 0);
    if (this.cam.mode === 'tactical') {
      if (lr || ud) this.cam.pan(-lr * dt * 700, -ud * dt * 700);
      const qe = (k.down('KeyQ') ? 1 : 0) - (k.down('KeyE') ? 1 : 0);
      if (qe) this.cam.tacRotate(qe * dt * 1.5);
    } else {
      const inv = this.effects.has('xanafied') ? -1 : 1;
      if (lr) this.cam.rotate(inv * lr * dt * (k.down('ShiftLeft') ? 0.4 : 1.6) * ts);
      if (ud) this.cam.tilt(ud * dt * 0.8);
    }
    if (k.down('Equal') || k.down('NumpadAdd')) this.cam.zoom(1 - dt);
    if (k.down('Minus') || k.down('NumpadSubtract')) this.cam.zoom(1 + dt);
    if (this.spaceCharge) {
      if (!this.canShoot()) this.cancelAim();
      else {
        this.spaceCharge.t += dt * ts;
        const ph = (this.spaceCharge.t / 1.6) % 2;
        this.spaceCharge.power = ph < 1 ? ph : 2 - ph;
        this.ui.setPower(this.spaceCharge.power);
      }
    }

    // fixed-step physics (Aelita slows this client's whole world)
    this.acc = (this.acc || 0) + Math.min(dt, 0.1) * ts;
    // catch up with the shared hole clock after slow motion ends
    const holeT = (performance.now() - this.holeStartLocal) / 1000;
    if (ts === 1 && holeT - this.simTime > 0.05) this.acc += Math.min(holeT - this.simTime - 0.05, dt * 0.5);
    let steps = 0;
    while (this.acc >= FIXED_DT && steps < 10) {
      this.step(FIXED_DT);
      this.acc -= FIXED_DT;
      steps++;
    }
    if (steps >= 10) this.acc = 0;

    this.watchStuck(dt);
    this.course.aiming = !!(this.aim || this.spaceCharge);
    this.updateFrozen(this.simTime);
    this.updatePossession();

    // visuals
    this.ball.syncMesh(dt * ts);
    const bv = this.ball.vel;
    if (this.ball.state === 'moving' && Math.hypot(bv.x, bv.y, bv.z) > 2.5)
      this.trail(this.ball.mesh.position, this.me.color, this.ball.radius, this.app.ui.prefs.trail);
    this.course.frame(this.simTime, dt);
    this.effects.frame(this.simTime, dt);
    this.weather?.frame(this.simTime, dt, this.ball.mesh.position);
    this.pickups.frame(this.simTime);
    this.ghosts.update(dt);
    this.updateCamera(dt);
    this.updateAimLine();
    this.updateScanner();
    this.updateEmotes(dt);
    this.updateCelebrations(dt);
    this.updateMarkers(this.simTime);
    this.course.tactical = this.cam.mode === 'tactical';
    this.dissolve.update(dt);
    this.swarm?.frame(this.simTime, dt);
    if (this.virt) {
      const v = this.virt;
      v.t += dt;
      v.g.children.forEach((r, i) => { r.position.y = 1.4 - Math.min(1, v.t * 1.1 + i * 0.12) * 1.5; r.scale.setScalar(1 + Math.sin(v.t * 8 + i) * 0.1); });
      v.mat.opacity = Math.max(0, 0.9 - Math.max(0, v.t - 0.8) * 2);
      this.ball.mesh.scale.setScalar(this.ball.radius * Math.min(1, v.t * 1.5));
      if (v.t > 1.3) { this.scene.remove(v.g); this.ball.mesh.scale.setScalar(this.ball.radius); this.virt = null; }
    }

    // timer
    const left = this.duration - (performance.now() - this.holeStartLocal);
    this.ui.setTimer(left, this.duration);
    const secLeft = Math.ceil(left / 1000);
    if (secLeft <= 10 && secLeft > 0 && secLeft !== this.lastBeep && this.ball.state !== 'holed') { this.lastBeep = secLeft; sfx.play('beep'); }

    // hints
    if (!this.targeting) {
      if (this.cam.mode === 'tactical') this.ui.setHint('Aerial view · drag/WASD pan · wheel zoom · Q/E rotate · <kbd>C</kbd> back');
      else if (this.ball.state === 'idle' && !this.aim && this.strokes === 0) this.ui.setHint('Drag down to set power · sideways to aim · release to putt');
      else if (this.ball.state !== 'holed' && this.strokes > 0) this.ui.setHint('');
    }

    // network
    this.sendTimer += dt;
    if (this.sendTimer >= SEND_INTERVAL) { this.sendTimer = 0; this.sendState(); }
    if (this.playersDirty) { this.playersDirty = false; this.renderPlayers(); }
    this.chipTimer = (this.chipTimer || 0) + dt;
    if (this.chipTimer > 0.25) { this.chipTimer = 0; this.ui.setChips([...this.effects.chips(this.simTime), ...(this.weather?.chips(this.simTime) || [])]); }
  }

  step(dt) {
    const ball = this.ball;
    if (this.bossEvent && !this.bossEvent.spawned && this.simTime >= this.bossEvent.at) this.spawnBoss();
    if (this.swarm) this.stepSwarm(dt);
    if (this.hunter && this.hunter.energy < 100) {
      const before = Math.floor(this.hunter.energy / 5);
      this.hunter.energy = Math.min(100, this.hunter.energy + HUNTER_REGEN * dt);
      if (Math.floor(this.hunter.energy / 5) !== before) this.renderInventory();
    }
    this.course.update(this.simTime, dt);
    this.effects.update(this.simTime);
    ball.preStep(dt, this.env);
    this.stepClones(dt, 'pre');
    this.physics.step();
    ball.postStep(dt, this.env);
    this.stepClones(dt, 'post');
    if (ball.state === 'idle' || ball.state === 'moving') {
      for (const pid of this.pickups.touching(ball.pos, ball.radius)) this.link.send({ t: 'claim', pid });
      this.checkWeakPoints(ball);
      if (ball.teleportCooldown > 0) ball.teleportCooldown -= dt;
      const dest = this.course.checkTeleport(ball, { pick: (a) => a[Math.floor(Math.random() * a.length)] });
      if (dest) {
        ball.place(dest, { safe: false });
        ball.state = 'moving';
        ball.teleportCooldown = 1.2;
        this.cam.snapTo(ball.mesh.position);
        sfx.play('teleport');
      }
    }
    this.simTime += dt;
  }

  updateCamera(dt) {
    if (this.towerTrip) {
      if (this.towerTrip.frame(dt)) return;
      this.towerTrip = null;
      this.cam.snapTo(this.ball?.mesh.position || this.cam.target);
    }
    if (this.flyover) {
      const f = this.flyover;
      if (!this.ui.mapOpen) f.t += dt; // hold on the first frame while the sector map card is up
      const u = Math.min(1, f.t / f.dur);
      const k = u * u * (3 - 2 * u);
      const cup = new THREE.Vector3(this.course.cup.x, this.course.cup.y, this.course.cup.z);
      const ball = this.ball.mesh.position;
      const d = this.cam.dir;
      const to = ball
        .clone()
        .addScaledVector(d, -Math.cos(this.cam.pitch) * this.cam.dist)
        .add(new THREE.Vector3(0, Math.sin(this.cam.pitch) * this.cam.dist + 0.25, 0));
      const end = ball.clone().addScaledVector(d, 1.6);
      let pos, look;
      if (f.needY) this.flyPath(f);
      if (f.path) {
        // glide along the route, looking a few units ahead, then settle behind the ball
        const s = k * f.len;
        pos = this.flyAt(f, s);
        look = this.flyAt(f, s + 7).add(new THREE.Vector3(0, -5, 0));
        const b = Math.max(0, (u - 0.8) / 0.2), e = b * b * (3 - 2 * b);
        if (e > 0) { pos.lerp(to, e); look.lerp(end, e); }
      } else {
        const from = cup.clone().addScaledVector(d, 4).add(new THREE.Vector3(0, 6, 0));
        const mid = from.clone().lerp(to, 0.5).add(new THREE.Vector3(0, Math.max(this.course.size.x, this.course.size.z) * 0.45, 0));
        pos = from.clone().multiplyScalar((1 - k) * (1 - k)).addScaledVector(mid, 2 * k * (1 - k)).addScaledVector(to, k * k);
        look = cup.clone().lerp(end, k);
      }
      this.renderer.camera.position.copy(pos);
      this.renderer.camera.lookAt(look);
      if (u >= 1) { this.flyover = null; this.cam.snapTo(ball); }
      return;
    }
    // someone else's Agent: ease toward the positions they send (15 Hz)
    for (const mo of this.course.monsters) {
      const ag = mo.agent, q = ag?.target;
      if (!q || ag.by === this.myId) continue;
      const k = 1 - Math.exp(-dt * 12), p = ag.pos;
      ag.pos = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k, ry: q.ry ?? p.ry };
    }
    let target = this.ball.mesh.position;
    const victim = this.possessing && this.ghosts.position(this.possessing.target);
    if (this.agentCtl) { this.steerAgent(dt); const ap = this.agentCtl?.m.agent?.pos; if (ap) target = new THREE.Vector3(ap.x, ap.y + 0.3, ap.z); }
    else if (victim) target = victim;
    else if (this.hunter) target = this.hunterFocus || new THREE.Vector3(this.course.cup.x, this.course.cup.y, this.course.cup.z);
    else if (this.ball.state === 'holed' || this.relayWaiting) {
      const sp = this.spectate && this.ghosts.position(this.spectate);
      if (sp) target = sp;
      else { const c = this.ball.sinkCup || this.course.cup; target = new THREE.Vector3(c.x, c.y + 0.2, c.z); }
    }
    this.cam.target.copy(target);
    this.cam.update(dt);
  }

  sendState(force = false) {
    if (!this.ball || this.phase !== 'hole') return;
    const p = this.ball.state === 'sinking' || this.ball.state === 'holed' ? this.ball.mesh.position : this.ball.pos;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    this.link.send({
      t: 'st', p: [r3(p.x), r3(p.y), r3(p.z)], r: r3(this.ball.radius),
      s: this.falling || this.trip?.mainDead ? 'gone' : this.ball.state, k: this.strokes, g: this.ball.mods.ghost ? 1 : 0, lp: this.lp,
      cl: this.trip ? this.trip.clones.filter((c) => !c.dead && !c.holed).map((c) => { const q = c.pos; return [r3(q.x), r3(q.y), r3(q.z)]; }) : undefined,
    });
    const me = this.players.get(this.myId);
    if (me && me.strokes !== this.strokes) { me.strokes = this.strokes; this.playersDirty = true; }
  }

  /** Live leaderboard: rank, score against par so far, and strokes on this hole. */
  renderPlayers() {
    const plan = this.plan || [];
    const list = [...this.players.values()].filter((p) => p.connected !== false).map((p) => {
      const sc = p.scores || [];
      let total = 0, par = 0;
      sc.forEach((s, i) => { if (s !== null && s !== undefined) { total += s; par += HOLES[plan[i]]?.par ?? 0; } });
      return { ...p, total, toPar: total - par };
    }).sort((a, b) => (a.out ? 1 : 0) - (b.out ? 1 : 0) || a.toPar - b.toPar || a.total - b.total);
    let rank = 0, prev = null;
    list.forEach((p, i) => { if (p.toPar !== prev) { rank = i + 1; prev = p.toPar; } p.rank = p.out ? '💥' : rank; });
    this.ui.renderPlayers(list, this.myId);
  }

  updateScanner() {
    const pw = this.aim?.power ?? this.spaceCharge?.power ?? 0;
    const on = this.effects.has('scanner') && this.ball.state === 'idle' && this.cam.mode === 'chase' && !this.targeting && pw > 0.03;
    if (!on) { this.scanner?.hide(); return; }
    this.scanner ||= new Scanner(this.def, this.scene);
    const m = this.ball.mods;
    this.scanner.update(this.ball.pos, this.cam.yaw, pw, this.simTime,
      { radius: this.ball.radius, speedMul: m.speedMul, decelMul: m.decelMul, sticky: m.sticky, magnet: m.magnet, ghost: m.ghost, chip: this.effects.has('chip'), powerMul: this.effects.has('leash') ? 0.5 : 1 },
      { decelMul: this.env.decelMul, stickyWalls: this.env.stickyWalls, bumpers: this.env.bumpers });
  }

  // ---------- aim line ----------
  makeAimLine() {
    this.aimGroup = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false });
    this.aimDots = [];
    for (let i = 0; i < 14; i++) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), mat);
      this.aimGroup.add(d);
      this.aimDots.push(d);
    }
    this.aimMat = mat;
    this.scene.add(this.aimGroup);
  }

  updateAimLine() {
    const show = this.ball && this.ball.state === 'idle' && this.cam.mode === 'chase' && !this.targeting;
    this.aimGroup.visible = !!show;
    if (!show) return;
    const power = this.aim?.power ?? this.spaceCharge?.power ?? 0;
    const len = 0.8 + power * 5;
    const p = this.ball.mesh.position;
    const yaw = this.cam.yaw + this.currentWobble(power);
    const sx = Math.sin(yaw), sz = Math.cos(yaw);
    const t = performance.now() / 1000;
    this.aimDots.forEach((d, i) => {
      const f = ((i + (t * 2) % 1) / this.aimDots.length);
      d.position.set(p.x + sx * (this.ball.radius + f * len), p.y - this.ball.radius + 0.05, p.z + sz * (this.ball.radius + f * len));
      d.scale.setScalar(1 - f * 0.5);
    });
    this.aimMat.color.setHSL((120 - power * 120) / 360, 0.9, power > 0 ? 0.55 : 0.95);
    this.aimMat.opacity = power > 0 ? 0.95 : 0.55;
  }

  dispose() {
    if (this.finale) { const f = this.finale; this.finale = null; f.onDone = () => {}; f.finish(); }
    this.teardownHole();
    for (const d of this.disposers) d();
    this.scene.remove(this.aimGroup);
    this.link.onMessage = () => {};
    this.link.onClose = () => {};
  }
}

// The bigger feature areas live in src/game/client/, one file per area.
mixin(GameClient, RoleMethods, FlyoverMethods, EventMethods, CelebrationMethods, DamageMethods, AgentMethods, InventoryMethods, InputMethods);
