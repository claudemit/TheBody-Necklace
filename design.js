import { layoutLoop, parseSequence } from './assembly.js';

export const maxBeads = 80;
export function roleCodes(parts, role) {
  return Object.keys(parts).filter(id => parts[id].role === role);
}

export function hasThreading(part) {
  const { entry, exit } = part?.threading ?? {};
  return Array.isArray(entry) && Array.isArray(exit) && entry.length === 3 && exit.length === 3 &&
    entry.every(Number.isFinite) && exit.every(Number.isFinite) && entry.some((value, axis) => value !== exit[axis]);
}

export function customerPreviewVersion(part) {
  if (part.file && hasThreading(part)) return part;
  return (part.history ?? []).find(version =>
    version.file && hasThreading(version) && version.threading.status === 'user_confirmed_preview');
}

export function beadDimensions(part, defaultSizeMm) {
  const reference = part.size_reference_mm;
  const [min, max] = part.size_range_mm ?? [reference * 0.6, reference];
  const initial = defaultSizeMm ?? reference * (part.default_scale ?? 1);
  return { reference, initial, min: Math.min(min, initial), max: Math.max(max, initial) };
}

export function threadingLengthMm(part) {
  const { entry, exit, path_length_mm } = part.threading;
  return path_length_mm ?? 1000 * Math.hypot(...exit.map((component, axis) => component - entry[axis]));
}

export function parseDesign(code, parts) {
  const types = parseSequence(code, parts);
  if (parts[types[0]].role !== 'clasp' || types.slice(1).some(type => parts[type].role === 'clasp')) {
    throw new Error('组合必须以唯一的卡扣零件开头。');
  }
  return types;
}

export function defaultDesign(parts, preset = '', configured = parts) {
  try { return parseDesign(preset, parts); } catch {}
  const basics = roleCodes(parts, 'basic');
  if (basics.length) {
    try {
      let index = 0;
      const sequence = parseDesign(preset, configured).map(type => parts[type] ? type :
        configured[type].role === 'basic' ? basics[index++ % basics.length] : type);
      if (sequence.every(type => parts[type])) return sequence;
    } catch {}
  }
  const clasp = roleCodes(parts, 'clasp')[0];
  const fillers = basics.length ? basics : roleCodes(parts, 'bead').concat(roleCodes(parts, 'decorative'));
  if (!clasp || !fillers.length) throw new Error('零件库至少需要一款卡扣和一款可装配的珠子。');
  return [clasp, ...Array.from({ length: 6 }, (_, index) => fillers[index % fillers.length])];
}

function ellipsePoints(chords) {
  const aspect = 0.76;
  const turn = 2 * Math.PI;
  const deltaFor = (length, radius, angle) => {
    const distance = delta => 2 * radius * Math.sin(delta / 2)
      * Math.hypot(aspect * Math.cos(angle + delta / 2), Math.sin(angle + delta / 2));
    let low = 0;
    let high = Math.min(Math.PI, 2 * Math.asin(Math.min(1, length / (2 * radius * aspect))));
    if (distance(high) < length - 1e-12) return Infinity;
    for (let i = 0; i < 38; i++) {
      const mid = (low + high) / 2;
      if (distance(mid) < length) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };
  const walk = (radius, points) => {
    let angle = -deltaFor(chords[0], radius, 0) / 2;
    if (!Number.isFinite(angle)) return Infinity;
    const start = angle;
    for (const chord of chords) {
      points?.push([radius * aspect * Math.sin(angle), 0, radius * Math.cos(angle)]);
      angle += deltaFor(chord, radius, angle);
      if (!Number.isFinite(angle)) return Infinity;
    }
    return angle - start;
  };
  let low = Math.max(...chords) / 2;
  let high = chords.reduce((sum, length) => sum + length, 0);
  for (let i = 0; i < 42; i++) {
    const mid = (low + high) / 2;
    if (walk(mid) > turn) low = mid;
    else high = mid;
  }
  const points = [];
  if (Math.abs(walk(high, points) - turn) > 1e-7) {
    throw new Error('这组零件无法按当前间距排成椭圆，请试试圆形或调整组合。');
  }
  return points;
}

function figureEightPoints(chords) {
  const turn = 2 * Math.PI;
  const anchor = Math.PI / 2;
  const point = angle => [0.59 * Math.sin(2 * angle), 0.19 * Math.cos(angle) ** 5, Math.sin(angle)];
  const deltaFor = (length, radius, angle) => {
    if (length < 1e-12) return 0;
    const [x, y, z] = point(angle);
    const squaredLength = (length / radius) ** 2;
    const distanceSquared = delta => {
      const [a, b, c] = point(angle + delta);
      return (a - x) ** 2 + (b - y) ** 2 + (c - z) ** 2;
    };
    const step = Math.PI / 40;
    let high = step;
    while (high <= Math.PI && distanceSquared(high) < squaredLength) high += step;
    if (high > Math.PI) return Infinity;
    let low = high - step;
    for (let i = 0; i < 32; i++) {
      const mid = (low + high) / 2;
      if (distanceSquared(mid) < squaredLength) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };
  const walk = (radius, points) => {
    const lead = deltaFor(chords[0], radius, anchor);
    if (!Number.isFinite(lead)) return Infinity;
    let angle = anchor - lead / 2;
    const start = angle;
    for (const chord of chords) {
      points?.push(point(angle).map(component => component * radius));
      angle += deltaFor(chord, radius, angle);
      if (!Number.isFinite(angle)) return Infinity;
    }
    return angle - start;
  };
  let low = Math.max(...chords) / 3;
  let high = chords.reduce((sum, length) => sum + length, 0);
  for (let i = 0; i < 42; i++) {
    const mid = (low + high) / 2;
    if (walk(mid) > turn) low = mid;
    else high = mid;
  }
  const points = [];
  if (Math.abs(walk(high, points) - turn) > 1e-7) {
    throw new Error('当前组合太短或零件跨度差异太大，无法排成 8 字。请增加珠子或切换其他形态。');
  }
  return points;
}

export function planDesign(beads, parts, typeScales, gapMm, shape = 'circle', supported = false) {
  const scales = beads.map(bead => bead.scale ?? typeScales[bead.type]);
  const references = beads.map(bead => parts[bead.type]);
  const gap = gapMm / 1000;
  const circle = layoutLoop(beads.map((_, index) => index), references, scales, gap);
  const chords = circle.points.map((point, index) =>
    Math.hypot(...point.map((component, axis) => component - circle.points[(index + 1) % circle.points.length][axis])));
  const points = shape === 'figure-eight' && !supported ? figureEightPoints(chords)
    : shape === 'ellipse' ? ellipsePoints(chords) : circle.points;
  const internal = references.reduce((sum, part, index) => sum + threadingLengthMm(part) * scales[index], 0);
  const totalMm = internal + beads.length * gapMm;
  return {
    points: points.map(([x, y, z]) => [-x, y, -z]),
    chords,
    scales,
    totalMm,
    diameterMm: totalMm / Math.PI,
    provisional: references.some(({ threading }) => threading.length_verified !== true || threading.path_length_mm == null),
  };
}
