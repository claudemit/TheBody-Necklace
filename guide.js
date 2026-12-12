const escapeText = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export async function makeGuide(beads, parts, scales, total, gap, viewer) {
  const order = beads.map(b => b.type);
  const kinds = [...new Set(order)];
  const images = new Map();
  const selected = viewer.selectedKey;
  let preview;
  try {
    viewer.setSelection(null);
    viewer.render();
    preview = viewer.renderer.domElement.toDataURL();
  } finally {
    viewer.setSelection(selected);
  }
  for (const type of kinds) images.set(type, await viewer.thumbnail(type));
  const picture = type => `<img alt="" src="${images.get(type)}">`;
  const label = type => escapeText(type + ' · ' + parts[type].name);
  const cards = kinds.map(type => {
    const part = parts[type];
    const size = (part.size_reference_mm * scales[type]).toFixed(1);
    const dimension = { clasp:'直径', cross:'长度', basic:'边长' }[part.role] || (part.base ? '边长' : '最长边');
    const count = order.filter(code => code === type).length;
    return `<article>${picture(type)}<div><strong>${label(type)}</strong><br>${dimension} ${size} mm</div><b>× ${count}</b></article>`;
  });
  const steps = order.map((type, i) => `<li><b>${String(i+1).padStart(2,'0')}</b>${picture(type)}<span>${label(type)}</span></li>`);
  const font = await fetch('./pirata-one.css');
  const face = font.ok ? (await font.text()).split('.brand-title')[0] : '';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>项链配珠清单</title><style>${face}
  *{box-sizing:border-box}body{margin:auto;max-width:960px;padding:4%;font:14px/1.6 system-ui,sans-serif;color:#302524}
  header{display:flex;align-items:center;gap:5%;border-bottom:1px solid #dacbc1;padding-bottom:18px}
  header img{width:45%;height:250px;object-fit:contain}
  em{font:36px "Pirata One",serif;color:#682b39}h1{font-size:24px;margin:4px 0 12px}
  h2{font-size:20px;margin:24px 0 6px}p{margin:0 0 12px}b{color:#782e40;white-space:nowrap}
  section,ol{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding:0}
  article,li{display:flex;align-items:center;gap:10px;padding:6px;border:1px solid #e6dbd3;break-inside:avoid;overflow-wrap:anywhere}
  article b{margin-left:auto;font-size:18px}article img{width:58px}ol{grid-template-columns:repeat(4,minmax(0,1fr))}
  li{flex-direction:column;gap:2px;text-align:center;font-size:12px}li img{width:48px}
  @media screen and (max-width:620px){section{grid-template-columns:1fr}ol{grid-template-columns:repeat(2,minmax(0,1fr))}header{display:block}header img{width:100%}}
  @page{size:A4;margin:12mm}
  @media print{body{padding:0;font-size:12px}header img{height:52mm}article img{width:12mm}main{break-before:page}li img{width:10mm}li{font-size:10px}h2,p{break-after:avoid}}
  </style><body><header><img src="${preview}" alt="整串项链预览"><div><em>Necklace Studio</em><h1>项链配珠清单</h1>
  预计链长 <b>${(total/10).toFixed(1)} cm</b><br>珠间距 ${gap} mm<br>共 ${kinds.length} 款 · ${order.length} 件（含卡扣）</div></header>
  <h2>01　按款式备料</h2><p>按图核对打印好的零件。每款右侧的数字是整条项链需要的件数。</p>
  <section>${cards.join('')}</section><main><h2>02　按编号穿珠</h2>
  <p>从 01 号卡扣开始，每行从左往右，按编号依次穿入。最后一颗穿完后，接回卡扣。</p>
  <ol>${steps.join('')}</ol></main></body></html>`;
}
