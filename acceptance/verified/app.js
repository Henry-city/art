const rootURL = new URL('./', import.meta.url);
const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 12;
const fail = (message) => { throw new Error(message); };
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 240) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const date = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const slug = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);

export function resourceURL(value, base) {
  if (!text(value, 1024)) fail('资源路径必须使用本地相对路径。');
  const path = value.replace(/\.glb\?v=[0-9a-f]{20}$/, '.glb');
  if (!/^(?:\.\/)?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(path)) fail('资源路径必须使用本地相对路径。');
  const url = new URL(value, base);
  if (url.origin !== rootURL.origin || !url.pathname.startsWith(rootURL.pathname)) fail('资源超出发布目录。');
  return url.href;
}
function link(value, base) {
  if (!record(value) || !text(value.label, 80)) fail('链接信息不完整。');
  return { label: value.label, url: resourceURL(value.url, base) };
}
function media(value, base, video = false) {
  if (!record(value)) fail('媒体信息不完整。');
  const result = { url: resourceURL(value.url, base) };
  if (value.poster !== undefined) result.poster = resourceURL(value.poster, base);
  if (video) {
    if (!['video/mp4', 'video/webm'].includes(value.type)) fail('视频类型须为 MP4 或 WebM。');
    result.type = value.type;
  } else if (!new URL(result.url).pathname.toLowerCase().endsWith('.glb')) fail('模型文件须为 GLB。');
  return result;
}
export function validateIndex(data, base) {
  if (!record(data) || data.schemaVersion !== 1 || !text(data.generatedAt, 40) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(data.generatedAt) || Number.isNaN(Date.parse(data.generatedAt)) || !Array.isArray(data.packages) || data.packages.length > 1000) fail('目录格式不符合约定。');
  const ids = new Set();
  const catalogs = new Set();
  const packages = data.packages.map((item) => {
    if (!record(item) || !slug(item.id) || ids.has(item.id) || !text(item.title) || !date(item.acceptedAt) || !Number.isSafeInteger(item.assetCount) || item.assetCount < 0 || item.assetCount > 100000) fail('验收包信息不完整或重复。');
    const catalog = resourceURL(item.catalog, base);
    if (catalogs.has(catalog) || !new URL(catalog).pathname.endsWith('.json')) fail('验收包目录路径不正确。');
    ids.add(item.id); catalogs.add(catalog);
    return { id: item.id, title: item.title, acceptedAt: item.acceptedAt, assetCount: item.assetCount, catalog };
  });
  const total = packages.reduce((sum, item) => sum + item.assetCount, 0);
  const minimum = Math.max(0, ...packages.map((item) => item.assetCount));
  if (data.uniqueAssetCount !== undefined && (!Number.isSafeInteger(data.uniqueAssetCount) || data.uniqueAssetCount < minimum || data.uniqueAssetCount > total)) fail('已展示资产数量不符合约定。');
  return { generatedAt: data.generatedAt, uniqueAssetCount: data.uniqueAssetCount, packages };
}
export function validatePackage(data, item) {
  if (!record(data) || data.schemaVersion !== 1 || data.id !== item.id || data.title !== item.title || data.acceptedAt !== item.acceptedAt || !Array.isArray(data.assets) || data.assets.length !== item.assetCount) fail('验收包与目录摘要不一致。');
  const ids = new Set();
  return data.assets.map((asset) => {
    if (!record(asset) || !text(asset.id, 160) || ids.has(asset.id) || !text(asset.name) || !text(asset.category, 80) || !date(asset.acceptedAt) || !record(asset.videos)) fail('资产信息不完整或重复。');
    ids.add(asset.id);
    if (asset.policy && asset.policy.preview !== undefined && (typeof asset.policy.preview !== 'string' || asset.policy.preview.length > 6000 || asset.policy.preview.split('\n').length > 80 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(asset.policy.preview))) fail('policy 核心代码摘录超出限制。');
    return { id: asset.id, name: asset.name, category: asset.category, acceptedAt: asset.acceptedAt,
      asset: link(asset.asset, item.catalog), policy: { ...link(asset.policy, item.catalog), preview: asset.policy.preview }, criteria: link(asset.criteria, item.catalog),
      model: media(asset.model, item.catalog), videos: { shoulder: media(asset.videos.shoulder, item.catalog, true), wrist: media(asset.videos.wrist, item.catalog, true) } };
  });
}
async function readJSON(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error', signal: controller.signal, cache: 'no-store' });
    if (!response.ok) fail('目录暂不可用。');
    if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) fail('目录过大。');
    const body = await response.text();
    if (body.length > 20 * 1024 * 1024) fail('目录过大。');
    return JSON.parse(body);
  } finally { clearTimeout(timer); }
}
function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}
function action(label, handler) {
  const node = el('button', '', label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}
function anchor(info) {
  const node = el('a', 'action', info.label);
  node.href = info.url;
  node.target = '_blank'; node.rel = 'noopener noreferrer';
  return node;
}
function videoPanel(title, info) {
  const panel = el('section', 'media-item');
  panel.append(el('h4', '', title));
  const shell = el('div', 'video-shell');
  const status = el('p', 'media-status'); status.setAttribute('role', 'status');
  const load = action(`加载${title}`, () => {
    const video = document.createElement('video');
    video.controls = true; video.preload = 'none'; video.playsInline = true;
    video.setAttribute('aria-label', title);
    if (info.poster) video.poster = info.poster;
    const source = document.createElement('source'); source.src = info.url; source.type = info.type;
    video.append(source);
    source.addEventListener('error', () => { status.textContent = '视频暂不可用，可使用下方链接打开文件。'; status.classList.add('error'); });
    video.addEventListener('error', () => { status.textContent = '视频暂不可用，可使用下方链接打开文件。'; status.classList.add('error'); });
    video.addEventListener('loadedmetadata', () => { status.textContent = '已就绪。使用播放器控件播放。'; });
    shell.replaceChildren(video); shell.classList.remove('video-shell');
    status.textContent = '点击播放器的播放按钮开始观看。';
    video.focus();
  });
  shell.append(load, el('p', '', '点击后读取视频，不自动播放。'));
  const fileLink = el('a', '', '直接打开视频文件'); fileLink.href = info.url; fileLink.target = '_blank'; fileLink.rel = 'noopener noreferrer';
  const linkLine = el('p', 'model-help'); linkLine.append(fileLink);
  panel.append(shell, status, linkLine);
  return panel;
}
function modelPanel(asset) {
  const panel = el('section', 'media-item model-item');
  panel.append(el('h4', '', '交互式 3D 模型'));
  const shell = el('div', 'model-shell');
  const status = el('p', 'media-status'); status.setAttribute('role', 'status');
  const load = action('加载 3D 模型', async () => {
    load.disabled = true; status.textContent = '正在读取本地查看器并检查模型…'; status.classList.remove('error');
    try {
      const preview = await import('./model-preview.js');
      await preview.mountModel(shell, asset.model, asset.name, status);
    } catch (error) {
      status.textContent = error && error.publicMessage ? error.publicMessage : '模型暂不可用，可使用下方链接下载查看。';
      status.classList.add('error'); load.disabled = false;
    }
  });
  shell.append(load);
  const download = el('a', '', '下载 GLB 文件'); download.href = asset.model.url; download.target = '_blank'; download.rel = 'noopener noreferrer';
  const info = el('p', 'model-help', '支持自包含、未压缩的 GLB 2.0 静态预览。旋转、缩放可使用触控、鼠标或模型下方按钮。');
  const fileLine = el('p', 'model-help'); fileLine.append(download);
  panel.append(shell, status, info, fileLine);
  return panel;
}
function assetCard(asset) {
  const card = el('article', 'asset');
  const head = el('div', 'asset-head');
  head.append(el('p', 'asset-id', asset.id), el('h3', '', asset.name), el('p', 'asset-meta', `${asset.category} · 团队验收日期 ${asset.acceptedAt}`));
  const links = el('div', 'asset-links');
  links.append(anchor(asset.asset), anchor(asset.policy), anchor(asset.criteria)); head.append(links);
  if (asset.policy.preview) {
    const codeDetails = el('details', 'policy-details'); codeDetails.append(el('summary', '', '查看 policy 核心代码'));
    const code = el('code', '', asset.policy.preview); const pre = el('pre', 'policy-code'); pre.tabIndex = 0; pre.setAttribute('aria-label', 'policy 核心代码摘录'); pre.append(code);
    codeDetails.append(pre); head.append(codeDetails);
  }
  const details = el('details', 'media-details');
  details.append(el('summary', '', '查看双视角视频与 3D 模型'));
  details.addEventListener('toggle', () => {
    if (!details.open || details.dataset.ready) return;
    details.dataset.ready = 'true';
    const grid = el('div', 'media-grid');
    grid.append(videoPanel('肩部视角', asset.videos.shoulder), videoPanel('腕部视角', asset.videos.wrist), modelPanel(asset));
    details.append(grid);
  });
  card.append(head, details); return card;
}
function renderAssets(content, assets) {
  if (!assets.length) { content.append(el('p', 'package-status', '此包当前没有已发布资产。')); return; }
  const filters = el('div', 'filter-bar');
  const searchLabel = el('label', '', '搜索资产 ID 或名称');
  const search = document.createElement('input'); search.type = 'search'; search.placeholder = '输入 ID 或名称'; search.maxLength = 160;
  searchLabel.append(search);
  const categoryLabel = el('label', '', '类别');
  const category = document.createElement('select');
  const all = el('option', '', '全部类别'); all.value = ''; category.append(all);
  [...new Set(assets.map((asset) => asset.category))].sort().forEach((value) => { const option = el('option', '', value); option.value = value; category.append(option); });
  categoryLabel.append(category); filters.append(searchLabel, categoryLabel);
  const count = el('p', 'filter-count'); count.setAttribute('role', 'status');
  const list = el('div', 'asset-list');
  let matched = assets; let shown = 0;
  const more = action('显示更多资产', () => appendPage(true)); more.className = 'load-more';
  function appendPage(focus = false) {
    const slice = matched.slice(shown, shown + PAGE_SIZE); const first = list.childElementCount;
    const fragment = document.createDocumentFragment(); slice.forEach((asset) => fragment.append(assetCard(asset))); list.append(fragment);
    shown += slice.length; count.textContent = `找到 ${matched.length} 个条目，已显示 ${shown} 个。`;
    more.hidden = shown >= matched.length;
    if (focus && list.children[first]) { const card = list.children[first]; card.tabIndex = -1; card.focus(); }
  }
  function refresh() {
    const query = search.value.trim().toLocaleLowerCase();
    matched = assets.filter((asset) => (!category.value || asset.category === category.value) && (!query || `${asset.id} ${asset.name}`.toLocaleLowerCase().includes(query)));
    shown = 0;
    list.querySelectorAll('model-viewer').forEach((viewer) => viewer.dispatchEvent(new Event('dispose-preview')));
    list.replaceChildren(); appendPage();
  }
  search.addEventListener('input', refresh); category.addEventListener('change', refresh);
  content.append(filters, count, list, more); refresh();
}
function packageRow(item) {
  const details = el('details', 'package');
  const summary = document.createElement('summary');
  const description = document.createElement('span');
  description.append(el('span', 'package-title', item.title), el('span', 'package-meta', `${item.assetCount} 个资产条目 · 验收日期 ${item.acceptedAt}`));
  const expand = el('span', 'expand-label'); expand.setAttribute('aria-hidden', 'true');
  summary.append(description, expand);
  const content = el('div', 'package-content');
  let loaded = false; let loading = false;
  async function loadPackage() {
    if (loaded || loading || !details.open) return;
    loading = true;
    const status = el('p', 'package-status', '正在读取资产清单…'); status.setAttribute('role', 'status');
    content.replaceChildren(status);
    try {
      const assets = validatePackage(await readJSON(item.catalog), item);
      loaded = true; content.replaceChildren(); renderAssets(content, assets);
    } catch (_) {
      status.textContent = '资产清单暂不可用或格式不匹配。'; status.classList.add('error');
      const retry = action('重试读取', loadPackage); status.append(retry);
    } finally { loading = false; }
  }
  details.addEventListener('toggle', () => { loadPackage(); if (!details.open) content.querySelectorAll('video').forEach((video) => video.pause()); });
  details.append(summary, content); return details;
}
async function start() {
  const status = $('catalog-status');
  try {
    const catalogURL = new URL('./catalog.json', rootURL).href;
    const data = validateIndex(await readJSON(catalogURL), catalogURL);
    $('package-count').textContent = data.packages.length;
    $('asset-count').textContent = data.uniqueAssetCount === undefined ? '—' : data.uniqueAssetCount;
    const stamp = new Date(data.generatedAt);
    $('updated').textContent = `目录更新于 ${stamp.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')}`;
    if (!data.packages.length) { status.textContent = '暂无已发布的验收包。授权条目加入目录后会显示在这里。'; return; }
    const fragment = document.createDocumentFragment(); data.packages.forEach((item) => fragment.append(packageRow(item))); $('packages').append(fragment); status.hidden = true;
  } catch (_) {
    $('updated').textContent = '目录暂不可用';
    status.textContent = '已发布目录暂不可用或格式不匹配。'; status.classList.add('error');
    status.append(action('重试读取目录', () => { status.replaceChildren(); status.classList.remove('error'); status.textContent = '正在读取目录…'; start(); }));
  }
}
start();
