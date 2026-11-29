// Tuning constants shared by GameClient and its method modules.

export const EMOTES = ['😂', '😡', '👏', '💀'];
export const MAX_INV = 3;

// XANA hunter: energy (regenerates 8/s up to 100) and what each tool costs
export const HUNTER_TOOLS = { agent: 60, creativity: 25, volcano: 35, swarm: 40 };
export const HUNTER_REGEN = 8;
// the XANA eye: how fast your ball must hit a monster to devirtualize it, and who can't be hit there

export const WEAK_SPEED = 6;
export const WEAK_PROOF = new Set(['kolossusBoss', 'kolossus', 'boulder', 'tumbleweed', 'guardian', 'magma', 'marabounta', 'kolossusRoam', 'fang']);
// where each monster carries the Eye of XANA (docs/lore.md): a fast hit only counts from that side.
// Monsters not listed can be hit anywhere; a Creeper dies to any hit at all (codelyoko.fr: "any simple attack")
export const EYE_SIDE = { kankrelat: 1, blok: 1, hornet: 1, tarantula: 1, megatank: 1, shark: 1, kongre: 1, ninja: 1, krabe: -1 };
