import { roleCodes, maxBeads, planDesign, threadingLengthMm } from './design.js';

const minBasicBeads = Math.ceil(maxBeads * 0.6);
export const maxSuggestedCrosses = maxBeads - 1 - minBasicBeads - Math.ceil(minBasicBeads / 4);
export const maxBasicGroupSize = maxBeads - 2;

function shuffle(values, random) {
  for (let index = values.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [values[index], values[other]] = [values[other], values[index]];
  }
  return values;
}

function arrangeGroups(clasp, group, decorative, random) {
  return [clasp, ...decorative.flatMap(type => [...shuffle([...group], random), type])];
}

export function suggestDesign(targetMm, parts, scales, gapMm, crossCount = 1, currentBeads = [], random = Math.random, groupCounts, shape = 'circle') {
  const clasp = roleCodes(parts, 'clasp')[0];
  const basicTypes = roleCodes(parts, 'basic');
  const cross = roleCodes(parts, 'cross')[0];
  const decorative = roleCodes(parts, 'decorative');
  const accent = decorative.find(type => type === 'E');
  const decorativeTypes = decorative.filter(type => type !== accent);
  if (!clasp || !basicTypes.length || !decorative.length || (crossCount && !cross)) {
    throw new Error('现有上架零件不足以满足卡扣、基础珠、造型珠和十字架的配珠规则。');
  }
  let group;
  if (groupCounts) {
    const counts = basicTypes.map(type => groupCounts[type] ?? 0);
    const groupSize = counts.reduce((sum, count) => sum + count, 0);
    if (counts.some(count => !Number.isInteger(count) || count < 0) || groupSize > maxBasicGroupSize) {
      throw new Error(`每组基础珠数量须为非负整数，合计最多 ${maxBasicGroupSize} 颗。`);
    }
    if (groupSize < 2) throw new Error('每组至少需要 2 颗基础珠，才能满足基础珠占比规则。');
    group = basicTypes.flatMap((type, index) => Array(counts[index]).fill(type));
  }
  const overrides = {};
  for (const bead of currentBeads) {
    if (bead.scale != null) (overrides[bead.type] ??= []).push(bead.scale);
  }
  const scaleAt = (type, index) => overrides[type]?.[index] ?? null;
  const spans = Object.fromEntries(Object.entries(parts).map(([type, part]) => [type, threadingLengthMm(part)]));
  const size = (type, index) => spans[type] * (scaleAt(type, index) ?? scales[type]) + gapMm;
  let base = size(clasp, 0);
  for (let index = 0; index < crossCount; index++) base += size(cross, index);
  const basicOrder = [];
  const basicLengths = [0];
  const usedBasics = {};
  while (basicOrder.length < maxBeads) {
    for (const type of group ?? shuffle([...basicTypes], random)) {
      const count = usedBasics[type] ?? 0;
      basicLengths.push(basicLengths.at(-1) + size(type, count));
      basicOrder.push(type);
      usedBasics[type] = count + 1;
    }
  }
  const minGroupSize = group?.length ?? 3;
  const maxGroupSize = group?.length ?? 4;
  let combinations = new Map([[0, { types: [], length: 0, visits: 1 }]]);
  let best;
  let tied = 0;
  for (let d = 1; 1 + crossCount + (1 + minGroupSize) * d <= maxBeads; d++) {
    const next = new Map();
    for (const entry of combinations.values()) {
      // Reserve one group boundary for E. Draw other styles without replacement per cycle.
      const drawn = entry.types.length - Number(Boolean(accent));
      const cycle = drawn > 0 ? drawn % decorativeTypes.length : 0;
      const pool = accent && d === 1 ? [accent] : decorativeTypes;
      for (const type of pool) {
        if (cycle && entry.types.slice(-cycle).includes(type)) continue;
        const occurrence = entry.types.filter(member => member === type).length;
        const sum = entry.length + size(type, occurrence);
        // Keep a representative per 0.1 mm bucket so nearby lengths stay distinguishable.
        const bucket = Math.round(sum * 10);
        const previous = next.get(bucket);
        const visits = (previous?.visits ?? 0) + 1;
        if (!previous || random() < 1 / visits) next.set(bucket, { types: [...entry.types, type], length: sum, visits });
        else previous.visits = visits;
      }
    }
    combinations = next;
    const minC = Math.max(minGroupSize * d, Math.ceil(1.5 * (1 + crossCount + d)));
    const maxC = Math.min(maxGroupSize * d, maxBeads - 1 - crossCount - d);
    if (minC > maxC) continue;
    for (const entry of combinations.values()) {
      for (let c = minC; c <= maxC; c++) {
        const length = base + basicLengths[c] + entry.length;
        const error = Math.abs(length - targetMm);
        if (!best || error < best.error - 1e-8) {
          best = { ...entry, c, error };
          tied = 1;
        } else if (Math.abs(error - best.error) < 1e-8 && random() < 1 / ++tied) {
          best = { ...entry, c, error };
        }
      }
    }
  }
  if (!best) throw new Error('在最多 80 颗的范围内无法满足基础珠至少占 60%。请调整每组数量或十字架数量。');

  const placeAtBottom = shape === 'circle' || shape === 'ellipse';
  const attempts = shape === 'ellipse' ? 64 : 120;
  const targetAngle = (random() * 2 - 1) * 15;
  const basicSet = new Set(basicTypes);
  let result;
  let bestScore = Infinity;
  for (let attempt = 0; attempt < (placeAtBottom ? attempts : 1); attempt++) {
    const decor = best.types.slice(accent ? 1 : 0);
    if (accent) decor.splice(Math.floor(random() * (decor.length + 1)), 0, accent);
    const types = group ? arrangeGroups(clasp, group, decor, random)
      : arrangeAutomatic(clasp, basicOrder, best.c, decor, random);
    const slots = types.flatMap((type, index) =>
      basicSet.has(type) && basicSet.has(types[index - 1]) ? [index] : []);
    if (placeAtBottom) {
      const distances = [0];
      for (const type of types) distances.push(distances.at(-1) + size(type, 0));
      slots.sort((a, b) => Math.abs(distances[a] - distances.at(-1) / 2)
        - Math.abs(distances[b] - distances.at(-1) / 2));
      // Try nearby slots on both sides of the bottom to leave room for E.
      if (crossCount === 1 && slots.length > 1 && attempt > 0) {
        const slotIndex = Math.floor(random() * Math.min(4, slots.length));
        [slots[0], slots[slotIndex]] = [slots[slotIndex], slots[0]];
      }
    } else shuffle(slots, random);
    for (const slot of slots.slice(0, crossCount).sort((a,b) => b-a)) types.splice(slot, 0, cross);
    const used = {};
    const draft = types.map(type => {
      const occurrence = used[type] ?? 0;
      used[type] = occurrence + 1;
      return { type, scale: scaleAt(type, occurrence) };
    });
    if (!placeAtBottom || (!accent && !crossCount)) return draft;
    const { points } = planDesign(draft, parts, scales, gapMm, shape);
    let score = 0;
    for (const [index, type] of types.entries()) {
      if (type !== accent && type !== cross) continue;
      const [x,,z] = points[index * 2];
      const [nextX,,nextZ] = points[index * 2 + 1];
      const angle = Math.atan2(x + nextX, z + nextZ) * 180 / Math.PI;
      score += Math.max(0, Math.abs(angle) - 15) * 1000 + Math.abs(angle - targetAngle);
    }
    if (score < 5) return draft;
    if (score < bestScore) {
      bestScore = score;
      result = draft;
    }
  }
  return result;
}

function arrangeAutomatic(clasp, basicOrder, basicCount, decor, random) {
  const runs = shuffle(decor.map((_, i) => i < basicCount - 3 * decor.length ? 4 : 3), random);
  const basics = shuffle(basicOrder.slice(0, basicCount), random);
  return [clasp, ...decor.flatMap((type, i) => [...basics.splice(0, runs[i]), type])];
}
