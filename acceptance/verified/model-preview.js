const MAX_MODEL_BYTES = 16 * 1024 * 1024;
let viewerLibrary;
function reject(message) { const error = new Error(message); error.publicMessage = message; throw error; }
export function inspectGLB(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 20) reject('GLB 文件不完整。');
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength) reject('仅支持结构完整的 GLB 2.0 文件。');
  let offset = 12; let json; let chunk = 0; let binary = false;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) reject('GLB 分块不完整。');
    const size = view.getUint32(offset, true); const type = view.getUint32(offset + 4, true); offset += 8;
    if (size % 4 || offset + size > bytes.byteLength) reject('GLB 分块长度无效。');
    if (chunk === 0 && type !== 0x4e4f534a) reject('GLB 缺少首个 JSON 分块。');
    if (type === 0x4e4f534a) {
      if (json || chunk !== 0) reject('GLB JSON 分块重复。');
      try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, offset, size)).trim()); }
      catch (_) { reject('GLB JSON 无法读取。'); }
    } else if (type === 0x004e4942) {
      if (binary) reject('GLB 二进制分块重复。');
      binary = true;
    }
    offset += size; chunk++;
  }
  if (!json || !json.asset || json.asset.version !== '2.0') reject('仅支持 GLB 2.0。');
  if (Array.isArray(json.extensionsRequired) && json.extensionsRequired.length) reject('此预览不支持要求扩展的 GLB，请下载文件使用专用工具。');
  const blocked = new Set(['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']);
  if (Array.isArray(json.extensionsUsed) && json.extensionsUsed.some((name) => blocked.has(name))) reject('此预览不支持压缩几何或 KTX2 纹理，请提供未压缩预览 GLB。');
  const pending = [json];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object') continue;
    for (const key of Object.keys(item)) {
      if (key === 'uri') reject('预览 GLB 必须自包含，不能引用外部资源。');
      if (blocked.has(key)) reject('此预览不支持压缩几何或 KTX2 纹理。');
      if (item[key] && typeof item[key] === 'object') pending.push(item[key]);
    }
  }
  return json;
}
async function loadBytes(url, signal) {
  const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error', signal });
  if (!response.ok) reject('模型文件暂不可用。');
  if (Number(response.headers.get('content-length')) > MAX_MODEL_BYTES) reject('模型超过 16 MiB 预览上限，请直接下载。');
  const reader = response.body.getReader(); const pieces = []; let total = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    total += value.byteLength;
    if (total > MAX_MODEL_BYTES) { await reader.cancel(); reject('模型超过 16 MiB 预览上限，请直接下载。'); }
    pieces.push(value);
  }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const piece of pieces) { bytes.set(piece, offset); offset += piece.byteLength; }
  return bytes.buffer;
}
export async function mountModel(shell, info, name, status) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 60000);
  let objectURL;
  try {
    const bytes = await loadBytes(info.url, controller.signal); inspectGLB(bytes);
    if (!viewerLibrary) viewerLibrary = import('./vendor/model-viewer-4.1.0.min.js').catch((error) => { viewerLibrary = undefined; throw error; });
    await viewerLibrary;
    const viewer = document.createElement('model-viewer');
    objectURL = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
    viewer.setAttribute('alt', `${name}的可交互 3D 模型`);
    if (info.poster) viewer.setAttribute('poster', info.poster);
    viewer.setAttribute('camera-controls', ''); viewer.setAttribute('touch-action', 'pan-y');
    viewer.setAttribute('interaction-prompt', 'none'); viewer.setAttribute('environment-image', 'neutral');
    viewer.setAttribute('shadow-intensity', '0.6'); viewer.setAttribute('loading', 'eager');
    viewer.setAttribute('reveal', 'auto'); viewer.tabIndex = 0;
    const controls = document.createElement('div'); controls.className = 'model-controls';
    function button(label, operation) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.addEventListener('click', operation); controls.append(button);
    }
    function orbit(theta, phi, scale = 1) {
      const current = viewer.getCameraOrbit();
      viewer.cameraOrbit = `${current.theta + theta}rad ${Math.max(.05, Math.min(Math.PI - .05, current.phi + phi))}rad ${current.radius * scale}m`;
    }
    button('向左旋转', () => orbit(-Math.PI / 8, 0));
    button('向右旋转', () => orbit(Math.PI / 8, 0));
    button('向上查看', () => orbit(0, -Math.PI / 12));
    button('向下查看', () => orbit(0, Math.PI / 12));
    button('放大', () => orbit(0, 0, .8)); button('缩小', () => orbit(0, 0, 1.25));
    button('重置视角', () => { viewer.cameraOrbit = 'auto auto auto'; viewer.cameraTarget = 'auto auto auto'; viewer.fieldOfView = 'auto'; });
    button('释放模型', () => {
      dispose();
      const reload = document.createElement('button'); reload.type = 'button'; reload.textContent = '重新加载 3D 模型';
      reload.addEventListener('click', async () => {
        reload.disabled = true; status.textContent = '正在重新加载模型…';
        try { await mountModel(shell, info, name, status); }
        catch (error) { status.textContent = error.publicMessage || '模型暂不可用，请直接下载。'; reload.disabled = false; }
      });
      shell.replaceChildren(reload); status.textContent = '模型已释放。'; reload.focus();
    });
    const dispose = () => { viewer.removeAttribute('src'); viewer.remove(); controls.remove(); if (objectURL) URL.revokeObjectURL(objectURL); objectURL = undefined; };
    viewer.addEventListener('dispose-preview', dispose, { once: true });
    shell.replaceChildren(viewer, controls);
    await new Promise((resolve, rejectLoad) => {
      const loadTimer = setTimeout(() => rejectLoad(new Error('Model load timed out')), 60000);
      viewer.addEventListener('load', () => { clearTimeout(loadTimer); status.textContent = '模型已就绪。拖动可旋转，滚轮或双指可缩放；也可使用下方按钮。'; controls.querySelector('button').focus(); resolve(); }, { once: true });
      viewer.addEventListener('error', () => { clearTimeout(loadTimer); rejectLoad(new Error('Model load failed')); }, { once: true });
      viewer.src = objectURL;
    });
  } catch (error) {
    if (objectURL) URL.revokeObjectURL(objectURL);
    const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重试加载模型';
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try { await mountModel(shell, info, name, status); }
      catch (nextError) { status.textContent = nextError.publicMessage || '模型暂不可用，请直接下载。'; }
    });
    shell.replaceChildren(retry);
    throw error;
  } finally { clearTimeout(timer); }
}
