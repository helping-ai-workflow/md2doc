#!/usr/bin/env node
'use strict';

// md2doc's update-signing key (v3.36.0). The Windows launcher installs an
// update in place only when the release zip comes with `<zip>.sig`, an ed25519
// signature over
//
//     md2doc-win-x64\n<version>\n<sha256 of the zip, lower-case hex>\n
//
// made with the private half of this key. The public half is
// windows/update-key.pub (embedded into md2doc.exe by windows/launcher/build.rs);
// the private half is the repository secret MD2DOC_UPDATE_SIGNING_KEY and is
// never written into the repository.
//
//   node windows/update-key.js generate [--out <folder outside the repo>]
//       Makes a new pair. Writes the private key (PEM) to
//       <folder>/md2doc-update-signing-key.pem (default: your home folder),
//       writes the public key into windows/update-key.pub, and prints the steps.
//   node windows/update-key.js check
//       publish.yml, before anything is released: the secret is set, it is an
//       ed25519 key, and its public half is the one in windows/update-key.pub.
//   node windows/update-key.js sign <zip> <version>
//       publish.yml's windows-zip job: writes <zip>.sig (after `check`'s tests).
//   node windows/update-key.js verify <zip> <version> [<public key hex>]
//       Checks <zip>.sig against windows/update-key.pub (or the key given).
//
// One-time steps for the owner (also printed by `generate`):
//   1. On your own computer, in this repository: node windows/update-key.js generate
//   2. GitHub → the repository → Settings → Secrets and variables → Actions →
//      New repository secret. Name: MD2DOC_UPDATE_SIGNING_KEY. Value: the whole
//      content of the .pem file it wrote (from -----BEGIN to END PRIVATE KEY-----).
//   3. Commit windows/update-key.pub (the public key; it is meant to be public).
//   4. Keep the .pem somewhere safe and offline (a password manager). If it is
//      ever lost, generate a new pair: the versions already out cannot install
//      the next one by themselves (the banner offers the browser download).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const PUB_FILE = path.join(__dirname, 'update-key.pub');
const SECRET = 'MD2DOC_UPDATE_SIGNING_KEY';
// PKCS#8 for an ed25519 private key, before its 32-byte seed (RFC 8410).
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function signedMessage(version, sha256Hex) {
    return `md2doc-win-x64\n${version}\n${sha256Hex}\n`;
}

// The key line of update-key.pub: 64 hex digits, or null while none is there.
function readPublicHex(text) {
    const line = String(text).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    return line && /^[0-9a-fA-F]{64}$/.test(line) ? line.toLowerCase() : null;
}

function publicHexOf(privateKey) {
    const der = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    return der.subarray(der.length - 32).toString('hex');
}

function privateKeyFromSeed(seed) {
    return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
}

function publicKeyFromHex(hex) {
    return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
}

function sha256File(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// The signature as the .sig asset holds it: 128 hex digits and a newline.
function signHex(privateKey, version, sha256Hex) {
    return crypto.sign(null, Buffer.from(signedMessage(version, sha256Hex)), privateKey).toString('hex');
}

function verifyHex(publicHex, version, sha256Hex, sigHex) {
    if (!/^[0-9a-f]{128}$/.test(String(sigHex).trim())) return false;
    return crypto.verify(null, Buffer.from(signedMessage(version, sha256Hex)), publicKeyFromHex(publicHex), Buffer.from(String(sigHex).trim(), 'hex'));
}

// What `check` refuses, as one line each (empty: fine).
function checkProblems(env, pubText) {
    const problems = [];
    const pub = readPublicHex(pubText);
    if (!pub) problems.push('windows/update-key.pub holds no public key yet (run `node windows/update-key.js generate`, then commit the file)');
    const pem = env[SECRET];
    if (!pem || !pem.trim()) {
        problems.push(`the repository secret ${SECRET} is not set (Settings → Secrets and variables → Actions)`);
        return problems;
    }
    let key;
    try {
        key = crypto.createPrivateKey(pem);
    } catch (e) {
        problems.push(`${SECRET} is not a private key in PEM form: ${e.message}`);
        return problems;
    }
    if (key.asymmetricKeyType !== 'ed25519') problems.push(`${SECRET} is a ${key.asymmetricKeyType} key, not ed25519`);
    else if (pub && publicHexOf(key) !== pub) problems.push(`${SECRET} does not belong to the public key in windows/update-key.pub`);
    return problems;
}

function insideRepo(p) {
    const rel = path.relative(REPO, path.resolve(p));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function main(argv) {
    const [cmd, ...rest] = argv;
    if (cmd === 'generate') {
        const i = rest.indexOf('--out');
        const outDir = i === -1 ? os.homedir() : path.resolve(rest[i + 1] || '');
        if (insideRepo(outDir)) throw new Error('refusing to write the private key inside the repository: pass --out <a folder outside it>');
        const { privateKey } = crypto.generateKeyPairSync('ed25519');
        const pemFile = path.join(outDir, 'md2doc-update-signing-key.pem');
        if (fs.existsSync(pemFile)) throw new Error(`${pemFile} exists: move it away first (it may be the key in use)`);
        fs.writeFileSync(pemFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
        const pub = publicHexOf(privateKey);
        const old = fs.readFileSync(PUB_FILE, 'utf8').split(/\r?\n/).filter((l) => l.trim().startsWith('#'));
        fs.writeFileSync(PUB_FILE, old.concat([pub, '']).join('\n'));
        process.stdout.write([
            `Private key: ${pemFile}`,
            `Public key:  ${pub} (written to windows/update-key.pub)`,
            '',
            'Next:',
            `  1. GitHub → Settings → Secrets and variables → Actions → New repository secret`,
            `     Name: ${SECRET}   Value: the whole content of ${pemFile}`,
            '  2. Commit windows/update-key.pub.',
            '  3. Keep the .pem file safe and offline; never commit it.',
            '',
        ].join('\n'));
        return 0;
    }
    if (cmd === 'check') {
        const problems = checkProblems(process.env, fs.readFileSync(PUB_FILE, 'utf8'));
        if (problems.length) {
            for (const p of problems) process.stderr.write(`::error::update signing: ${p}\n`);
            process.stderr.write('Nothing was released. See windows/update-key.js for the one-time steps.\n');
            return 1;
        }
        process.stdout.write(`update signing key OK (public ${readPublicHex(fs.readFileSync(PUB_FILE, 'utf8'))})\n`);
        return 0;
    }
    if (cmd === 'sign') {
        const [zip, version] = rest;
        if (!zip || !/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('usage: sign <zip> <x.y.z>');
        const problems = checkProblems(process.env, fs.readFileSync(PUB_FILE, 'utf8'));
        if (problems.length) throw new Error(problems.join('; '));
        const sha = sha256File(zip);
        fs.writeFileSync(zip + '.sig', signHex(crypto.createPrivateKey(process.env[SECRET]), version, sha) + '\n');
        process.stdout.write(`signed ${path.basename(zip)} ${version} sha256 ${sha}\n`);
        return 0;
    }
    if (cmd === 'verify') {
        const [zip, version, keyHex] = rest;
        const pub = keyHex || readPublicHex(fs.readFileSync(PUB_FILE, 'utf8'));
        if (!pub) throw new Error('no public key');
        const ok = verifyHex(pub, version, sha256File(zip), fs.readFileSync(zip + '.sig', 'utf8'));
        process.stdout.write(`${path.basename(zip)}.sig: ${ok ? 'valid' : 'INVALID'}\n`);
        return ok ? 0 : 1;
    }
    process.stderr.write('usage: node windows/update-key.js generate|check|sign <zip> <version>|verify <zip> <version>\n');
    return 2;
}

if (require.main === module) {
    try {
        process.exit(main(process.argv.slice(2)));
    } catch (e) {
        process.stderr.write(`[update-key] error: ${e.message}\n`);
        process.exit(1);
    }
}

module.exports = {
    signedMessage, readPublicHex, publicHexOf, privateKeyFromSeed, publicKeyFromHex, signHex, verifyHex, checkProblems,
    sha256File, SECRET,
};
