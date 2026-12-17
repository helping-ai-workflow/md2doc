'use strict';
// v3.31.0: md2doc needs Node.js 22.12 or newer (puppeteer 25+ is ES-module
// only and declares engines >=22.12.0). On an older Node the first sign used
// to be an obscure require / syntax error from deep inside puppeteer; the CLI
// checks first and says so in plain words (zh-TW and English). The Windows
// portable zip ships its own node.exe (windows/node-version.txt) and never
// meets this.
const MIN = [22, 12, 0];
const MIN_TEXT = MIN.join('.');

// `version` is process.version's form ("v20.19.2"). True when it is older
// than MIN_TEXT; an unreadable string is not judged (false).
function nodeTooOld(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  if (!m) return false;
  for (let i = 0; i < 3; i++) {
    const a = Number(m[i + 1]);
    if (a !== MIN[i]) return a < MIN[i];
  }
  return false;
}

function nodeTooOldMessage(version) {
  return [
    '[ERROR] md2doc 需要 Node.js ' + MIN_TEXT + ' 以上，目前是 ' + version + '。',
    '        請先升級 Node.js（https://nodejs.org/ 下載 LTS 版，或 nvm install 22），再重新安裝：',
    '        npm install -g @helping-ai-workflow/md2doc',
    '[ERROR] md2doc needs Node.js ' + MIN_TEXT + ' or newer; this is ' + version + '.',
    '        Upgrade Node.js (the LTS from https://nodejs.org/, or nvm install 22), then reinstall:',
    '        npm install -g @helping-ai-workflow/md2doc',
  ].join('\n') + '\n';
}

module.exports = { nodeTooOld, nodeTooOldMessage, MIN_NODE: MIN_TEXT };
