'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const folder = path.resolve(process.argv[2]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (c) => spawnSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
const alive = () => ps(`Get-Process node -ErrorAction SilentlyContinue | Where-Object Path -like '${folder}*' | ForEach-Object Id`).trim();
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const out = path.join(dir, 'w.jsonl'), stop = path.join(dir, 'stop');
  const w = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'window-watch.ps1'), '-Out', out, '-Stop', stop], { stdio: 'inherit' });
  for (let i = 0; i < 100 && !fs.existsSync(out + '.ready'); i++) await wait(200);
  const marks = []; const mark = (n) => { marks.push([Date.now(), n]); console.log('== ' + n); };
  fs.cpSync(path.join(__dirname, 'fixtures'), path.join(dir, 'd'), { recursive: true });
  const f = path.join(dir, 'd', 'smoke.md');
  mark('control'); ps("Start-Process cmd -ArgumentList '/c','ping -n 2 127.0.0.1'"); await wait(3000);
  const env = { ...process.env, MD2DOC_LAUNCHER_NO_DIALOG: '1', __COMPAT_LAYER: 'DetectorsAppHealth' };
  for (const n of [1, 2]) {
    mark('open ' + n); spawnSync(path.join(folder, 'md2doc.exe'), [f], { env, stdio: 'ignore', timeout: 60000 }); await wait(20000);
    mark('nodes ' + alive().replace(/\s+/g, ','));
    mark('close ' + n);
    ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'msedge.exe','chrome.exe','firefox.exe','iexplore.exe' -and $_.CommandLine -notmatch 'headless|puppeteer' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
    for (let i = 0; i < 60 && alive(); i++) await wait(1000);
    mark('nodes left: ' + alive().replace(/\s+/g, ',')); await wait(3000);
  }
  mark('pdf'); spawnSync(path.join(folder, 'md2doc.exe'), ['--pdf', f], { env, stdio: 'ignore', timeout: 90000 }); await wait(3000);
  mark('end'); fs.writeFileSync(stop, ''); await new Promise((r) => w.on('exit', r));
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const procs = ps(`Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=(Get-Date).AddMinutes(-10)} | ForEach-Object { $x=$_.Properties; '{0}|{1}|{2}|{3}|{4}' -f ([DateTimeOffset]$_.TimeCreated).ToUnixTimeMilliseconds(), [Convert]::ToInt64($x[4].Value.ToString(),10), $x[5].Value, $x[13].Value, $x[8].Value }`)
    .split(/\r?\n/).filter(Boolean).map((l) => { const [t, pid, exe, parent, ...c] = l.split('|'); return { t: +t, p: `${pid} ${path.basename(exe)} <- ${path.basename(parent || '')} :: ${c.join('|').slice(0, 260)}` }; });
  const keep = /cmd\.exe|conhost|node\.exe|md2doc|taskkill|powershell|WindowsTerminal|OpenConsole|--headless(?!.*--type=)/i;
  const all = marks.map(([t, n]) => [t, '=== ' + n]).concat(rows.map((r) => [r.t, '   WINDOW ' + JSON.stringify(r)]), procs.filter((x) => keep.test(x.p) && !/runneradmin.*probe\.js|--type=/.test(x.p)).map((x) => [x.t, '     proc ' + x.p]));
  all.sort((a, b) => a[0] - b[0]); const t0 = marks[0][0];
  for (const [t, s] of all) if (t >= t0 - 500) console.log(String(t - t0).padStart(7) + ' ' + s);
  const logs = path.join(folder, 'logs'); for (const l of fs.readdirSync(logs)) console.log('--- ' + l + '\n' + fs.readFileSync(path.join(logs, l), 'utf8').slice(0, 2500));
})();
