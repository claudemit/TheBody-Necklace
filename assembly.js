const turn = 2 * Math.PI;

export function threadTwistRadians(key, spreadDegrees) {
  let hash = Math.imul(key ^ 0x9e3779b9, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  const sample = ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff;
  return (2 * sample - 1) * spreadDegrees * Math.PI / 180;
}

export function parseSequence(text, catalog) {
  const codes = Object.keys(catalog);
  const codeSet = new Set(codes);
  const parts = [];
  for (const chunk of text.trim().toUpperCase().split(/[\s,，]+/).filter(Boolean)) {
    if (codeSet.has(chunk)) {
      parts.push(chunk);
      continue;
    }
    const tails = Array(chunk.length + 1);
    tails[chunk.length] = [];
    for (let index = chunk.length - 1; index >= 0; index--) {
      for (const code of codes) {
        const tail = tails[index + code.length];
        if (tail === undefined || !chunk.startsWith(code, index)) continue;
        if (tail === false || tails[index] !== undefined) {
          tails[index] = false;
          break;
        }
        tails[index] = [code, ...tail];
      }
    }
    if (!tails[0]) throw new Error('存在未知、已下架或有歧义的编码，请用空格分隔有效零件编码。');
    parts.push(...tails[0]);
  }
  if (parts.length < 3 || parts.length > 80) throw new Error('请输入 3～80 个零件。');
  return parts;
}

export function formatSequence(ids, catalog) {
  const compact = ids.join('');
  try {
    if (parseSequence(compact, catalog).join(' ') === ids.join(' ')) return compact;
  } catch {}
  return ids.join(' ');
}

export function layoutLoop(parts, metadata, scales, gap) {
  const lengths = parts.map(id => {
    const { entry, exit } = metadata[id].threading;
    return Math.hypot(...exit.map((value, axis) => value - entry[axis])) * scales[id];
  });
  const chords = lengths.flatMap(length => [length, gap]);
  const total = chords.reduce((sum, length) => sum + length, 0);
  const longest = Math.max(...chords);
  if (!(longest < total - longest)) throw new Error('这组跨度无法闭合。请增加零件或调整间距。');
  const longestIndex = chords.indexOf(longest);
  const minor = (length, radius) => 2 * Math.asin(Math.min(1, length / (2 * radius)));
  let low = longest / 2;
  let high = total;
  const spansCenter = chords.reduce((sum, length) => sum + minor(length, low), 0) >= turn;
  // A cyclic polygon can have one major arc when its longest edge lies across the center.
  if (!spansCenter) high = longest / Math.sqrt(Number.EPSILON);
  for (let i = 0; i < 80; i++) {
    const radius = (low + high) / 2;
    const sum = chords.reduce((value, length) => value + minor(length, radius), 0);
    const tooSmall = spansCenter ? sum > turn : sum < 2 * minor(longest, radius);
    if (tooSmall) low = radius;
    else high = radius;
  }
  const radius = (low + high) / 2;
  let angle = -minor(lengths[0], radius) / 2;
  const points = chords.map((length, index) => {
    const point = [radius * Math.sin(angle), 0, radius * Math.cos(angle)];
    const arc = minor(length, radius);
    angle += !spansCenter && index === longestIndex ? turn - arc : arc;
    return point;
  });
  return { points, radius, total };
}
