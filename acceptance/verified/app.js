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
  const path = value.replace(/(\.(?:glb|webp))\?v=[0-9a-f]{20}$/, '$1');
  if (!/^(?:\.\/)?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(path)) fail('资源路径必须使用本地相对路径。');
  const url = new URL(value, base);
  if (url.origin !== rootURL.origin || !url.pathname.startsWith(rootURL.pathname)) fail('资源超出发布目录。');
  return url.href;
}
function link(value, base) {
  if (!record(value) || !text(value.label, 80)) fail('链接信息不完整。');
  return { label: value.label, url: resourceURL(value.url, base) };
}
function appearance(value, base) {
  if (value === undefined) return undefined;
  const url = resourceURL(value, base);
  if (!new URL(url).pathname.endsWith('/appearance.webp')) fail('外观图须为 WebP。');
  return url;
}
function videoInfo(value, base) {
  if (!record(value)) fail('媒体信息不完整。');
  if (!['video/mp4', 'video/webm'].includes(value.type)) fail('视频类型须为 MP4 或 WebM。');
  const result = { url: resourceURL(value.url, base), type: value.type };
  if (value.poster !== undefined) result.poster = resourceURL(value.poster, base);
  return result;
}
export function validateIndex(data, base) {
  if (!record(data) || data.schemaVersion !== 1 || !text(data.generatedAt, 40) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(data.generatedAt) || Number.isNaN(Date.parse(data.generatedAt)) || !Array.isArray(data.packages) || data.packages.length > 10000) fail('目录格式不符合约定。');
  const ids = new Set();
  const catalogs = new Set();
  const packages = data.packages.map((item) => {
    if (!record(item) || !slug(item.id) || ids.has(item.id) || !text(item.title) || !date(item.acceptedAt) || !Number.isSafeInteger(item.assetCount) || item.assetCount < 0 || item.assetCount > 100000) fail('验收包信息不完整或重复。');
    const catalog = resourceURL(item.catalog, base);
    if (catalogs.has(catalog) || !new URL(catalog).pathname.endsWith('.json')) fail('验收包目录路径不正确。');
    ids.add(item.id); catalogs.add(catalog);
    return { id: item.id, title: item.title, acceptedAt: item.acceptedAt, assetCount: item.assetCount, catalog,
      appearance: appearance(item.appearance, base) };
  });
  const total = packages.reduce((sum, item) => sum + item.assetCount, 0);
  const minimum = Math.max(0, ...packages.map((item) => item.assetCount));
  if (data.uniqueAssetCount !== undefined && (!Number.isSafeInteger(data.uniqueAssetCount) || data.uniqueAssetCount < minimum || data.uniqueAssetCount > total)) fail('已展示资产数量不符合约定。');
  const publicCount = data.uniqueAssetCount === undefined ? minimum : data.uniqueAssetCount;
  if (data.acceptedAssetCount !== undefined && (!Number.isSafeInteger(data.acceptedAssetCount) || data.acceptedAssetCount < publicCount)) fail('累计验收数量不符合约定。');
  let assets;
  if (data.assets !== undefined) {
    if (!Array.isArray(data.assets) || data.assets.length !== data.acceptedAssetCount) fail('资产外观目录与验收通过数不一致。');
    const packageById = new Map(packages.map((item) => [item.id, item]));
    const assetKeys = new Set();
    assets = data.assets.map((item) => {
      if (!record(item) || typeof item.key !== 'string' || !/^a[0-9a-f]{64}$/.test(item.key) || assetKeys.has(item.key) ||
          !text(item.title, 160) || !text(item.category, 80) || !date(item.acceptedAt) ||
          !Array.isArray(item.packages) || new Set(item.packages).size !== item.packages.length ||
          item.packages.some((key) => !packageById.has(key))) fail('资产外观条目信息不完整。');
      assetKeys.add(item.key);
      const evidence = item.packages.map((key) => packageById.get(key));
      let picture;
      if (item.appearance !== undefined) {
        picture = resourceURL(item.appearance, base);
        const fixedPath = new RegExp(`^\\./appearances/${item.key}\\.webp\\?v=[0-9a-f]{20}$`);
        if (!fixedPath.test(item.appearance) && !evidence.some((entry) => entry.appearance === picture)) fail('外观图路径与资产不匹配。');
      }
      return { key: item.key, title: item.title, category: item.category, acceptedAt: item.acceptedAt, appearance: picture, packages: evidence };
    });
  }
  return { generatedAt: data.generatedAt, uniqueAssetCount: data.uniqueAssetCount, acceptedAssetCount: data.acceptedAssetCount, packages, assets };
}
export function validatePackage(data, item) {
  if (!record(data) || data.schemaVersion !== 1 || data.id !== item.id || data.title !== item.title || data.acceptedAt !== item.acceptedAt || !Array.isArray(data.assets) || data.assets.length !== item.assetCount) fail('验收包与目录摘要不一致。');
  const ids = new Set();
  return data.assets.map((asset) => {
    if (!record(asset) || !text(asset.id, 160) || ids.has(asset.id) || !text(asset.name) || !text(asset.category, 80) || !date(asset.acceptedAt) || !record(asset.videos)) fail('资产信息不完整或重复。');
    ids.add(asset.id);
    if (asset.policy && asset.policy.preview !== undefined && (typeof asset.policy.preview !== 'string' || asset.policy.preview.length > 6000 || asset.policy.preview.split('\n').length > 80 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(asset.policy.preview))) fail('policy 核心代码摘录超出限制。');
    return { id: asset.id, name: asset.name, category: asset.category, acceptedAt: asset.acceptedAt,
      asset: link(asset.asset, item.catalog),
      policy: asset.policy === undefined ? undefined : { ...link(asset.policy, item.catalog), preview: asset.policy.preview },
      criteria: asset.criteria === undefined ? undefined : link(asset.criteria, item.catalog),
      appearance: appearance(asset.appearance, item.catalog),
      videos: { shoulder: videoInfo(asset.videos.shoulder, item.catalog), wrist: videoInfo(asset.videos.wrist, item.catalog) } };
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
function appearanceImage(url, alt, className) {
  const image = el('img', className);
  image.alt = alt;
  image.width = 480;
  image.height = 360;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.src = url;
  return image;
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
  shell.append(load);
  const fileLink = el('a', '', '直接打开视频文件'); fileLink.href = info.url; fileLink.target = '_blank'; fileLink.rel = 'noopener noreferrer';
  const linkLine = el('p', 'video-link'); linkLine.append(fileLink);
  panel.append(shell, status, linkLine);
  return panel;
}
function assetCard(asset, showName = true) {
  const card = el('article', 'asset');
  const overview = el('div', asset.appearance ? 'asset-overview has-appearance' : 'asset-overview');
  if (asset.appearance) overview.append(appearanceImage(asset.appearance, `${asset.name}的外观`, 'asset-appearance'));
  const head = el('div', 'asset-head');
  if (showName) head.append(el('h3', '', asset.name));
  head.append(el('p', 'asset-id', asset.id), el('p', 'asset-meta', `${asset.category} · 验收于 ${asset.acceptedAt}`));
  const links = el('div', 'asset-links');
  links.append(...[asset.asset, asset.policy, asset.criteria].filter(Boolean).map(anchor));
  head.append(links);
  if (asset.policy && asset.policy.preview) {
    const codeDetails = el('details', 'policy-details'); codeDetails.append(el('summary', '', '查看 policy 核心代码'));
    const code = el('code', '', asset.policy.preview); const pre = el('pre', 'policy-code'); pre.tabIndex = 0; pre.setAttribute('aria-label', 'policy 核心代码摘录'); pre.append(code);
    codeDetails.append(pre); head.append(codeDetails);
  }
  overview.append(head);
  const videos = el('div', 'media-grid');
  videos.append(videoPanel('肩部视角', asset.videos.shoulder), videoPanel('腕部视角', asset.videos.wrist));
  card.append(overview, videos);
  return card;
}
function renderAssets(content, assets, packageTitle) {
  if (!assets.length) { content.append(el('p', 'package-status', '此包当前没有已发布资产。')); return; }
  if (assets.length === 1) { content.append(assetCard(assets[0], assets[0].name !== packageTitle)); return; }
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
    list.replaceChildren(); appendPage();
  }
  search.addEventListener('input', refresh); category.addEventListener('change', refresh);
  content.append(filters, count, list, more); refresh();
}
function localEvidence(asset) {
  const details = el('section', 'asset-evidence');
  const url = `http://127.0.0.1:8801/art/acceptance/verified/evidence/${asset.key}.html`;
  const links = el('div', 'asset-links');
  const play = action('加载本机验收视频和模型', () => {
    const frame = el('iframe', 'local-evidence-frame');
    frame.title = `${asset.title}的本机验收证据`;
    frame.src = url;
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('allow', 'loopback-network; fullscreen');
    frame.setAttribute('sandbox', 'allow-same-origin allow-downloads');
    details.append(frame);
    play.hidden = true;
    frame.focus();
  });
  links.append(play, anchor({ url, label: '在新标签页打开本机证据' }));
  links.append(anchor({ url: new URL('?media=public', rootURL).href, label: '查看已公开的视频和模型' }));
  details.append(el('p', 'asset-meta', '这件资产的本机证据入口仅在维护机上可用。'), links);
  return details;
}
function assetTile(item) {
  const tile = action('', openAsset);
  tile.className = 'package-tile';
  tile.setAttribute('aria-haspopup', 'dialog');
  if (item.appearance) tile.append(appearanceImage(item.appearance, '', 'tile-appearance'));
  else tile.append(el('span', 'tile-appearance appearance-unavailable', '暂无外观图'));
  const description = el('span', 'tile-description');
  const metadata = [item.category, `验收于 ${item.acceptedAt}`].filter(Boolean).join(' · ');
  const label = item.packages.length ? `${metadata} · 视频与模型` : metadata;
  description.append(el('span', 'package-title', item.title),
    el('span', 'package-meta', label));
  tile.append(description);

  function openAsset() {
    const dialog = $('package-dialog');
    const content = el('div', 'package-content');
    const detail = $('package-detail');
    $('package-dialog-title').textContent = item.title;
    stopVideos(detail);
    detail.replaceChildren(content);
    $('close-package-dialog').onclick = () => dialog.close();
    dialog.showModal();
    dialog.onclose = () => {
      if (dialog.open) return;
      stopVideos(content);
      content.remove();
    };
    if (item.appearance) content.append(appearanceImage(item.appearance, `${item.title}的外观`, 'detail-appearance'));
    content.append(el('p', 'asset-meta', metadata));
    if (!item.packages.length) {
      if (item.key) content.append(localEvidence(item));
      return;
    }

    const evidence = el('div', 'asset-evidence');
    if (item.packages.length > 1) {
      const filters = el('div', 'filter-bar');
      const label = el('label', '', '公开验收记录');
      const select = document.createElement('select');
      item.packages.forEach((pack, i) => {
        const option = el('option', '', `${pack.title} · ${pack.acceptedAt}`);
        option.value = String(i);
        select.append(option);
      });
      select.addEventListener('change', () => showEvidence(evidence, item.packages[Number(select.value)]));
      label.append(select);
      filters.append(label);
      content.append(filters);
    }
    content.append(evidence);
    showEvidence(evidence, item.packages[0]);
  }
  return tile;
}
function stopVideos(content) {
  content.querySelectorAll('video').forEach((video) => video.pause());
}
function showEvidence(container, item) {
  stopVideos(container);
  const content = el('div');
  container.replaceChildren(content);
  async function loadPackage() {
    const status = el('p', 'package-status', '正在读取资产清单…'); status.setAttribute('role', 'status');
    content.replaceChildren(status);
    try {
      const assets = validatePackage(await readJSON(item.catalog), item);
      if (!content.isConnected) return;
      content.replaceChildren();
      renderAssets(content, assets.map((asset) => ({ ...asset, appearance: undefined })), item.title);
    } catch (_) {
      status.textContent = '资产清单暂不可用或格式不匹配。'; status.classList.add('error');
      status.append(action('重试读取', loadPackage));
    }
  }
  loadPackage();
}
function renderDirectory(items, unit) {
  const toolbar = $('directory-tools');
  const search = $('package-search');
  const filter = $('category-filter');
  const withEvidence = $('with-evidence');
  const more = $('package-more');
  const list = $('packages');
  const count = $('package-results');
  let shown = 0;
  const params = new URLSearchParams(globalThis.location ? globalThis.location.search : '');
  withEvidence.checked = params.get('media') === 'public';
  let matched = withEvidence.checked ? items.filter((item) => item.packages.length) : items;

  function appendPage(focus = false) {
    const tiles = matched.slice(shown, shown + PAGE_SIZE).map(assetTile);
    list.append(...tiles);
    shown += tiles.length;
    count.textContent = matched.length ? `已显示 ${shown} / ${matched.length} 个${unit}` : `没有匹配的${unit}。`;
    more.hidden = shown >= matched.length;
    if (focus && tiles.length) tiles[0].focus();
  }
  function refresh() {
    const query = search.value.trim().toLocaleLowerCase();
    matched = items.filter((item) => (!filter.value || item.category === filter.value) &&
      (!withEvidence.checked || item.packages.length) &&
      `${item.title} ${item.category || ''}`.toLocaleLowerCase().includes(query));
    shown = 0;
    list.replaceChildren();
    appendPage();
  }
  const categories = [...new Set(items.map((item) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  filter.hidden = !categories.length;
  categories.forEach((category) => {
    const option = el('option', '', category);
    option.value = category;
    filter.append(option);
  });
  search.addEventListener('input', refresh);
  filter.addEventListener('change', refresh);
  withEvidence.addEventListener('change', refresh);
  more.addEventListener('click', () => appendPage(true));
  toolbar.hidden = false;
  appendPage();
}
async function start() {
  const status = $('catalog-status');
  try {
    const catalogURL = new URL('./catalog.json', rootURL).href;
    const data = validateIndex(await readJSON(catalogURL), catalogURL);
    $('accepted-count').textContent = data.acceptedAssetCount === undefined ? '—' : data.acceptedAssetCount.toLocaleString('zh-CN');
    const shown = data.assets === undefined ? data.uniqueAssetCount : data.assets.length;
    $('asset-count').textContent = shown === undefined ? '—' : shown.toLocaleString('zh-CN');
    $('package-count').textContent = data.packages.length.toLocaleString('zh-CN');
    const stamp = new Date(data.generatedAt);
    $('updated').textContent = `目录更新于 ${stamp.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')}`;
    const items = data.assets || data.packages.map((pack) => ({ ...pack, packages: [pack] }));
    if (!items.length) { status.textContent = '暂无已验收资产。'; return; }
    renderDirectory(items, data.assets ? '资产' : '验收包');
    status.hidden = true;
  } catch (_) {
    $('updated').textContent = '目录暂不可用';
    status.textContent = '已发布目录暂不可用或格式不匹配。'; status.classList.add('error');
    status.append(action('重试读取目录', () => { status.replaceChildren(); status.classList.remove('error'); status.textContent = '正在读取目录…'; start(); }));
  }
}
start();
