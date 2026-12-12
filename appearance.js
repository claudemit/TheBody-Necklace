export const settingsStorageKey = 'necklace-studio.preview.v1';
export const appearanceStorageKey = 'necklace-studio.appearance.v1';

export const claspVariants = {
  goldBlack: ['上金下黑', 'gold', 'black'],
  blackGold: ['上黑下金', 'black', 'gold'],
  allGold: ['全金', 'gold', 'gold'],
};

export const appearanceDefaults = {
  goldColor: '#D79676', goldMetalness: 1, goldRoughness: 0.42,
  blackColor: '#151413', blackMetalness: 0, blackRoughness: 0.8,
  environment: 1, exposure: 1.15, aVariant: 'goldBlack', bVariant: 'allRose',
};

const bounds = {
  goldMetalness: [0, 1], goldRoughness: [0, 1], blackMetalness: [0, 1], blackRoughness: [0, 1],
  environment: [0, 3], exposure: [0.2, 3],
};

export function pickAppearance(settings) {
  const result = {};
  for (const key of ['goldColor', 'blackColor']) {
    if (typeof settings?.[key] === 'string' && /^#[0-9a-f]{6}$/i.test(settings[key])) result[key] = settings[key];
  }
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const value = settings?.[key];
    if (Number.isFinite(value) && value >= min && value <= max) result[key] = value;
  }
  if (typeof settings?.flatShading === 'boolean') result.flatShading = settings.flatShading;
  if (typeof settings?.aVariant === 'string' && Object.hasOwn(claspVariants, settings.aVariant)) result.aVariant = settings.aVariant;
  if (['allRose', 'blackInset'].includes(settings?.bVariant)) result.bVariant = settings.bVariant;
  return result;
}

function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

export function readAppearance() {
  let saved = readStored(settingsStorageKey);
  if (saved?.version === 1) {
    const gold = saved.roseColor ?? saved.goldColor;
    saved = { ...saved, goldColor: typeof gold === 'string' && gold.toUpperCase() === '#D4A36F'
      ? appearanceDefaults.goldColor : gold };
  }
  return { ...pickAppearance(saved), ...pickAppearance(readStored(appearanceStorageKey)) };
}

export function publishAppearance(settings) {
  const patch = pickAppearance(settings);
  if (!Object.keys(patch).length) return;
  localStorage.setItem(appearanceStorageKey, JSON.stringify({ ...readAppearance(), ...patch }));
}

export function applySurfaceAppearance({ materials, finish, half, inset, defaultFlat, palette }, appearance, overrides = appearance) {
  const [, top, bottom] = claspVariants[appearance.aVariant];
  for (const [index, material] of materials.entries()) {
    const isInset = (inset || index === 1) && appearance.bVariant === 'blackInset';
    const color = isInset ? 'black' : half === 'top' ? top : half === 'bottom' ? bottom : finish;
    const configured = palette?.[color];
    material.color.set(overrides[color + 'Color'] ?? configured?.color ?? appearance[color + 'Color']);
    material.metalness = overrides[color + 'Metalness'] ?? configured?.metalness ?? appearance[color + 'Metalness'];
    material.roughness = overrides[color + 'Roughness'] ?? configured?.roughness ?? appearance[color + 'Roughness'];
    const flat = appearance.flatShading ?? defaultFlat;
    if (material.flatShading !== flat) {
      material.flatShading = flat;
      material.needsUpdate = true;
    }
  }
}

export function groupCrossFaces(geometry, floorMm) {
  const positions = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const outer = [];
  const inset = [];
  const onFloor = (vertex, floor) => Math.abs(positions.getY(vertex) - floor) < 0.000003;
  for (let offset = 0; offset < index.count; offset += 3) {
    const a = index.getX(offset);
    const b = index.getX(offset + 1);
    const c = index.getX(offset + 2);
    const floor = Math.sign(positions.getY(a)) * floorMm / 1000;
    if (!floor) { outer.push(a, b, c); continue; }
    const faces = onFloor(a, floor) && onFloor(b, floor) && onFloor(c, floor) ? inset : outer;
    faces.push(a, b, c);
  }
  geometry.setIndex(outer.concat(inset));
  geometry.clearGroups();
  geometry.addGroup(0, outer.length, 0);
  geometry.addGroup(outer.length, inset.length, 1);
}
