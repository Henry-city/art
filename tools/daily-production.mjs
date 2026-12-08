import {createHash, randomInt} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = path.join(root, '.production-job');
const require = createRequire(import.meta.url);
const C = require('../production-core.js');
const {Client} = require(path.join(work, 'node_modules/ssh2'));
const config = JSON.parse(fs.readFileSync(path.join(work, 'config.json'), 'utf8'));
const passwords = JSON.parse(fs.readFileSync(0, 'utf8'));
const scanner = fs.readFileSync(path.join(root, 'tools/scan-production-delivery.py'), 'utf8');
const day = 86400;
const labels = {code: '代码资产', high: '高标准资产'};
const args = process.argv.slice(2);
const previewOnly = args[0] === '--sample';
const scanOnly = args[0] === '--scan';
const rebuild = args[0] === '--rebuild';
const explicitDate = previewOnly || scanOnly || rebuild ? args[1] : undefined;
const codeCount = (assets, date) => assets.filter(asset => !asset.reportedOn || asset.reportedOn >= date).length;

function command(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 600000,
    maxBuffer: 16 * 1024 * 1024, ...options
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || executable + ' failed').trim());
  return result.stdout.trim();
}

const gitEnv = {...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never'};
const git = (args, options = {}) => command('git', args, {env: gitEnv, ...options});
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";

function sshExec(connection, command) {
  return new Promise((resolve, reject) => {
    connection.exec(command, (error, stream) => {
      if (error) return reject(error);
      let stdout = '', stderr = '';
      stream.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      stream.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      stream.on('error', reject);
      stream.on('close', code => {
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr.trim() || 'Remote delivery scan failed'));
      });
    });
  });
}

async function fromDelivery(source, date, handle) {
  const retryDelays = [5000, 15000, 30000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await scanDelivery(source, date, handle);
    } catch (error) {
      const transient = error.level === 'client-socket' ||
        /connection lost before handshake|timed out while waiting for handshake|keepalive timeout|connection closed during delivery|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(error.message);
      const context = source.category + ' delivery ' + source.host + ' on ' + date;
      if (!transient || attempt === retryDelays.length) throw new Error(context + ': ' + error.message, {cause: error});
      const wait = retryDelays[attempt];
      console.log(context + ': ' + error.message + '. Retrying in ' + wait / 1000 + ' seconds.');
      await delay(wait);
    }
  }
}

async function scanDelivery(source, date, handle) {
  const keys = fs.readFileSync(path.join(work, source.host + '.known-hosts'), 'utf8')
    .trim().split(/\r?\n/).map(line => {
      const key = Buffer.from(line.trim().split(/\s+/)[2], 'base64');
      return createHash('sha256').update(key).digest('hex');
    });
  const connection = new Client();
  const disconnected = new Promise((_, reject) => {
    connection.on('error', reject);
    connection.once('end', () => reject(new Error('SSH connection closed during delivery')));
  });
  try {
    const scan = async () => {
      await new Promise(resolve => connection.once('ready', resolve).connect({
        host: source.host, username: source.user, password: passwords[source.category],
        hostHash: 'sha256', hostVerifier: hash => keys.includes(hash),
        readyTimeout: 20000, keepaliveInterval: 15000, keepaliveCountMax: 3
      }));
      const start = Date.parse(date + 'T12:00:00+08:00') / 1000;
      const end = start + day;
      const remote = ['python3', '-c', scanner, source.category, source.root, start, end].map(quote).join(' ');
      let result = JSON.parse(await sshExec(connection, remote));
      console.log(JSON.stringify({date, category: source.category, directories: result.directories, count: result.assets.length}));
      if (source.category === 'code' && date === config.topup?.date && !previewOnly && !scanOnly && !rebuild) {
        const added = await topUp(connection, date, result);
        if (added) result = JSON.parse(await sshExec(connection, remote));
      }
      return await handle(result.assets, connection);
    };
    return await Promise.race([scan(), disconnected]);
  } finally {
    connection.end();
  }
}

function sftpSession(connection) {
  return new Promise((resolve, reject) => connection.sftp((error, sftp) => error ? reject(error) : resolve(sftp)));
}

async function topUp(connection, date, result) {
  const count = codeCount(result.assets, date);
  if (count >= 300) return 0;
  const rule = config.topup;
  const destination = path.posix.join(rule.deliveryRoot, 'automatic_supplemental_' + date.replaceAll('-', ''));
  const receiver = fs.readFileSync(path.join(root, 'tools/receive-production-topup.py'), 'utf8');
  const receive = (...args) => sshExec(connection, ['python3', '-c', receiver, ...args].map(quote).join(' '));
  if ((await receive('available', destination)).trim() === 'exists') return 0;
  const inventory = path.join(work, rule.inventory);
  const names = new Set(Object.keys(JSON.parse(fs.readFileSync(inventory, 'utf8'))).map(name => name.toLowerCase()));
  const allDirectories = await sshExec(connection, 'find -L ' + result.directories.map(quote).join(' ') + ' -type d -printf "%f\\n"');
  const remoteNames = new Set(allDirectories.toLowerCase().split('\n').map(name => name.replace(/^\d{3}-/, '')));
  const excluded = [...names].filter(name => remoteNames.has(name));
  const possible = count + names.size - excluded.length;
  const limit = Math.min(350, possible);
  const target = limit > 300 ? randomInt(301, limit + 1) : 301;
  const staging = fs.mkdtempSync(path.join(work, 'topup-' + date + '-'));
  try {
    const planFile = path.join(staging, 'plan.json');
    const payload = path.join(staging, 'payload');
    const render = path.join(staging, 'render.json');
    const prepare = path.join(root, 'tools/prepare-production-topup.py');
    fs.writeFileSync(planFile, JSON.stringify({
      date, inventory, sourceRoot: rule.sourceRoot, excluded,
      wanted: target - count, payload, render
    }));
    command(config.python, [prepare, planFile]);
    const chosen = JSON.parse(fs.readFileSync(path.join(payload, 'manifest.json'), 'utf8')).assets;
    if (!chosen.length) {
      console.log('No undelivered code assets are available for ' + date);
      return 0;
    }
    if (JSON.parse(fs.readFileSync(render, 'utf8')).length) renderPreviews(render);
    const archive = path.join(staging, 'delivery');
    command(config.python, [prepare, '--archive', payload, archive]);
    const zip = archive + '.zip';
    const checksum = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    const remoteStage = (await receive('stage', destination)).trim();
    const sftp = await sftpSession(connection);
    await new Promise((resolve, reject) => {
      sftp.fastPut(zip, path.posix.join(remoteStage, 'delivery.zip'), {concurrency: 16},
        error => error ? reject(error) : resolve());
    });
    const received = Number((await receive('publish', destination, remoteStage, checksum)).trim());
    if (received !== chosen.length) throw new Error('Supplemental delivery count differs from inventory');
    console.log(JSON.stringify({date, codeBeforeTopup: count, topup: received, target}));
    return received;
  } finally {
    fs.rmSync(staging, {recursive: true, force: true});
  }
}

async function download(sftp, remote, local) {
  const part = local + '.part';
  await new Promise((resolve, reject) => {
    sftp.fastGet(remote, part, {concurrency: 12}, error => error ? reject(error) : resolve());
  });
  fs.renameSync(part, local);
}

async function collect(date, staging) {
  const downloads = await Promise.allSettled(config.sources.map(source => fromDelivery(source, date, async (assets, connection) => {
    if (scanOnly) {
      console.log(JSON.stringify({category: source.category, assets}));
      return [];
    }
    const selected = previewOnly ? assets.slice(0, 2) : assets;
    if (!selected.length) return [];
    const sftp = await sftpSession(connection);
    const sourceFolder = fs.mkdtempSync(path.join(staging, source.category + '-'));
    async function downloadAsset(asset, index) {
      const folder = path.join(sourceFolder, String(index + 1));
      fs.mkdirSync(folder, {recursive: true});
      asset.category = source.category;
      asset.number = index + 1;
      if (asset.preview) {
        asset.image = path.join(folder, 'preview' + path.posix.extname(asset.preview));
        await download(sftp, asset.preview, asset.image);
      } else {
        asset.localModel = path.join(folder, path.posix.basename(asset.model));
        await download(sftp, asset.model, asset.localModel);
        if (asset.localModel.endsWith('.zip')) {
          const imageTool = path.join(root, 'tools/make-production-sheets.py');
          asset.localModel = command(config.python, [imageTool, '--extract', asset.localModel, folder]);
        }
        if (asset.simulation) {
          asset.localSimulation = path.join(folder, 'pour-trial.json');
          await download(sftp, asset.simulation, asset.localSimulation);
        }
        if (asset.fallback) {
          asset.localFallback = path.join(folder, 'delivered' + path.posix.extname(asset.fallback));
          await download(sftp, asset.fallback, asset.localFallback);
        }
        asset.image = path.join(folder, 'render.png');
      }
    }
    for (let start = 0; start < selected.length; start += 6) {
      await Promise.all(selected.slice(start, start + 6).map((asset, index) => downloadAsset(asset, start + index)));
    }
    return selected;
  })));
  const failed = downloads.find(download => download.status === 'rejected');
  if (failed) throw failed.reason;
  return downloads.flatMap(download => download.value);
}

function renderPreviews(jobFile) {
  const output = command(config.blender, ['--background', '--factory-startup', '--disable-autoexec',
    '--python-exit-code', '1', '--python', path.join(root, 'tools/render-production-previews.py'), '--', jobFile],
    {timeout: 45 * 60 * 1000});
  for (const line of output.split(/\r?\n/).filter(line => line.startsWith('Using delivered preview'))) console.log(line);
}

function makeSheets(date, staging, assets) {
  const jobs = assets.filter(asset => asset.localModel);
  if (jobs.length) {
    const jobFile = path.join(staging, 'render.json');
    for (let start = 0; start < jobs.length; start += 20) {
      fs.writeFileSync(jobFile, JSON.stringify(jobs.slice(start, start + 20)));
      console.log('Rendering ' + (start + 1) + '–' + Math.min(start + 20, jobs.length) + ' of ' + jobs.length);
      renderPreviews(jobFile);
    }
  }

  const sheets = [];
  const groups = [
    {category: 'code', label: labels.code},
    {category: 'code', series: 'prior', label: '代码资产 · 12 月 1 日已入账交付'},
    {category: 'high', label: labels.high},
    {category: 'high', series: 'costway', label: '高标准资产 · Costway'}
  ];
  for (const {category, series, label} of groups) {
    const group = assets.filter(asset => asset.category === category && asset.series === series);
    for (let offset = 0; offset < group.length; offset += 50) {
      const entries = group.slice(offset, offset + 50).map((asset, index) => ({...asset, number: offset + index + 1}));
      const range = [offset + 1, offset + entries.length].map(n => String(n).padStart(3, '0'));
      const id = ['daily', category, series, ...range].filter(Boolean).join('-');
      const filename = id + '.jpg';
      sheets.push({
        category, id: date + '-' + id, kind: 'overview',
        name: label + ' · ' + range.join('–'),
        src: 'assets/production/' + date + '/' + filename,
        width: Math.min(5, entries.length) * 500,
        height: Math.ceil(entries.length / 5) * 340,
        file: path.join(staging, filename), assets: entries
      });
    }
  }
  if (sheets.length) {
    const plan = path.join(staging, 'sheets.json');
    fs.writeFileSync(plan, JSON.stringify(sheets));
    command(config.python, [path.join(root, 'tools/make-production-sheets.py'), plan]);
    for (const sheet of sheets) {
      const version = createHash('sha256').update(fs.readFileSync(sheet.file)).digest('hex').slice(0, 10);
      sheet.src = sheet.src.replace(/\.jpg$/, '-' + version + '.jpg');
    }
  }
  return sheets;
}

function fetch() {
  if (git(['remote', 'get-url', '--push', 'origin']) !== config.origin ||
      git(['remote', 'get-url', 'origin']) !== config.origin) throw new Error('Unexpected Git remote');
  const remoteRef = 'refs/production/origin-' + config.branch;
  git(['fetch', '--quiet', '--no-write-fetch-head', 'origin', '+refs/heads/' + config.branch + ':' + remoteRef]);
  return git(['rev-parse', remoteRef]);
}

function ledger(base) {
  const content = git(['show', base + ':assets/production/data.js']);
  const match = content.match(/^window\.PRODUCTION_DATA\s*=\s*([\s\S]+);\s*$/);
  if (!match) throw new Error('Invalid production data script');
  return C.validate(JSON.parse(match[1]));
}

function report(date, assets, sheets) {
  const code = assets.filter(asset => asset.category === 'code');
  const prior = code.filter(asset => asset.reportedOn && asset.reportedOn < date).length;
  const high = assets.filter(asset => asset.category === 'high');
  const costway = high.filter(asset => asset.series === 'costway').length;
  const supplemental = code.filter(asset => asset.supplemental).length;
  const detail = (prior ? '本窗口扫描到 ' + code.length + ' 个代码交付，其中 ' + prior + ' 个已计入 12 月 1 日。' : '') +
    (supplemental ? '代码资产含补交的 ' + supplemental + ' 个历史资产。' : '') +
    (costway ? '高标准资产含 ' + costway + ' 个 Costway 资产。' : '');
  return {
    date, codeAdded: code.length - prior, highStandardAdded: high.length,
    note: '按交付资产修改时间汇总北京时间当日 12:00 至次日 12:00 的产量。' + detail + (C.gptHidden(date) ? 'GPT 消耗暂不展示。' : 'GPT 费用使用固定日报值。'),
    thumbnails: sheets.map(({file, assets, ...thumbnail}) => thumbnail),
    sheets: []
  };
}

function publish(date, staging, assets, sheets) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const parent = fetch();
    const data = ledger(parent);
    const existing = data.records.find(record => record.date === date);
    if (existing && !existing.pendingDaily && !rebuild) {
      console.log(date + ' is already published.');
      return;
    }
    const record = {
      ...report(date, assets, sheets),
      gptUsdUnits: C.gptHidden(date) ? null : existing?.gptUsdUnits ?? C.decimalUnits('3333.1111', 4),
      claudeCnyFen: existing?.claudeCnyFen ?? 0,
      accountCount: existing?.accountCount ?? C.totals(data, date).accountCount ?? 0
    };
    const oldGenerated = existing?.thumbnails.filter(t => t.id.startsWith(date + '-daily-')) ?? [];
    if (existing) {
      record.thumbnails.push(...existing.thumbnails.filter(t => !oldGenerated.includes(t)));
      record.sheets = existing.sheets;
    }
    const next = C.upsert(data, record);
    const dataSource = 'window.PRODUCTION_DATA = ' + JSON.stringify(next, null, 2) + ';\n';
    const html = git(['show', parent + ':production.html']);
    const script = /assets\/production\/data\.js(?:\?v=[^"\s]*)?(?=")/;
    if (!script.test(html)) throw new Error('The production page is missing its data script');
    const version = createHash('sha256').update(dataSource).digest('hex').slice(0, 12);
    const env = {...gitEnv, GIT_INDEX_FILE: path.join(staging, 'publish.index')};
    git(['read-tree', parent], {env});
    const stage = (target, options) => {
      const blob = git(['hash-object', '-w', '--stdin'], options);
      git(['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + target], {env});
    };
    stage('assets/production/data.js', {input: dataSource});
    stage('production.html', {input: html.replace(script, 'assets/production/data.js?v=' + version) + '\n'});
    for (const t of oldGenerated.filter(t => !record.thumbnails.some(image => image.src === t.src))) {
      if (t.src.startsWith('assets/production/' + date + '/daily-')) git(['update-index', '--force-remove', '--', t.src], {env});
    }
    for (const sheet of sheets) stage(sheet.src, {input: fs.readFileSync(sheet.file)});
    const tree = git(['write-tree'], {env});
    if (tree === git(['rev-parse', parent + '^{tree}'])) return;
    const commit = git(['commit-tree', tree, '-p', parent, '-m', 'Update production report for ' + date]);
    try {
      git(['push', 'origin', commit + ':refs/heads/' + config.branch]);
      console.log('Published ' + date + ' at ' + commit);
      return;
    } catch (error) {
      if (attempt === 4 || fetch() === parent) throw error;
      console.log('Remote branch advanced. Merging the daily report onto the latest commit.');
    }
  }
}

function completedDate() {
  // A noon-to-noon report is labelled with the Beijing date it started on.
  return new Date(Date.now() - (day + 4 * 3600) * 1000).toISOString().slice(0, 10);
}

async function main() {
  if (args.length && (!previewOnly && !scanOnly && !rebuild || args.length > 2) || rebuild && !explicitDate) throw new Error('Unknown job arguments');
  const latest = completedDate();
  if (explicitDate && (!C.validDate(explicitDate) || explicitDate > latest)) throw new Error('Invalid or unfinished report date');
  const published = previewOnly || scanOnly || rebuild ? [] : ledger(fetch()).records
    .filter(record => !record.pendingDaily).map(record => record.date);
  const first = explicitDate || (previewOnly || scanOnly ? latest : config.firstDate);
  for (let date = first; date <= (explicitDate || latest); date = new Date(Date.parse(date) + day * 1000).toISOString().slice(0, 10)) {
    if (published.includes(date)) continue;
    const staging = fs.mkdtempSync(path.join(work, date + '-'));
    try {
      const assets = await collect(date, staging);
      const sheets = scanOnly ? [] : makeSheets(date, staging, assets);
      if (previewOnly) console.log(JSON.stringify(sheets.map(({file}) => file)));
      else if (!scanOnly) publish(date, staging, assets, sheets);
    } finally {
      if (!previewOnly && !rebuild) fs.rmSync(staging, {recursive: true, force: true});
    }
    if (previewOnly || scanOnly) break;
  }
  if (!previewOnly && !scanOnly && git(['branch', '--show-current']) === config.branch && !git(['status', '--porcelain'])) {
    const remote = fetch();
    try { git(['merge', '--ff-only', remote]); }
    catch { console.log('Local branch has independent commits. The remote report is available.'); }
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
