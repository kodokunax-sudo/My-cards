function seededRandom(seed) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
}

function createChunkRandom(cx, cz, salt = 1) {
  const seed = (Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 19349663) ^ Math.imul(salt | 0, 83492791)) >>> 0;
  return seededRandom(seed || 1);
}

function hash2(x, z, seed) {
  const value = Math.sin(x * 127.1 + z * 311.7 + seed * 74.7) * 43758.5453123;
  return value - Math.floor(value);
}

function valueNoise(x, z, seed = 1) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx0 = x - ix, fz0 = z - iz;
  const fx = fx0 * fx0 * fx0 * (fx0 * (fx0 * 6 - 15) + 10);
  const fz = fz0 * fz0 * fz0 * (fz0 * (fz0 * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fz;
}

function distanceToSegment(px, pz, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const lengthSquared = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lengthSquared));
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}

function inReservedArea(x, z, routePoints) {
  if (Math.hypot(x, z) < 245) return true;
  if (Math.hypot(x + 1600, z - 900) < 62) return true;
  for (let i = 0; i < routePoints.length - 1; i++) {
    if (distanceToSegment(x, z, routePoints[i], routePoints[i + 1]) < 22) return true;
  }
  if (Math.abs(x - (-900 + 840 * Math.sin(z / 1200))) < 70) return true;
  if (Math.abs(z - (4200 + 180 * Math.sin(x / 650))) < 52) return true;
  return false;
}

export function generateForestChunkData({ cx, cz, chunkSize = 640, cell = 16, half = 5520, routePoints = [] }) {
  const random = createChunkRandom(cx, cz, 71);
  const left = cx * chunkSize, top = cz * chunkSize;
  const minIX = Math.max(0, Math.ceil((left + half) / cell));
  const maxIX = Math.min(Math.floor((2 * half) / cell), Math.ceil((left + chunkSize + half) / cell) - 1);
  const minIZ = Math.max(0, Math.ceil((top + half) / cell));
  const maxIZ = Math.min(Math.floor((2 * half) / cell), Math.ceil((top + chunkSize + half) / cell) - 1);
  const trees = [];
  for (let ix = minIX; ix <= maxIX; ix++) {
    const x0 = -half + ix * cell;
    for (let iz = minIZ; iz <= maxIZ; iz++) {
      const z0 = -half + iz * cell;
      const x = x0 + (random() - 0.5) * cell * 0.82;
      const z = z0 + (random() - 0.5) * cell * 0.82;
      if (Math.hypot(x, z) > half || inReservedArea(x, z, routePoints)) continue;
      const forestMask = valueNoise(x / 1250, z / 1250, 71) * 0.62 + valueNoise(x / 2650, z / 2650, 73) * 0.38;
      if (forestMask < 0.30 || random() > 0.44) continue;
      const pine = random() < 0.34;
      const scale = 0.78 + random() * 0.88;
      const rotation = random() * Math.PI * 2;
      const hue = random();
      const variant = pine ? Math.floor(random() * 3) : Math.floor(random() * 5);
      trees.push({
        id: 1000000000 + ix * 1000 + iz,
        x, z, scale, rotation, hue, pine, variant,
      });
    }
  }
  return trees;
}