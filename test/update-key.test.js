'use strict';
// v3.36.0: md2doc's update-signing tool (windows/update-key.js). The release
// job signs the Windows zip with it; the launcher (windows/launcher/src/
// selfupdate/release.rs) checks the signature. Both sides sign the same text
// with the same algorithm: release.rs's `node_signature_vector` test holds the
// two values checked below for seed [7; 32].
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const k = require('../windows/update-key.js');

const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, 'windows', 'update-key.js');

// The signed text, the same as release.rs's signed_message.
assert.strictEqual(k.signedMessage('3.36.0', 'ff'), 'md2doc-win-x64\n3.36.0\nff\n');
const rs = fs.readFileSync(path.join(ROOT, 'windows', 'launcher', 'src', 'selfupdate', 'release.rs'), 'utf8');
assert.ok(rs.includes('format!("md2doc-win-x64\\n{version}\\n{sha256_hex}\\n")'), 'release.rs signs the same text');

// The cross-language vector.
const seeded = k.privateKeyFromSeed(Buffer.alloc(32, 7));
const pub = k.publicHexOf(seeded);
const sig = k.signHex(seeded, '3.36.0', 'a'.repeat(64));
assert.strictEqual(pub, 'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c');
assert.strictEqual(sig, '94a3ae70df38da4b4359e2edfe55c7c99162ddc0f485973a9c043cb6a29ee05263b3c144d3be9ee05232b0c5f4584e6a81e1e18967a5870e104934e519991505');
assert.ok(rs.includes(pub) && rs.includes(sig), 'release.rs checks the same vector');
assert.ok(k.verifyHex(pub, '3.36.0', 'a'.repeat(64), sig + '\n'));
assert.ok(!k.verifyHex(pub, '3.37.0', 'a'.repeat(64), sig), 'the version is signed');
assert.ok(!k.verifyHex(pub, '3.36.0', 'b'.repeat(64), sig), 'the digest is signed');
assert.ok(!k.verifyHex(pub, '3.36.0', 'a'.repeat(64), 'zz'));

// update-key.pub: a key line, or comments only (the launcher then installs nothing).
assert.strictEqual(k.readPublicHex('# c\n\n' + pub.toUpperCase() + '\n'), pub);
assert.strictEqual(k.readPublicHex('# only comments\n'), null);
assert.strictEqual(k.readPublicHex('# c\nnot-hex\n'), null);
const pubFile = fs.readFileSync(path.join(ROOT, 'windows', 'update-key.pub'), 'utf8');
const committed = k.readPublicHex(pubFile);
assert.ok(committed === null || /^[0-9a-f]{64}$/.test(committed));
assert.ok(!/PRIVATE KEY/.test(pubFile), 'never a private key in the repository');

// `check`: loud on every way the release could go out unsigned.
const pem = seeded.export({ format: 'pem', type: 'pkcs8' });
const pubText = '# c\n' + pub + '\n';
assert.deepStrictEqual(k.checkProblems({ [k.SECRET]: pem }, pubText), []);
assert.match(k.checkProblems({}, pubText)[0], /secret MD2DOC_UPDATE_SIGNING_KEY is not set/);
assert.match(k.checkProblems({ [k.SECRET]: 'nonsense' }, pubText)[0], /not a private key/);
const other = k.privateKeyFromSeed(Buffer.alloc(32, 8)).export({ format: 'pem', type: 'pkcs8' });
assert.match(k.checkProblems({ [k.SECRET]: other }, pubText)[0], /does not belong to the public key/);
const rsa = require('crypto').generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
assert.match(k.checkProblems({ [k.SECRET]: rsa }, pubText)[0], /not ed25519/);
assert.match(k.checkProblems({ [k.SECRET]: pem }, '# none\n')[0], /holds no public key yet/);

// The CLI end to end on a scratch zip, with a scratch key (the repo's
// update-key.pub is not touched: verify takes the key on the command line).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-ukey-'));
const zip = path.join(dir, 'md2doc-win-x64-v9.9.9.zip');
fs.writeFileSync(zip, 'not really a zip');
const sha = k.sha256File(zip);
fs.writeFileSync(zip + '.sig', k.signHex(seeded, '9.9.9', sha) + '\n');
const run = (args, env) => spawnSync(process.execPath, [TOOL].concat(args), { encoding: 'utf8', env: Object.assign({}, process.env, env || {}) });
assert.strictEqual(run(['verify', zip, '9.9.9', pub]).status, 0);
assert.strictEqual(run(['verify', zip, '9.9.8', pub]).status, 1);
// `check` without the secret fails loudly, as publish.yml needs.
const noSecret = run(['check'], { MD2DOC_UPDATE_SIGNING_KEY: '' });
assert.strictEqual(noSecret.status, 1);
assert.match(noSecret.stderr, /::error::update signing: /);
assert.match(noSecret.stderr, /Nothing was released/);
// `generate` never writes a private key inside the repository.
const gen = run(['generate', '--out', path.join(ROOT, 'windows')]);
assert.strictEqual(gen.status, 1);
assert.match(gen.stderr, /refusing to write the private key inside the repository/);
fs.rmSync(dir, { recursive: true, force: true });
console.log('update-key.test.js OK');
