const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { events, runScenarios } = require('./update-run.cjs');

if (process.platform !== 'win32') throw Error("Windows NSIS test only");
const desktop = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'banju-e2e-'));
const project = path.join(root, 'fixture');
const productName = 'BanjuUpdateFixture-' + path.basename(root);
const exe = path.join(root, 'installed', 'BanjuUpdateFixture.exe');
const appData = path.join(root, 'hostAppData');
const env = { ...process.env, TEMP: root, TMP: root, APPDATA: appData, LOCALAPPDATA: appData };

function run(command, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { env, stdio: 'inherit', windowsHide: true, ...opts });
    proc.once('error', reject);
    proc.once('exit', (code) => code === 0 ? resolve() : reject(Error(`${path.basename(command)} exited with ${code}`)));
  });
}

const requests = [];
const server = http.createServer((req, res) => {
  const asset = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  requests.push(asset);
  if (!/^(latest\.yml|fixture-0\.0\.[12]\.exe(\.blockmap)?)$/.test(asset)) return res.writeHead(404).end();
  const file = path.join(root, asset === 'fixture-0.0.1.exe.blockmap' ? '0.0.1' : '0.0.2', asset);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = Number(range?.[1] ?? 0);
  const end = Number(range?.[2] || size - 1);
  const headers = { 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
});

async function main() {
  console.log('Fixture root:', root);
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(project);
  fs.copyFileSync(path.join(__dirname, 'update-main.cjs'), path.join(project, 'main.cjs'));
  fs.copyFileSync(path.join(desktop, 'windows-updates.cjs'), path.join(project, 'windows-updates.cjs'));
  fs.writeFileSync(path.join(project, 'root.txt'), root);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const config = {
    compression: 'store',
    appId: 'dev.banju.fixture.' + path.basename(root),
    productName, executableName: 'BanjuUpdateFixture', electronVersion: require('../node_modules/electron/package.json').version,
    electronDist: path.join(desktop, 'node_modules/electron/dist'), npmRebuild: false,
    nsis: { oneClick: false, allowToChangeInstallationDirectory: true, runAfterFinish: false, createDesktopShortcut: false, createStartMenuShortcut: false, artifactName: 'fixture-${version}.${ext}' },
    win: { target: ['nsis'], signAndEditExecutable: false, publish: { provider: 'generic', url: `http://127.0.0.1:${server.address().port}/`, useMultipleRangeRequest: false } },
  };
  const writePackage = (version) => fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({
    name: productName.toLowerCase(), version, main: 'main.cjs', description: 'Isolated Banju updater test', author: 'Banju',
    dependencies: { 'electron-updater': require('../node_modules/electron-updater/package.json').version },
    build: { ...config, directories: { output: path.join(root, version) }, files: ['main.cjs', 'windows-updates.cjs', 'root.txt'] },
  }));
  writePackage('0.0.1');
  const asar = require(path.join(desktop, 'node_modules/@electron/asar'));
  const archive = process.env.BANJU_FIXTURE_ASAR || path.join(desktop, 'dist/win-unpacked/resources/app.asar');
  for (const entry of asar.listPackage(archive)) {
    const relative = entry.slice(1);
    if (!relative.startsWith('node_modules' + path.sep) || asar.statFile(archive, relative).files) continue;
    const target = path.join(project, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asar.extractFile(archive, relative));
  }
  for (const version of ['0.0.1', '0.0.2']) {
    writePackage(version);
    await run(process.execPath, [path.join(desktop, 'node_modules/electron-builder/out/cli/cli.js'), '--win', 'nsis', '--x64', '--publish', 'never'], { cwd: project });
  }
  await run(path.join(root, '0.0.1', 'fixture-0.0.1.exe'), ['/S', '/D=' + path.dirname(exe)]);
  assert.ok(fs.existsSync(exe), 'the isolated installer must use the specified explicit path');
  await runScenarios({ root, exe, env, run, events, requests });
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
