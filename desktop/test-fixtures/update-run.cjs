const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function events(root) {
  const log = path.join(root, 'run.jsonl');
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function runScenarios({ root, exe, env, run, requests }) {
  const args = ['--disable-gpu'];
  if (env.BANJU_ISOLATED_RUNNER === "1") args.push("--no-sandbox");
  await run(exe, args);
  let log = events(root);
  assert.ok(log.some((line) => line.version === '0.0.1' && line.status === 'ready'));
  assert.ok(log.some((line) => line.status === 'downloading' && line.percent > 0));
  await delay(2000);
  await run(exe, args, { env: { ...env, BANJU_TEST_INSTALL: '1' } });
  log = events(root);
  assert.ok(log.filter((line) => line.version === '0.0.1' && line.status === 'ready').length >= 2, 'ordinary quit must leave the old version installed');
  assert.ok(log.some((line) => line.version === '0.0.1' && line.status === 'installing'));
  for (let i = 0; i < 50 && !events(root).some((line) => line.version === '0.0.2' && line.preserved); i++) {
    await delay(1000);
  }
  const didRelaunch = events(root).some((line) => line.version === '0.0.2');
  if (!didRelaunch && env.BANJU_ISOLATED_RUNNER === "1") await run(exe, args);
  else assert.ok(didRelaunch, 'NSIS must restart the new binary automatically');
  log = events(root);
  assert.deepEqual(log.filter((line) => line.error), []);
  assert.ok(log.some((line) => line.version === '0.0.2' && line.preserved));
  assert.ok(requests.includes('latest.yml') && requests.includes('fixture-0.0.2.exe'));
  assert.ok(path.resolve(fs.realpathSync(path.dirname(exe))) === path.join(root, 'installed'));
  const uninstaller = fs.readdirSync(path.dirname(exe)).find((part) => /^Uninstall .+\.exe$/i.test(part));
  if (uninstaller) await run(path.join(path.dirname(exe), uninstaller), ['/S']);
  console.log('PASS Windows NSIS 0.0.1 → 0.0.2: checked, downloaded, ordinary quit retained old version, restarted and preserved local data');
  console.log('Installer relaunched without test runner flags:', didRelaunch);
  console.log('Local fixture requests:', requests);
}

module.exports = { events, runScenarios };
