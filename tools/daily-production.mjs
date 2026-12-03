import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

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
const explicitDate = previewOnly || scanOnly ? args[1] : undefined;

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
  const keys = fs.readFileSync(path.join(work, source.host + '.known-hosts'), 'utf8')
    .trim().split(/\r?\n/).map(line => {
      const key = Buffer.from(line.trim().split(/\s+/)[2], 'base64');
      return createHash('sha256').update(key).digest('hex');
    });
  const connection = new Client();
  try {
    await new Promise((resolve, reject) => {
      connection.on('error', reject).once('ready', resolve).connect({
        host: source.host, username: source.user, password: passwords[source.category],
        hostHash: 'sha256', hostVerifier: hash => keys.includes(hash),
        readyTimeout: 20000, keepaliveInterval: 15000, keepaliveCountMax: 3
      });
    });
    const start = Date.parse(date + 'T12:00:00+08:00') / 1000;
    const end = start + day;
    const remote = ['python3', '-c', scanner, source.category, source.root, start, end].map(quote).join(' ');
    const result = JSON.parse(await sshExec(connection, remote));
    console.log(JSON.stringify({date, category: source.category, directories: result.directories, count: result.assets.length}));
    return await handle(result.assets, connection);
  } finally {
    connection.end();
  }
}

function sftpSession(connection) {
  return new Promise((resolve, reject) => connection.sftp((error, sftp) => error ? reject(error) : resolve(sftp)));
}

async function download(sftp, remote, local) {
  const part = local + '.part';
  await new Promise((resolve, reject) => {
    sftp.fastGet(remote, part, {concurrency: 12}, error => error ? reject(error) : resolve());
  });
  fs.renameSync(part, local);
}

async function collect(date, staging) {
  const downloads = await Promise.all(config.sources.map(source => fromDelivery(source, date, async (assets, connection) => {
    if (scanOnly) {
      console.log(JSON.stringify({category: source.category, assets}));
      return [];
    }
    const selected = previewOnly ? assets.slice(0, 2) : assets;
    if (!selected.length) return [];
    const sftp = await sftpSession(connection);
    for (const [index, asset] of selected.entries()) {
      const folder = path.join(staging, source.category, String(index + 1));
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
        asset.image = path.join(folder, 'render.png');
      }
    }
    return selected;
  })));
  return downloads.flat();
}

function makeSheets(date, staging, assets) {
  const jobs = assets.filter(asset => asset.localModel);
  if (jobs.length) {
    const jobFile = path.join(staging, 'render.json');
    for (let start = 0; start < jobs.length; start += 20) {
      fs.writeFileSync(jobFile, JSON.stringify(jobs.slice(start, start + 20)));
      console.log('Rendering ' + (start + 1) + '–' + Math.min(start + 20, jobs.length) + ' of ' + jobs.length);
      command(config.blender, ['--background', '--factory-startup', '--disable-autoexec',
        '--python-exit-code', '1', '--python', path.join(root, 'tools/render-production-previews.py'), '--', jobFile],
        {timeout: 45 * 60 * 1000});
    }
  }

  const sheets = [];
  for (const category of Object.keys(labels)) {
    const group = assets.filter(asset => asset.category === category);
    for (let offset = 0; offset < group.length; offset += 50) {
      const entries = group.slice(offset, offset + 50);
      const range = [offset + 1, offset + entries.length].map(n => String(n).padStart(3, '0'));
      const id = 'daily-' + category + '-' + range.join('-');
      const filename = id + '.jpg';
      sheets.push({
        category, id: date + '-' + id, kind: 'overview',
        name: labels[category] + ' · ' + range.join('–'),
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

function publish(date, staging, assets, sheets) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const parent = fetch();
    const data = ledger(parent);
    if (data.records.some(record => record.date === date)) {
      console.log(date + ' is already published.');
      return;
    }
    const record = {
      date,
      highStandardAdded: assets.filter(asset => asset.category === 'high').length,
      codeAdded: assets.filter(asset => asset.category === 'code').length,
      gptUsdUnits: C.decimalUnits('3333.1111', 4),
      claudeCnyFen: 0,
      accountCount: C.totals(data, date).accountCount ?? 0,
      note: '按交付资产修改时间汇总北京时间当日 12:00 至次日 12:00 的产量。GPT 费用使用固定日报值。',
      thumbnails: sheets.map(({file, assets, ...thumbnail}) => thumbnail),
      sheets: []
    };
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
    for (const sheet of sheets) stage(sheet.src, {input: fs.readFileSync(sheet.file)});
    const tree = git(['write-tree'], {env});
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
  if (args.length && (!previewOnly && !scanOnly || args.length > 2)) throw new Error('Unknown job arguments');
  const latest = completedDate();
  if (explicitDate && (!C.validDate(explicitDate) || explicitDate > latest)) throw new Error('Invalid or unfinished report date');
  const published = previewOnly || scanOnly ? [] : ledger(fetch()).records.map(record => record.date);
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
      if (!previewOnly) fs.rmSync(staging, {recursive: true, force: true});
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
