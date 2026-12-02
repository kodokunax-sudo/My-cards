const HILLS = [
  [-3050, -1950, 760, 78], [2380, -2380, 820, 108], [2820, 2180, 880, 94], [-3280, 2900, 730, 86],
  [300, -4050, 690, 92], [-4250, -750, 640, 76], [4420, 850, 580, 72], [900, 3970, 620, 84],
  [-1150, -3250, 540, 58], [1650, 950, 520, 48], [-650, -920, 520, 116], [720, 680, 540, 138],
  [-1850, 2350, 590, 132], [1220, -1580, 660, 142], [2450, 820, 700, 158], [-2850, 1850, 640, 146],
];
const RIDGES = [
  [-5100, -4200, -3150, -2500, 230, 132], [250, -5250, 1850, -3650, 270, 158],
  [1780, -1050, 3850, 1650, 250, 150], [-4550, 1050, -2920, 3700, 245, 128],
  [-1650, 3900, 250, 5050, 210, 105], [2650, 3150, 4450, 4300, 180, 96],
  [-3500, -500, -2550, 1250, 165, 88],
];
const RAVINES = [
  [-3900, -1800, -2600, -650, 34, 7.5], [900, -4300, 2050, -2750, 28, 6.2],
  [2500, 900, 3900, 2450, 31, 8.0], [-3050, 2550, -1450, 3650, 25, 5.8],
  [400, 1450, 1550, 2750, 22, 5.2],
];
const WIDTH_SCALE = 1.2;
const MALL_SITE = Object.freeze({ x: 2850, z: -2700, baseY: 28, fieldRadius: 1180 });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function gaussian(v, c, w) { const t = (v - c) / w; return Math.exp(-0.5 * t * t); }
function hash2(x, z, seed) { const v = Math.sin(x * 127.1 + z * 311.7 + seed * 74.7) * 43758.5453123; return v - Math.floor(v); }
function valueNoise(x, z, seed = 1) {
  const ix = Math.floor(x), iz = Math.floor(z), fx0 = x - ix, fz0 = z - iz;
  const fx = fx0 * fx0 * fx0 * (fx0 * (fx0 * 6 - 15) + 10);
  const fz = fz0 * fz0 * fz0 * (fz0 * (fz0 * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fz);
}
function distanceToSegment(px, pz, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz || 1;
  const t = clamp(((px - a.x) * dx + (pz - a.z) * dz) / len2, 0, 1);
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}
function distanceToPolyline(x, z, points) {
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i++) best = Math.min(best, distanceToSegment(x, z, points[i], points[i + 1]));
  return best;
}
function mainRiverX(z) { return -900 + 840 * Math.sin(z / 1200); }
function mainRiverStation(x, z) {
  let station = z;
  for (let i = 0; i < 4; i++) {
    const angle = station / 1200, centreX = mainRiverX(station), slope = 0.7 * Math.cos(angle);
    const curve = -(840 / (1200 * 1200)) * Math.sin(angle), dx = x - centreX, dz = z - station;
    const derivative = -dx * slope - dz, second = 1 + slope * slope - dx * curve;
    station = clamp(station - derivative / Math.max(0.2, second), -5000, 5000);
  }
  return { station, distance: Math.hypot(x - mainRiverX(station), z - station) };
}
function mainRiverHalfWidth(z) {
  const pools = Math.max(gaussian(z, -2850, 420), gaussian(z, 250, 520), gaussian(z, 2380, 460));
  const pinch = Math.max(gaussian(z, -1580, 300), gaussian(z, 1280, 320), gaussian(z, 3550, 280));
  return clamp(14 + 4.2 * Math.sin(z / 960 + 0.8) + 2.1 * Math.sin(z / 370) + pools * 5.2 - pinch * 5.4, 9.2, 23.5);
}
function tributaryZ(x) { return 4200 + 180 * Math.sin(x / 650); }
function tributaryStation(x, z) {
  let station = x;
  for (let i = 0; i < 4; i++) {
    const angle = station / 650, centreZ = tributaryZ(station), slope = (180 / 650) * Math.cos(angle);
    const curve = -(180 / (650 * 650)) * Math.sin(angle), dx = x - station, dz = z - centreZ;
    const derivative = dx - dz * slope, second = 1 + slope * slope - dz * curve;
    station = clamp(station - derivative / Math.max(0.2, second), -3200, 3200);
  }
  return { station, distance: Math.hypot(x - station, z - tributaryZ(station)) };
}
function tributaryHalfWidth(x) {
  const wide = Math.max(gaussian(x, -1450, 430), gaussian(x, 900, 400));
  const narrow = Math.max(gaussian(x, -300, 280), gaussian(x, 2050, 300));
  return clamp(10.8 + 2.8 * Math.sin(x / 720 - 0.4) + wide * 3.8 - narrow * 3.0, 7.2, 17.5);
}
function createBaseHeight(routePoints, grassRadius) {
  return (x, z) => {
    if (Math.hypot(x, z) > grassRadius + 30) return null;
    const broad = (valueNoise(x / 1750, z / 1750, 11) - 0.5) * 104;
    const rolling = (valueNoise(x / 520, z / 520, 17) - 0.5) * 42;
    const detail = (valueNoise(x / 175, z / 175, 23) - 0.5) * 16;
    const fineRelief = (valueNoise(x / 86, z / 86, 29) - 0.5) * 5.8;
    const microRelief = (valueNoise(x / 48, z / 48, 37) - 0.5) * 5 + (valueNoise(x / 21, z / 21, 41) - 0.5) * 1.8 + (valueNoise(x / 9, z / 9, 43) - 0.5) * 0.55;
    const ridgeNoise = 1 - Math.abs(valueNoise(x / 760, z / 760, 31) * 2 - 1);
    let height = broad + rolling + detail + fineRelief + microRelief + (ridgeNoise - 0.44) * 23;
    for (const [hx, hz, radius, peak] of HILLS) { const dx = x - hx, dz = z - hz; height += peak * Math.exp(-(dx * dx + dz * dz) / (2 * radius * radius)); }
    for (const [ax, az, bx, bz, width, peak] of RIDGES) {
      const dx = bx - ax, dz = bz - az, lengthSq = dx * dx + dz * dz;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / lengthSq, 0, 1);
      const nx = ax + dx * t, nz = az + dz * t, distance = Math.hypot(x - nx, z - nz);
      const endFade = Math.min(1, 0.28 + Math.min(t, 1 - t) * 4.2);
      height += peak * Math.exp(-(distance * distance) / (2 * width * width)) * endFade;
    }
    const parkBlend = 1 - smoothstep(210, 390, Math.hypot(x, z));
    const houseBlend = 1 - smoothstep(38, 82, Math.hypot(x + 1600, z - 900));
    const trailBlend = 1 - smoothstep(12, 34, distanceToPolyline(x, z, routePoints));
    const protectedFlat = Math.max(parkBlend, houseBlend, trailBlend);
    height *= 1 - protectedFlat;
    const gullyNoise = valueNoise(x / 610, z / 610, 49);
    const gully = Math.pow(Math.max(0, 1 - Math.abs(gullyNoise * 2 - 1)), 5);
    const shallowErosion = Math.pow(Math.max(0, 1 - Math.abs(valueNoise(x / 245, z / 245, 53) * 2 - 1)), 4);
    height -= (gully * 10.5 + shallowErosion * 2.2) * (1 - protectedFlat);
    let erosion = 0;
    for (const [ax, az, bx, bz, width, depth] of RAVINES) {
      const distance = distanceToSegment(x, z, { x: ax, z: az }, { x: bx, z: bz });
      const channel = Math.exp(-Math.pow(distance / width, 2) * 1.7);
      const shoulder = Math.exp(-Math.pow(distance / (width * 2.8), 2) * 0.75);
      erosion = Math.max(erosion, channel * depth + shoulder * depth * 0.22);
    }
    height -= erosion * (1 - protectedFlat);
    const fieldX = x - MALL_SITE.x;
    const fieldZ = z - MALL_SITE.z;
    const fieldDistance = Math.hypot(fieldX, fieldZ);
    const hill = (cx, cz, rx, rz, peak) => peak * Math.exp(-0.5 * (
      ((fieldX - cx) / rx) ** 2 + ((fieldZ - cz) / rz) ** 2
    ));
    const perimeterRise = 15 * Math.exp(-0.5 * ((fieldDistance - 1010) / 112) ** 2);
    const meadowHeight = 8 +
      hill(-560, -220, 350, 380, 26) +
      hill(560, -260, 390, 350, 30) +
      hill(120, 650, 420, 340, 19) +
      perimeterRise +
      (valueNoise(x / 420, z / 420, 211) - 0.5) * 3.5 +
      (valueNoise(x / 760, z / 760, 223) - 0.5) * 2.2;
    const fieldBlend = 1 - smoothstep(760, MALL_SITE.fieldRadius, fieldDistance);
    height = lerp(height, meadowHeight, fieldBlend);
    const mallBlend = 1 - smoothstep(188, 292, fieldDistance);
    height = lerp(height, 28, mallBlend);
    return clamp(height, -65, 225);
  };
}
function createRiverProfiles(baseHeightAt) {
  function measureBanks(cx, cz, nx, nz, halfWidth) {
    const nearOffset = halfWidth + 3.5, shoulderOffset = halfWidth + 48;
    const sample = (offset) => baseHeightAt(cx + nx * offset, cz + nz * offset) ?? 0;
    const nearLeft = sample(nearOffset), nearRight = sample(-nearOffset);
    const shoulderLeft = sample(shoulderOffset), shoulderRight = sample(-shoulderOffset);
    const meanNear = (nearLeft + nearRight) * 0.5, meanShoulder = (shoulderLeft + shoulderRight) * 0.5;
    const bankRise = Math.max(0, meanShoulder - meanNear, shoulderLeft - nearLeft, shoulderRight - nearRight);
    return { lowerBank: Math.min(nearLeft, nearRight), bankRise, bankDifference: Math.abs(nearLeft - nearRight) };
  }
  function mainBankData(station) {
    const slope = 0.7 * Math.cos(station / 1200), normalLength = Math.hypot(1, slope);
    const width = mainRiverHalfWidth(station) * WIDTH_SCALE;
    return measureBanks(mainRiverX(station), station, 1 / normalLength, -slope / normalLength, width);
  }
  function sideBankData(station) {
    const slope = (180 / 650) * Math.cos(station / 650), normalLength = Math.hypot(slope, 1);
    const width = tributaryHalfWidth(station) * WIDTH_SCALE;
    return measureBanks(station, tributaryZ(station), -slope / normalLength, 1 / normalLength, width);
  }
  const mainSurfaceFromBanks = (s) => { const b = mainBankData(s); return b.lowerBank - 0.32 + 0.045 * Math.sin(s / 510) + 0.025 * Math.sin(s / 177); };
  const mainDepthFromBanks = (s) => { const b = mainBankData(s); const w = mainRiverHalfWidth(s) * WIDTH_SCALE; return clamp(3.8 + w * 0.24 + b.bankRise * 0.95 + b.bankDifference * 0.12, 5.2, 23); };
  const sideSurfaceFromBanks = (s) => { const b = sideBankData(s); return b.lowerBank - 0.30 + 0.035 * Math.sin(s / 430 + 0.4); };
  const sideDepthFromBanks = (s) => { const b = sideBankData(s); const w = tributaryHalfWidth(s) * WIDTH_SCALE; return clamp(3.4 + w * 0.24 + b.bankRise * 0.9 + b.bankDifference * 0.10, 4.8, 19); };
  let junctionX = -1100;
  for (let i = 0; i < 8; i++) junctionX = mainRiverX(tributaryZ(junctionX));
  const junctionStation = tributaryZ(junctionX);
  const junctionSurface = Math.min(mainSurfaceFromBanks(junctionStation), sideSurfaceFromBanks(junctionX));
  const junctionDepth = Math.max(mainDepthFromBanks(junctionStation), sideDepthFromBanks(junctionX));
  const mainBlend = (s) => 1 - smoothstep(90, 620, Math.abs(s - junctionStation));
  const sideBlend = (s) => 1 - smoothstep(90, 620, Math.abs(s - junctionX));
  return {
    mainSurface: (s) => lerp(mainSurfaceFromBanks(s), junctionSurface, mainBlend(s)),
    mainDepth: (s) => lerp(mainDepthFromBanks(s), junctionDepth, mainBlend(s)),
    tributarySurface: (s) => lerp(sideSurfaceFromBanks(s), junctionSurface, sideBlend(s)),
    tributaryDepth: (s) => lerp(sideDepthFromBanks(s), junctionDepth, sideBlend(s)),
  };
}
function createAnalyticHeight(baseHeightAt, profiles, bridgeDeckTopY, grassRadius) {
  return (x, z) => {
    if (Math.hypot(x, z) > grassRadius + 30) return null;
    let height = baseHeightAt(x, z) ?? 0;
    const main = mainRiverStation(x, z), mainWidth = mainRiverHalfWidth(main.station);
    const mainSurface = profiles.mainSurface(main.station), mainDepth = profiles.mainDepth(main.station);
    const mainWaterWidth = mainWidth * WIDTH_SCALE;
    const mainProfile = main.distance <= mainWaterWidth
      ? mainSurface - mainDepth + smoothstep(mainWidth * 0.28, mainWaterWidth, main.distance) * mainDepth
      : mainSurface + smoothstep(mainWaterWidth, mainWaterWidth + 18, main.distance) * 1.45;
    height = lerp(height, mainProfile, 1 - smoothstep(mainWaterWidth + 15, mainWaterWidth + 58, main.distance));
    const side = tributaryStation(x, z), sideWidth = tributaryHalfWidth(side.station);
    const sideSurface = profiles.tributarySurface(side.station), sideDepth = profiles.tributaryDepth(side.station);
    const sideWaterWidth = sideWidth * WIDTH_SCALE;
    const sideProfile = side.distance <= sideWaterWidth
      ? sideSurface - sideDepth + smoothstep(sideWidth * 0.28, sideWaterWidth, side.distance) * sideDepth
      : sideSurface + smoothstep(sideWaterWidth, sideWaterWidth + 16, side.distance) * 1.25;
    height = lerp(height, sideProfile, 1 - smoothstep(sideWaterWidth + 14, sideWaterWidth + 52, side.distance));
    const bridgeX = 1 - smoothstep(45, 190, Math.abs(x + 692));
    const bridgeZ = 1 - smoothstep(8, 22, Math.abs(z - 300));
    const bridgeBlend = bridgeX * bridgeZ;
    const bridgeTarget = lerp(height, bridgeDeckTopY - 0.18, bridgeBlend);
    height = Math.min(height, bridgeTarget);
    return clamp(height, -65, 225);
  };
}
export function generateTerrainChunkData(options) {
  const { cx, cz, originX, originZ, chunkSize = 800, cellsPerChunk = 64, grassRadius = 5600, poolRadius = 52, plazaRadius = 175, routePoints = [], bridgeDeckTopY = 3, colors: palette } = options;
  const baseHeightAt = createBaseHeight(routePoints, grassRadius);
  const profiles = createRiverProfiles(baseHeightAt);
  const heightAt = createAnalyticHeight(baseHeightAt, profiles, bridgeDeckTopY, grassRadius);
  const step = chunkSize / cellsPerChunk, side = cellsPerChunk + 3;
  const positions = new Float32Array(side * side * 3);
  const colors = new Float32Array(side * side * 3);
  const uvs = new Float32Array(side * side * 2);
  const normalIndices = [], indices = [], lowIndices = [];
  for (let iz = 0; iz < side; iz++) {
    const z = originZ + (iz - 1) * step;
    for (let ix = 0; ix < side; ix++) {
      const x = originX + (ix - 1) * step, index = (iz * side + ix) * 3;
      const radius = Math.hypot(x, z), h = heightAt(x, z) ?? 0;
      const underPlaza = 1 - smoothstep(plazaRadius - 8, plazaRadius + 26, radius);
      positions[index] = x; positions[index + 1] = h - 0.62 * underPlaza; positions[index + 2] = z;
      const uv = (iz * side + ix) * 2; uvs[uv] = x / 16; uvs[uv + 1] = z / 16;
      const variation = valueNoise(x / 115, z / 115, 61);
      const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
      let color = mix(palette.grass, palette.low, (1 - variation) * 0.32);
      color = mix(color, palette.high, smoothstep(35, 90, h) * 0.62);
      color = mix(color, palette.rock, smoothstep(0.12, 0.42, Math.abs(h) / 225) * smoothstep(75, 145, h) * 0.58);
      const tint = 0.92 + variation * 0.16;
      colors[index] = color[0] * tint; colors[index + 1] = color[1] * tint; colors[index + 2] = color[2] * tint;
    }
  }
  const cellIsVisible = (ix, iz) => {
    const z = originZ + (iz - 0.5) * step, nearestZ = clamp(0, z - step * 0.5, z + step * 0.5);
    const x = originX + (ix - 0.5) * step, nearestX = clamp(0, x - step * 0.5, x + step * 0.5);
    const radius = Math.hypot(nearestX, nearestZ);
    return radius >= poolRadius + 0.8 && radius <= grassRadius;
  };
  for (let iz = 0; iz < cellsPerChunk + 2; iz++) for (let ix = 0; ix < cellsPerChunk + 2; ix++) {
    if (!cellIsVisible(ix, iz)) continue;
    const a = iz * side + ix, b = a + 1, c = a + side, d = c + 1;
    normalIndices.push(a, c, b, b, c, d);
    if (ix >= 1 && ix <= cellsPerChunk && iz >= 1 && iz <= cellsPerChunk) indices.push(a, c, b, b, c, d);
  }
  for (let iz = 1; iz <= cellsPerChunk; iz += 2) for (let ix = 1; ix <= cellsPerChunk; ix += 2) {
    let valid = true;
    for (let sz = 0; sz < 2 && valid; sz++) for (let sx = 0; sx < 2; sx++) if (!cellIsVisible(ix + sx, iz + sz)) { valid = false; break; }
    if (valid) {
      const a = iz * side + ix, b = a + 2, c = a + side * 2, d = c + 2;
      lowIndices.push(a, c, b, b, c, d);
      continue;
    }
    for (let sz = 0; sz < 2; sz++) for (let sx = 0; sx < 2; sx++) {
      const cellX = ix + sx, cellZ = iz + sz;
      if (!cellIsVisible(cellX, cellZ)) continue;
      const a = cellZ * side + cellX, b = a + 1, c = a + side, d = c + 1;
      lowIndices.push(a, c, b, b, c, d);
    }
  }
  if (!indices.length) return null;

  // Match BufferGeometry.computeVertexNormals() on the main thread, but do
  // the triangle accumulation in the worker so mesh assembly stays light.
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < normalIndices.length; i += 3) {
    const ia = normalIndices[i] * 3;
    const ib = normalIndices[i + 1] * 3;
    const ic = normalIndices[i + 2] * 3;
    const abx = positions[ia] - positions[ib];
    const aby = positions[ia + 1] - positions[ib + 1];
    const abz = positions[ia + 2] - positions[ib + 2];
    const cbx = positions[ic] - positions[ib];
    const cby = positions[ic + 1] - positions[ib + 1];
    const cbz = positions[ic + 2] - positions[ib + 2];
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
    normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
    normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }

  return {
    positions, colors, uvs, normals,
    indices: Uint16Array.from(indices),
    lowIndices: Uint16Array.from(lowIndices),
    centerX: originX + chunkSize * 0.5,
    centerZ: originZ + chunkSize * 0.5, cx, cz,
  };
}