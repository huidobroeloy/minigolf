// GameClient methods: The hole preview: the camera flies from the cup back along def.route to the tee.
// Mixed into GameClient.prototype by src/game/client.js; `this` is the GameClient.
import * as THREE from 'three';

export class FlyoverMethods {
  /** The hole preview: along the route (cup → lane → tee) when the hole has one, else a plain arc. */
  makeFlyover(def) {
    const r = def.route;
    if (!r || r.length < 2) return { t: 0, dur: 3.2 };
    const pts = [...r].reverse();
    // sample the polyline every unit
    const raw = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      for (let k = 0; k < n; k++) raw.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
    }
    raw.push(pts[pts.length - 1]);
    const f = { t: 0, dur: 3.5, raw, tries: 0 };
    this.flyPath(f);
    return f;
  }

  /** Lays the flyover path 6 units over the ground. The ground is raycast, which only works once the
   * physics world has stepped, so until then it's flat and gets rebuilt on the next frames. */
  flyPath(f) {
    const def = this.def, raw = f.raw;
    const top = Math.max(def.tee[1], def.cup[1]) + 30;
    const ys = raw.map(([x, z]) => {
      const hit = this.physics.raycastDown({ x, y: top, z }, 80);
      return hit ? top - hit.dist : NaN;
    });
    f.needY = !ys.some(Number.isFinite) && ++f.tries < 30;
    // smooth the line so the camera glides through the corners and over walls and monsters
    const avg = (arr, i, w, g) => {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - w); j <= Math.min(arr.length - 1, i + w); j++) { const v = g(arr[j]); if (Number.isFinite(v)) { s += v; c++; } }
      return c ? s / c : NaN;
    };
    const fallback = (def.tee[1] + def.cup[1]) / 2;
    f.path = raw.map((p, i) => {
      const y = avg(ys, i, 4, (v) => v);
      return new THREE.Vector3(avg(raw, i, 3, (q) => q[0]), (Number.isFinite(y) ? y : fallback) + 6, avg(raw, i, 3, (q) => q[1]));
    });
    let len = 0;
    f.at = [0];
    for (let i = 1; i < f.path.length; i++) f.at.push(len += f.path[i].distanceTo(f.path[i - 1]));
    f.len = len;
    f.dur = Math.min(6, Math.max(3.5, len / 12));
  }

  /** A point `s` units along the flyover path. */
  flyAt(f, s) {
    const { path, at } = f;
    if (s <= 0) return path[0].clone();
    if (s >= f.len) return path[path.length - 1].clone();
    let i = 1;
    while (at[i] < s) i++;
    return path[i - 1].clone().lerp(path[i], (s - at[i - 1]) / (at[i] - at[i - 1] || 1));
  }

  skipFlyover() {
    // a tap that closes the sector map card doesn't also skip the preview behind it
    if (this.flyover && !this.ui.mapOpen && this.flyover.t > 0.3) this.flyover.t = this.flyover.dur;
  }
}
