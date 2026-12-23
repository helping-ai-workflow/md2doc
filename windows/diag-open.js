'use strict';
const http = require('http'); const { spawn, spawnSync } = require('child_process');
const D = 'Ubuntu-24.04'; const seen = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WSL_UTF8: '1' };
const run = (c, a, ms = 20000) => new Promise((res) => { const p = spawn(c, a, { env, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; let done = false;
  const fin = (s) => { if (!done) { done = true; res({ s, o: o.replace(/\0/g, '').trim().slice(0, 600) }); } };
  p.stdout.on('data', (d) => o += d); p.stderr.on('data', (d) => o += d); p.on('exit', (s) => setTimeout(() => fin(s), 300)); p.on('error', (e) => fin(e.message)); setTimeout(() => fin('timeout'), ms); });
const sh = (s) => run('wsl.exe', ['-d', D, '--exec', 'sh', '-c', s]);
(async () => {
  const srv = http.createServer((q, r) => { seen.push(q.url); r.end('ok'); }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const b = 'http://127.0.0.1:' + srv.address().port;
  for (const s of ['echo "$PATH"', 'cat /etc/wsl.conf', 'ls /proc/sys/fs/binfmt_misc; cat /proc/sys/fs/binfmt_misc/WSLInterop*', 'command -v rundll32.exe explorer.exe cmd.exe; ls -l /mnt/c/Windows/System32/rundll32.exe /mnt/c/Windows/explorer.exe', 'echo $WSL_INTEROP'])
    console.log('## ' + s + '\n' + JSON.stringify(await sh(s), null, 1));
  console.log(spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice'], { encoding: 'utf8' }).stdout);
  const S = '/mnt/c/Windows/System32/'; let i = 0; const T = 't=' + 'ab12'.repeat(12);
  const lx = (cmd) => (u) => ['wsl.exe', ['-d', D, '--exec', ...cmd(u)]];
  const V = {
    'win cmd start =': (u) => ['cmd', ['/c', 'start', '""', u]],
    'win rundll32 =': (u) => ['rundll32.exe', ['url.dll,FileProtocolHandler', u]],
    'wsl rundll32 name =': lx((u) => ['rundll32.exe', 'url.dll,FileProtocolHandler', u]),
    'wsl rundll32 abs =': lx((u) => [S + 'rundll32.exe', 'url.dll,FileProtocolHandler', u]),
    'wsl explorer abs =': lx((u) => ['/mnt/c/Windows/explorer.exe', u]),
    'wsl explorer abs no-query': lx((u) => ['/mnt/c/Windows/explorer.exe', u.split('?')[0]]),
    'wsl cmd start =': lx((u) => [S + 'cmd.exe', '/c', 'start', '', u]),
  };
  for (const round of [1, 2]) for (const [n, f] of Object.entries(V)) {
    const p = '/e' + (++i); const [c, a] = f(b + p + '?' + T); const t0 = Date.now();
    const r = await run(c, a); while (!seen.some((x) => x.split('?')[0] === p) && Date.now() - t0 < 15000) await sleep(100);
    console.log(`RESULT ${round} | ${n} | reached=${seen.find((x) => x.split('?')[0] === p) || false} | ${Date.now() - t0} ms | ${JSON.stringify(r)}`);
    if (n.includes('explorer')) console.log('  windows: ' + spawnSync('powershell', ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).Windows() | % { $_.LocationURL + " " + $_.LocationName }'], { encoding: 'utf8' }).stdout.trim());
  }
  process.exit(0);
})();
