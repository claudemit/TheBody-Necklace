import { beadDimensions, customerPreviewVersion, defaultDesign, maxBeads, planDesign, roleCodes } from './design.js';
import { maxBasicGroupSize, maxSuggestedCrosses, suggestDesign } from './suggest-design.js';
import { appearanceStorageKey, readAppearance, settingsStorageKey } from './appearance.js';
import { makeGuide } from './guide.js';
import { StudioViewer } from './studio-viewer.js';

const $ = id => document.getElementById(id);
let parts, viewer, typeScales, beads, selectedKey, design;
let currentCatalog;
let catalogRequest = 0;
let liveParts;
let libraryType;
let shape = 'ellipse';
let gapMm = $('gap').valueAsNumber;
let key = 0;
let revision = 0;
let queued = 0;
const catalog = new Map();
const groupFields = new Map();
const customTypeSizes = new Map();
function scaleGroup(type) {
  const base = parts[type].role === 'decorative' ? parts[type].base : null;
  return base ? roleCodes(parts, 'decorative').filter(id => parts[id].base === base) : [type];
}

function customerDimensions(type) {
  const part = parts[type];
  const defaults = currentCatalog.default_preview_sizes_mm ?? {};
  const base = part.role === 'decorative' ? part.base : null;
  return beadDimensions(part, defaults[type] ?? defaults[base]);
}

function setTypeSize(type, mm) {
  customTypeSizes.set(type, mm);
  typeScales[type] = mm / parts[type].size_reference_mm;
}

function sizeLabel(type, scale) {
  return (parts[type].size_reference_mm * scale).toFixed(1);
}

function setGroupSize(type, mm) {
  const group = scaleGroup(type);
  for (const member of group) setTypeSize(member, mm);
  beads = beads.map(bead => group.includes(bead.type) && bead.scale !== null ? { ...bead, scale: null } : bead);
}

function showSize(id, type, scale) {
  const { min, max } = customerDimensions(type);
  const value = sizeLabel(type, scale);
  for (const input of [$(id), $(id + '-exact')]) {
    input.min = min;
    input.max = max;
    input.value = value;
  }
}

function bindDimension(id, update) {
  const slider = $(id);
  const exact = $(id + '-exact');
  slider.addEventListener('input', () => {
    exact.value = slider.valueAsNumber.toFixed(1);
    update(slider.valueAsNumber);
  });
  const commit = () => {
    if (!exact.reportValidity()) return;
    slider.value = exact.value;
    update(exact.valueAsNumber);
  };
  exact.addEventListener('change', commit);
  exact.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commit();
  });
}

function clearSuggestion() {
  $('suggest-summary').textContent = '';
}

function downloadFile(name, contents, type) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([contents], { type }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function allowedParts(data) {
  const available = [];
  for (const [code, current] of Object.entries(data.parts)) {
    if (!current.enabled) continue;
    const preview = customerPreviewVersion(current);
    if (preview) available.push([code, preview]);
  }
  return Object.fromEntries(available);
}

async function fetchCatalog() {
  const response = await fetch('./parts.json', { cache: 'no-cache' });
  if (!response.ok) throw new Error('找不到零件配置。');
  return response.json();
}

function updateCatalog() {
  liveParts = allowedParts(currentCatalog);
  const draftParts = Object.fromEntries((beads ?? []).filter(({ type }) => parts[type]).map(({ type }) => [type, parts[type]]));
  parts = { ...draftParts, ...liveParts };
  for (const type of Object.keys(parts)) {
    const { reference, initial } = customerDimensions(type);
    typeScales[type] = (customTypeSizes.get(type) ?? initial) / reference;
  }
  if (!liveParts[libraryType]) libraryType = roleCodes(liveParts, 'basic')[0] ?? Object.keys(liveParts).find(type => liveParts[type].role !== 'clasp');
  if (viewer) viewer.parts = parts;
  renderGroupFields();
}

function renderGroupFields() {
  const types = roleCodes(liveParts, 'basic').sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const fields = $('suggest-group-counts');
  $('suggest-group').hidden = !types.length;
  if (types.join(' ') === [...fields.children].map(label => label.dataset.type).join(' ')) return;
  const labels = types.map((type, index) => {
    if (groupFields.has(type)) return groupFields.get(type);
    const label = document.createElement('label');
    label.dataset.type = type;
    label.textContent = type + ' 颗数';
    const input = document.createElement('input');
    Object.assign(input, {
      type: 'number', min: '0', max: String(maxBasicGroupSize), step: '1', required: true,
      value: String(Math.floor(4 / types.length) + Number(index < 4 % types.length)),
    });
    label.append(input);
    groupFields.set(type, label);
    return label;
  });
  fields.replaceChildren(...labels);
}

async function refreshCatalog() {
  const request = ++catalogRequest;
  try {
    const next = await fetchCatalog();
    if (request !== catalogRequest || next.revision === currentCatalog.revision) return;
    currentCatalog = next;
    updateCatalog();
    renderCatalog();
    changed();

  } catch { /* Keep the current usable catalog if the server is temporarily unavailable. */ }
}

const createBead = type => ({ key: ++key, type, scale: null });
const currentIndex = () => beads.findIndex(bead => bead.key === selectedKey);
const announce = message => { $('edit-status').textContent = message; };

function button(text, className, label) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  if (label) el.setAttribute('aria-label', label);
  return el;
}

function selectBead(key) {
  const bead = beads.find(item => item.key === key);
  if (!bead) return;
  selectedKey = key;
  renderEditor();

  announce('已选第 ' + (currentIndex() + 1) + ' 颗 ' + parts[bead.type].name);
}

function renderEditor() {
  const index = currentIndex();
  const bead = beads[index];
  const counts = Object.fromEntries(Object.keys(parts).map(type => [type, 0]));
  for (const item of beads) counts[item.type]++;
  $('bead-count').textContent = beads.length + ' 颗';
  $('counts').textContent = Object.entries(counts).filter(([, count]) => count)
    .map(([type, count]) => type + ' × ' + count).join('　');
  for (const [type, el] of catalog) el.setAttribute('aria-pressed', String(type === libraryType));
  const seen = new Set();
  const active = new Set();
  const roles = {clasp:'clasp', cross:'cross', basic:'basic', decorative:'decorative'};
  for (const type of Object.keys(parts).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))) {
    if (seen.has(type)) continue;
    const group = scaleGroup(type);
    group.forEach(key => seen.add(key));
    const role = roles[parts[type].role] ?? 'decorative';
    const first = role + '-scale';
    const id = active.has(first) ? 'group-size-' + active.size : first;
    active.add(id);
    if (!$(id)) {
      const row = $(first).closest('.dimension-row').cloneNode(true);
      row.innerHTML = row.innerHTML.replaceAll(first, id).replaceAll(role + '-unit', id + '-unit');
      $('dimension-controls').querySelector('details').before(row);
      bindDimension(id, mm => { setGroupSize($(id).dataset.part, mm); changed(); });
    }
    const label = {clasp:'卡扣直径',cross:'十字架长度',basic:'基础珠边长',decorative:parts[type].base ? '造型珠边长' : '最长边'}[role];
    const field = $(id);
    field.closest('.dimension-row').hidden = !type;
    if (!type) continue;
    field.dataset.part = type;

    $(id + '-label').textContent = (group.length > 2 ? group[0] + '～' + group.at(-1) : group.join('、')) + ' ' + label;
    const saved = beads.find(b => group.includes(b.type) && b.scale != null);
    showSize(id, type, saved ? saved.scale * parts[saved.type].size_reference_mm / parts[type].size_reference_mm : typeScales[type]);
  }
  for (const row of document.querySelectorAll('#dimension-controls > .dimension-row')) {
    row.hidden = !active.has(row.querySelector('input').id);
  }
  const claspSelected = parts[libraryType]?.role === 'clasp';
  $('replace').disabled = !liveParts[libraryType] || !bead || bead.type === libraryType || (index === 0) !== claspSelected;
  $('remove').disabled = index < 1 || beads.length <= 3;
  $('add').disabled = !liveParts[libraryType] || claspSelected || beads.length >= maxBeads;
  $('preview-selected-bead').textContent = bead ? '第 ' + (index + 1) + ' 颗 · ' + bead.type + ' ' + parts[bead.type].name : '';
  $('pick-guide').textContent = bead ? '正在编辑第 ' + (index + 1) + ' 颗（' + bead.type + '）。选好下方款式，再添加或替换。' : '先在项链上点选一颗珠子。';
  viewer.setSelection(selectedKey);
}

function moveBead(id, to) {
  const from = beads.findIndex(bead => bead.key === id);
  if (from === to || from < 1 || to < 1 || to >= beads.length) return;
  const [bead] = beads.splice(from, 1);
  beads.splice(to, 0, bead);
  selectedKey = id;
  changed();
  announce(parts[bead.type].name + '已移动到第 ' + (to + 1) + ' 颗。');
}

function showMetric(id, value, unit) {
  const el = $(id);
  el.textContent = value;
  if (unit) {
    const suffix = document.createElement('small');
    suffix.textContent = unit;
    el.append(suffix);
  }
}

function showStats() {
  const cm = $('target').valueAsNumber;
  for (const preset of document.querySelectorAll('[data-cm]')) {
    preset.setAttribute('aria-pressed', String(preset.dataset.cm ? Number(preset.dataset.cm) === cm : ![...document.querySelectorAll('[data-cm]')].some(b => b.dataset.cm && Number(b.dataset.cm) === cm)));
  }
  $('suggest-design').textContent = $('target').validity.valid ? '按 ' + cm + ' cm 随机配珠' : '按长度随机配珠';
  if (!design) {
    for (const id of ['length', 'difference', 'diameter']) showMetric(id, '—');
    return;
  }
  showMetric('length', (design.totalMm / 10).toFixed(1), 'cm');
  showMetric('diameter', (design.diameterMm / 10).toFixed(1), 'cm');
  const target = $('target');
  const diff = design.totalMm / 10 - target.valueAsNumber;
  const delta = target.validity.valid ? (Math.abs(diff) < 0.05 ? '吻合' : (diff > 0 ? '超出 ' : '少 ') + Math.abs(diff).toFixed(1)) : '—';
  showMetric('difference', delta, delta === '—' || delta === '吻合' ? '' : 'cm');
}

async function updatePreview() {
  const version = ++revision;
  const snapshot = [...beads];
  const status = $('scene-status');
  const retry = $('retry-models');
  retry.hidden = true;
  status.style.removeProperty('--loaded');
  let plan;
  try {
    plan = planDesign(snapshot, parts, typeScales, gapMm, shape, viewer.handEnabled);
  } catch (error) {
    viewer.clear();
    design = null;
    showStats();
    $('length-review').hidden = true;
    status.textContent = error.message;
    return;
  }
  design = plan;
  showStats();
  $('length-review').hidden = !snapshot.some(({ type }) => parts[type].threading.status !== 'user_confirmed_preview');
  try {
    const complete = await viewer.setDesign(snapshot, plan, shape, $('twist-spread').valueAsNumber,
      (done, total, displayed, failed) => {
        if (version !== revision) return;
        if (displayed && !$('preview-poster').hidden) {
          $('preview-poster').hidden = true;
          performance.mark('necklace-3d-ready');
          $('viewport').dataset.readyMs = String(Math.round(performance.now()));
        }
        if (displayed) updateViewHint();
        if (failed) {
          status.textContent = `${failed} 款模型加载失败。已载入 ${done} / ${total} 款。`;
          retry.hidden = false;
        } else if (done < total) {
          status.textContent = displayed ? `可旋转 · 已载入 ${done} / ${total} 款` : `正在载入 3D 珠型 ${done} / ${total}`;
        }
        status.style.setProperty('--loaded', (100 * done / total) + '%');
      });
    if (version === revision && complete) {
      status.textContent = '';
      status.style.removeProperty('--loaded');
      return true;
    }
  } catch (error) {
    if (version !== revision) return;
    status.style.removeProperty('--loaded');
    status.textContent = '模型加载失败。' + error.message;
    retry.hidden = false;
  }
}

function updateViewHint() {
  const placement = $('viewport').dataset.handPlacement;
  $('view-hint').textContent = placement === 'unavailable' ? '当前组合无法在指尖稳定搭挂'
    : shape === 'figure-eight' && placement === 'hanging' ? '当前尺寸无法绕过双手，已改为指尖搭挂'
    : '拖珠子排序 · 拖空白旋转';
}

function syncPreviewControls() {
  const showHand = viewer.handEnabled;
  for (const button of document.querySelectorAll('button[data-shape]')) {
    button.setAttribute('aria-pressed', String(button.dataset.shape === shape));
  }
  $('hand-reference').setAttribute('aria-pressed', String(showHand));
  $('hand-size').hidden = !showHand;
  $('hand-credit').hidden = !showHand;
}

function changed() {
  clearSuggestion();
  renderEditor();
  cancelAnimationFrame(queued);
  queued = requestAnimationFrame(updatePreview);
}

function wireControls() {
  let feedbackTimer;
  document.querySelector('.mix').addEventListener('invalid', e => { e.currentTarget.open = true; }, true);
  const stage = $('stage');
  const backdrops = stage.querySelectorAll('[data-backdrop-option]');
  for (const button of backdrops) {
    button.onclick = () => {
      stage.dataset.backdrop = button.dataset.backdropOption;
      for (const option of backdrops) option.setAttribute('aria-pressed', String(option === button));
      viewer.setStudioBackdrop(stage.dataset.backdrop);
    };
  }
  const presets = document.querySelectorAll('[data-cm]');
  for (const preset of presets) preset.onclick = () => {
    if (!preset.dataset.cm) {
      for (const button of presets) button.setAttribute('aria-pressed', String(button === preset));
      $('target').focus();
      $('target').select();
      return;
    }
    $('target').value = preset.dataset.cm;
    $('target').dispatchEvent(new Event('input'));
  };
  $('target').addEventListener('input', () => {
    clearSuggestion();
    showStats();
  });
  $('gap').addEventListener('input', event => {
    const input = event.currentTarget;
    if (input.validity.valid) {
      gapMm = input.valueAsNumber;
      changed();
    }
  });
  $('gap').addEventListener('blur', () => { $('gap').value = gapMm; });
  for (const el of document.querySelectorAll('button[data-shape]')) {
    el.onclick = () => {
      shape = el.dataset.shape;
      syncPreviewControls();
      changed();
    };
  }
  $('reset-view').onclick = () => viewer.reset();
  $('retry-models').onclick = () => updatePreview();
  $('twist-spread').addEventListener('input', event => {
    const degrees = event.currentTarget.valueAsNumber;
    $('twist-spread-value').value = degrees ? '±' + degrees + '°' : '0°';
    changed();
  });
  const handLength = $('hand-length');
  bindDimension('hand-length', cm => {
    viewer.setHandLength(Math.round(cm * 10));
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(updatePreview);
  });
  $('hand-reference').onclick = async event => {
    $('hand-reference').dataset.used = 'true';
    const toggle = event.currentTarget;
    const visible = toggle.getAttribute('aria-pressed') !== 'true';
    toggle.disabled = true;
    try {
      await viewer.setHandReference(visible);
      syncPreviewControls();
      cancelAnimationFrame(queued);
      await updatePreview();
      announce(visible ? '已显示手托参照，手长 ' + handLength.value + ' 厘米。' : '已隐藏手部参照。');
    } catch {
      $('view-hint').textContent = '手部参照加载失败，请重试';
      announce('手部参照加载失败，请重试。');
    } finally {
      toggle.disabled = false;
    }
  };
  const updateTypeSize = (type, mm) => {
    setGroupSize(type, mm);
    changed();
  };
  for (const id of ['clasp-scale', 'cross-scale', 'basic-scale', 'decorative-scale']) {
    bindDimension(id, mm => updateTypeSize($(id).dataset.part, mm));
  }
  const crosses = $('suggest-crosses');
  crosses.max = maxSuggestedCrosses;
  crosses.addEventListener('input', clearSuggestion);
  $('suggest-group-counts').addEventListener('input', clearSuggestion);
  $('suggest-design').onclick = () => {
    clearSuggestion();
    const target = $('target');
    if (!target.reportValidity() || !$('gap').reportValidity() || !crosses.reportValidity()) return;
    const fields = [...$('suggest-group-counts').children];
    if (!fields.every(label => label.control.reportValidity())) return;
    const perGroup = Object.fromEntries(fields.map(label => [label.dataset.type, label.control.valueAsNumber]));
    const targetMm = target.valueAsNumber * 10;
    try {
      const available = Object.fromEntries(Object.keys(liveParts).map(type => [type, parts[type]]));
      const draft = suggestDesign(targetMm, available, typeScales, gapMm, crosses.valueAsNumber, beads, Math.random, perGroup, shape);
      const proposal = planDesign(draft, parts, typeScales, gapMm, shape, viewer.handEnabled);
      const delta = (proposal.totalMm - targetMm) / 10;
      const difference = Math.abs(delta) < 0.05 ? '与目标吻合' : (delta > 0 ? '超出 ' : '少 ') + Math.abs(delta).toFixed(1) + ' cm';
      const counts = Object.fromEntries(roleCodes(available, 'basic').map(type => [type, 0]));
      for (const { type } of draft) if (Object.hasOwn(counts, type)) counts[type]++;
      const basicCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
      const groupCount = basicCount / Object.values(perGroup).reduce((sum, count) => sum + count, 0);
      const mix = Object.entries(counts).filter(([, count]) => count).map(([type, count]) => type + ' × ' + count).join('、');
      beads = draft.map(({ type, scale }) => ({ ...createBead(type), scale }));
      selectedKey = beads[1].key;
      changed();
      $('suggest-summary').textContent = '已应用 · ' + draft.length + ' 颗 · ' + groupCount + ' 组 · 基础珠 ' + mix + '（'
        + Math.round(basicCount / draft.length * 100) + '%） · 估算 ' + (proposal.totalMm / 10).toFixed(1) + ' cm · ' + difference;
    } catch (error) {
      $('suggest-summary').textContent = error.message;
    }
  };
  $('add').onclick = () => {
    if (!liveParts[libraryType] || beads.length >= maxBeads || parts[libraryType].role === 'clasp') return;
    const bead = createBead(libraryType);
    const index = currentIndex();
    beads.splice(index < 0 ? beads.length : index + 1, 0, bead);
    selectedKey = bead.key;
    changed();
    announce('已添加 ' + parts[bead.type].name);
  };
  $('replace').onclick = () => {
    const index = currentIndex();
    if (!liveParts[libraryType] || index < 0 || (index === 0) !== (parts[libraryType].role === 'clasp')) return;
    beads[index] = { ...beads[index], type: libraryType, scale: null };
    changed();
    announce('第 ' + (index + 1) + ' 颗已替换为' + parts[libraryType].name);
  };
  $('remove').onclick = () => {
    const index = currentIndex();
    if (index < 1 || beads.length <= 3) return;
    beads.splice(index, 1);
    selectedKey = beads[Math.max(1, Math.min(index, beads.length - 1))].key;
    changed();
    announce('已删除第 ' + (index + 1) + ' 颗珠子');
  };
  $('print-list').onclick = async event => {
    const button = event.currentTarget;
    const feedback = $('order-feedback');
    clearTimeout(feedbackTimer);
    button.disabled = true;
    button.textContent = '正在生成图文清单…';
    try {
      const version = revision;
      if (!design || Number($('viewport').dataset.beads) !== beads.length) throw Error();
      const guide = await makeGuide(beads, parts, typeScales, design.totalMm, gapMm, viewer);
      if (revision !== version) throw Error();
      downloadFile('项链配珠清单.html', guide, 'text/html;charset=utf-8');
      feedback.textContent = '已生成图文清单，用浏览器打开即可查看或打印。';
    } catch (error) {
      console.error(error);
      feedback.textContent = '清单未生成，请等预览更新完成后重试。';
    } finally {
      button.disabled = false;
      button.textContent = '↓ 导出配珠清单';
      feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 5500);
    }
  };
}

async function init() {
  currentCatalog = await fetchCatalog();
  typeScales = {};
  updateCatalog();
  beads = defaultDesign(parts, currentCatalog.default_sequence, currentCatalog.parts).map(createBead);
  selectedKey = beads[1].key;
  viewer = new StudioViewer($('viewport'), parts);
  viewer.enableBeadPicking(selectBead, (key, target) => moveBead(key, beads.findIndex(b => b.key === target)));
  viewer.setStudioBackdrop($('stage').dataset.backdrop);
  viewer.setAppearance(readAppearance());
  renderCatalog();
  wireControls();
  window.addEventListener('storage', event => {
    if (event.key === 'necklace-studio.catalog-revision') { void refreshCatalog(); return; }
    if ((event.key !== null && event.key !== appearanceStorageKey && event.key !== settingsStorageKey)) return;
    viewer.setAppearance(readAppearance());
  });
  window.addEventListener('focus', refreshCatalog);
  setInterval(() => { if (!document.hidden) void refreshCatalog(); }, 12000);
  syncPreviewControls();
  $('studio').inert = false;
  renderEditor();
  await updatePreview();
  const handToggle = $('hand-reference');
  if (handToggle.dataset.used) return;
  handToggle.disabled = true;
  try {
    await viewer.setHandReference(true);
    syncPreviewControls();
    await updatePreview();
  } catch {
    announce('手部参照加载失败，请重试。');
  } finally {
    handToggle.disabled = false;
  }
}

function renderCatalog() {
  $('catalog').replaceChildren();
  catalog.clear();
  const enabled = Object.entries(currentCatalog.parts).filter(([, part]) => part.enabled)
    .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }));
  for (const [type, current] of enabled) {
    const part = parts[type];
    const canAssemble = Boolean(liveParts[type]);
    if (current.role === 'clasp' && roleCodes(liveParts, 'clasp').length === 1) continue;
    const el = button('', 'piece');
    el.disabled = !canAssemble;
    const image = document.createElement('img');
    image.alt = '';
    if ((part ?? current).thumbnail) image.src = (part ?? current).thumbnail;
    const name = document.createElement('span');
    const typeLabel = document.createElement('span');
    typeLabel.className = 'piece-code';
    typeLabel.textContent = type;
    name.append(typeLabel, current.name);
    el.append(image, name);
    const status = canAssemble ? '' : '暂不可选';
    if (status) {
      const note = document.createElement('span');
      note.className = 'piece-status';
      note.textContent = status;
      el.append(note);
    }
    el.onclick = () => {
      libraryType = type;
      void viewer.load(type).catch(() => {});
      renderEditor();
    };
    $('catalog').append(el);
    catalog.set(type, el);
  }
}

init().catch(error => {
  if (error.name === 'WebGLUnavailable') {
    $('scene-status').textContent = error.message;
    return;
  }
  $('scene-status').textContent = '';
  $('startup-status').textContent = '工作台无法启动。' + error.message;
});
