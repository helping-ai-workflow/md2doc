#!/usr/bin/env node
'use strict';

// v3.31.0: Node.js 22.12+ only (lib/node-version.js); checked before anything
// else loads, so an older Node gets one plain message, not puppeteer's error.
{
  const { nodeTooOld, nodeTooOldMessage } = require('../lib/node-version.js');
  if (nodeTooOld(process.version)) {
    process.stderr.write(nodeTooOldMessage(process.version));
    process.exit(1);
  }
}

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const LIB = path.resolve(__dirname, '..', 'lib', 'md2doc.js');
const VERSION = require('../package.json').version;
const EXIT_FILE = 4;   // lib/md2doc.js's, repeated so the CLI does not load the renderer

function printHelp() {
    process.stdout.write([
        'md2doc — render Markdown to HTML / PDF (WaveDrom / Mermaid / Graphviz supported)',
        '',
        'Usage:',
        '  md2doc <input.md>...                       Render to HTML, write to OS temp dir, open viewer',
        '  md2doc --pdf <input.md>...                 Render to PDF instead',
        '  md2doc --html --pdf <input.md>             Render both formats',
        '  md2doc <input.md> --out <file.html>        Write to a specific file (no auto-open)',
        '  md2doc <input.md> --out <file.pdf>         Write a PDF (format inferred from extension)',
        '  md2doc <input.md>... --out <dir>/          Write each to <dir>/<stem>.html (no auto-open)',
        '  md2doc --check <input.md>...               Check only: list what would not show as written',
        '  md2doc --syntax                            Print how to write Markdown for md2doc',
        '',
        'Flags (--out=<path> works as well as --out <path>):',
        '  --html              Render HTML (default when neither --html/--pdf nor a .pdf file --out is given).',
        '  --pdf               Render PDF.',
        '  --out <path>        Output path. Ends with \'/\' or existing dir → directory mode.',
        '                      Ends with .html/.pdf → file mode (single input only).',
        '                      Without --html/--pdf, the .html/.pdf extension selects the format.',
        '                      Implies --no-open unless --open is also passed.',
        '  --open              Launch the platform viewer after render (default when --out is absent).',
        '  --no-open           Skip the viewer launch.',
        '  --quiet             Suppress per-file progress messages.',
        '  --lang <tag>        Set <html lang> (default: detected — zh-Hant for Chinese-heavy text, ja / ko for Japanese / Korean, else en).',
        '  --bake-svg          Diagrams are already drawn as SVG at render time; this also draws any that',
        '                      fell back to in-browser drawing, so the HTML carries no diagram JavaScript.',
        '                      HTML output only (ignored for PDF); needs Chromium.',
        '  --edit              Serve listed .md files in the browser editor (localhost).',
        '  --port <n>          Pin the editor server port (only with --edit / --new).',
        '  --new <file.md>     Write a new design-spec template to <file.md> (never over an existing',
        '                      file), then open it in the browser editor like --edit.',
        '  --check             Write no output file; print file:line, level, code and message for each fault.',
        '                      Exit code: 0 no errors, 1 errors found, 2 could not run, 3 no errors but some',
        '                      diagrams were not checked (no browser).',
        '  --json              With --check: print the result as JSON.',
        '  --syntax            Print the writing guide of this version (Markdown, for people and AI agents).',
        '  --version, -v       Print version.',
        '  --help, -h          Print this help.',
        ''
    ].join('\n'));
}

function parseArgs(args) {
    // --out=x is --out x.
    // A shell expands ~/ only at the start of a word, so --out=~/x arrives as written.
    const argv = args.flatMap((a) => {
        const eq = /^(--(?:out|port|lang|new))=([\s\S]*)$/.exec(a);
        if (!eq) return [a];
        const isPath = /^--(?:out|new)$/.test(eq[1]);
        return [eq[1], isPath ? eq[2].replace(/^~(?=$|[\\/])/, () => os.homedir()) : eq[2]];
    });
    const inputs = [];
    let html = false;
    let pdf = false;
    let out = null;
    let openExplicit = null; // null = unset; true/false = user-specified
    let quiet = false;
    let bakeSvg = false;
    let edit = false;
    let check = false;
    let json = false;
    let port = null;
    let lang = null;
    let newFile = null;

    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--version' || a === '-v') {
            process.stdout.write(VERSION + '\n');
            process.exit(0);
        }
        if (a === '--help' || a === '-h') {
            printHelp();
            process.exit(0);
        }
        if (a === '--syntax') {
            process.stdout.write(fs.readFileSync(path.join(__dirname, '..', 'lib', 'syntax.md'), 'utf8').replace('{{version}}', VERSION));
            process.exit(0);
        }
        if (a === '--check') { check = true; continue; }
        if (a === '--json') { json = true; continue; }
        if (a === '--html') { html = true; continue; }
        if (a === '--pdf') { pdf = true; continue; }
        if (a === '--open') { openExplicit = true; continue; }
        if (a === '--no-open') { openExplicit = false; continue; }
        if (a === '--quiet') { quiet = true; continue; }
        if (a === '--bake-svg') { bakeSvg = true; continue; }
        if (a === '--edit') { edit = true; continue; }
        if (a === '--new') {
            i++;
            if (i >= argv.length || argv[i] === '' || argv[i].startsWith('-')) {
                process.stderr.write('error: --new requires a file name\n');
                process.exit(2);
            }
            if (newFile !== null) {
                process.stderr.write('error: --new specified more than once\n');
                process.exit(2);
            }
            newFile = argv[i];
            continue;
        }
        if (a === '--port') {
            i++;
            if (i >= argv.length) {
                process.stderr.write('error: --port requires a value\n');
                process.exit(2);
            }
            const n = Number(argv[i]);
            if (argv[i].trim() === '' || !Number.isInteger(n) || n < 0 || n > 65535) {
                process.stderr.write('error: --port must be a non-negative integer up to 65535\n');
                process.exit(2);
            }
            port = n;
            continue;
        }
        if (a === '--out') {
            if (out !== null) {
                process.stderr.write('error: --out specified more than once\n');
                process.exit(2);
            }
            i++;
            if (i >= argv.length || argv[i] === '') {
                process.stderr.write('error: --out requires a value\n');
                process.exit(2);
            }
            out = argv[i];
            continue;
        }
        if (a === '--lang') {
            i++;
            if (i >= argv.length) {
                process.stderr.write('error: --lang requires a value\n');
                process.exit(2);
            }
            if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(argv[i])) {
                process.stderr.write('error: --lang must be a language tag such as en or zh-Hant\n');
                process.exit(2);
            }
            lang = argv[i];
            continue;
        }
        if (a.startsWith('-')) {
            process.stderr.write('error: unknown flag ' + a + ' (md2doc --help lists them)\n');
            process.exit(2);
        }
        inputs.push(a);
    }

    if (json && !check) {
        process.stderr.write('error: --json is only valid with --check\n');
        process.exit(2);
    }
    if (check && (newFile !== null || edit || html || pdf || out !== null || bakeSvg || lang !== null || port !== null || openExplicit !== null)) {
        process.stderr.write('error: --check only checks; it cannot be combined with --edit/--new/--html/--pdf/--out/--bake-svg/--lang/--port/--open/--no-open\n');
        process.exit(2);
    }

    if (newFile !== null) {
        if (inputs.length || edit || html || pdf || out !== null || bakeSvg || lang !== null) {
            process.stderr.write('error: --new takes one file name and cannot be combined with other inputs or --edit/--html/--pdf/--out/--bake-svg/--lang\n');
            process.exit(2);
        }
        return { newFile, port, quiet, open: openExplicit !== false };
    }

    if (inputs.length === 0) {
        process.stderr.write('error: no input file\n');
        printHelp();
        process.exit(2);
    }

    // Format defaults: neither flag → HTML only. formatsExplicit lets
    // resolveOutputs infer the format from the --out extension instead.
    const formatsExplicit = html || pdf;
    const formats = [];
    if (html || (!html && !pdf)) formats.push('html');
    if (pdf) formats.push('pdf');

    // Open default: ON when --out absent, OFF when --out present; user can override either way.
    let open;
    if (openExplicit !== null) {
        open = openExplicit;
    } else {
        open = (out === null);
    }

    return { inputs, formats, formatsExplicit, out, open, quiet, bakeSvg, edit, check, json, port, lang };
}

function shortHash(absPath) {
    return crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 6);
}

function stemOf(input) {
    return path.basename(input).replace(/\.(md|markdown|mdown|mkd)$/i, '');
}

function fail(message, code) {
    process.stderr.write(message);
    process.exit(code);
}

function makeDir(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
        fail(fsErrorMessage(e, 'mkdir', dir) || 'error: cannot create the folder ' + dir + ': ' + e.message + '\n', 1);
    }
}

// <tmp>/md2doc, or <tmp>/md2doc-<uid> where another user of the same machine
// made the first one (/tmp is shared on Linux) and this user cannot write it.
function tempOutDir() {
    const dir = path.join(os.tmpdir(), 'md2doc');
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return dir;
    } catch (e) {
        if (typeof process.getuid !== 'function') makeDir(dir);
        const own = dir + '-' + (typeof process.getuid === 'function' ? process.getuid() : 'user');
        makeDir(own);
        return own;
    }
}

function defaultOutputPath(input, format) {
    const abs = path.resolve(input);
    const stem = stemOf(input);
    const dir = tempOutDir();
    return path.join(dir, stem + '-' + shortHash(abs) + '.' + format);
}

function classifyOut(outValue) {
    // Returns { kind: 'dir' | 'file', ext: 'html'|'pdf'|null }
    if (outValue.endsWith('/') || outValue.endsWith(path.sep)) {
        return { kind: 'dir', ext: null };
    }
    try {
        if (fs.existsSync(outValue) && fs.statSync(outValue).isDirectory()) {
            return { kind: 'dir', ext: null };
        }
    } catch (_) { /* fall through */ }
    // Require a stem character before the extension: a basename that is just
    // '.pdf'/'.html' is extensionless to path.extname() in the renderer, so
    // treat it as ambiguous here instead of failing late in the child.
    if (/[^/\\]\.html$/i.test(outValue)) return { kind: 'file', ext: 'html' };
    if (/[^/\\]\.pdf$/i.test(outValue))  return { kind: 'file', ext: 'pdf' };
    return { kind: 'ambiguous', ext: null };
}

function resolveOutputs(args) {
    const pairs = [];
    if (args.out === null) {
        for (const input of args.inputs) {
            for (const format of args.formats) {
                pairs.push({ input, format, output: defaultOutputPath(input, format) });
            }
        }
        return pairs;
    }

    const cls = classifyOut(args.out);

    if (cls.kind === 'ambiguous') {
        process.stderr.write(
            'error: --out \'' + args.out + '\' must end with \'/\' to mean a directory ' +
            'or \'.html\'/\'.pdf\' to mean a file ' +
            '(the extension also selects the format when no --html/--pdf is given)\n'
        );
        process.exit(2);
    }

    // No --html/--pdf given: the --out extension selects the format. classifyOut
    // is the single authority for dir/file/ext — never re-derive from args.out here
    // (an existing directory named e.g. foo.pdf must stay in dir mode).
    const formats = (!args.formatsExplicit && cls.kind === 'file') ? [cls.ext] : args.formats;

    if (cls.kind === 'file') {
        if (args.inputs.length > 1) {
            process.stderr.write('error: --out file path is only valid with one input\n');
            process.exit(2);
        }
        if (formats.length > 1) {
            process.stderr.write('error: --out file path is not valid when producing both formats; use --out <dir>/ to write both\n');
            process.exit(2);
        }
        if (cls.ext !== formats[0]) {
            process.stderr.write(
                'error: --out \'' + args.out + '\' extension does not match the --html/--pdf flag; ' +
                'drop the flag to infer the format from --out, or make them agree\n'
            );
            process.exit(2);
        }
        pairs.push({ input: args.inputs[0], format: formats[0], output: args.out });
        return pairs;
    }

    // cls.kind === 'dir'
    makeDir(args.out);
    for (const input of args.inputs) {
        const stem = stemOf(input);
        for (const format of formats) {
            pairs.push({
                input,
                format,
                output: path.join(args.out, stem + '.' + format),
            });
        }
    }
    return pairs;
}

// Two inputs with one name (a/spec.md b/spec.md --out out/) would be written to
// the same file, the second over the first; an --out that is an input would
// replace the source. Neither starts.
function refuseOverwrites(pairs) {
    const key = (p) => {
        const abs = path.resolve(p);
        return process.platform === 'win32' || process.platform === 'darwin' ? abs.toLowerCase() : abs;
    };
    const sources = new Set(pairs.map((p) => key(p.input)));
    const from = new Map();
    for (const { input, output } of pairs) {
        if (sources.has(key(output))) {
            fail('error: ' + output + ' is an input file; writing the result there would replace it. Choose another --out\n', 2);
        }
        const first = from.get(key(output));
        if (first !== undefined && key(first) !== key(input)) {
            fail('error: ' + first + ' and ' + input + ' would both be written to ' + output +
                '; nothing was converted. Run them separately with a different --out\n', 2);
        }
        from.set(key(output), input);
    }
}

// cmd.exe and PowerShell hand `*.md` over as written (a Unix shell expands it
// first), so a name with * or ? that is not a file is matched here, in the last
// part of the path only.
function expandWildcards(inputs, failCode) {
    const out = [];
    for (const input of inputs) {
        const base = path.basename(input);
        if (!/[*?]/.test(base) || fs.existsSync(input)) { out.push(input); continue; }
        const re = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
            process.platform === 'win32' ? 'i' : '');
        const dir = input.slice(0, input.length - base.length);
        let names = [];
        try {
            names = fs.readdirSync(dir || '.', { withFileTypes: true })
                .filter((e) => !e.isDirectory() && !e.name.startsWith('.') && re.test(e.name)).map((e) => e.name).sort();
        } catch (e) { /* no such folder: the line below says nothing matched */ }
        if (names.length === 0) fail('error: no file matches ' + input + '\n', failCode);
        for (const n of names) out.push(dir + n);
    }
    return out;
}

const { openViewer } = require('../lib/editor/open.js');
const { fsErrorMessage, folderInputMessage } = require('../lib/cli-errors.js');
const { inputNotFoundMessage } = require('../lib/wsl-path.js');

function editFailed(e, port) {
    fail(e && e.code === 'EADDRINUSE'
        ? 'error: port ' + port + ' is already in use; choose another one, or leave --port out to get a free one\n'
        : 'error: ' + (e && e.message) + '\n', 1);
}

// The command does not come back until the session ends. The Windows app has no
// terminal to press Ctrl+C in; its output goes to a log.
function sayHowToStop(quiet) {
    if (quiet || process.env.MD2DOC_PORTABLE) return;
    process.stdout.write('md2doc: editing in the browser; press Ctrl+C here to stop.\n');
}

function main() {
    const args = parseArgs(process.argv.slice(2));

    // v3.28.0 (19): a new spec from the template, then the editor on it.
    if (args.newFile) {
        const target = args.newFile;
        if (fs.existsSync(target)) {
            process.stderr.write('error: ' + target + ' already exists; --new never overwrites a file\n');
            process.exit(1);
        }
        const dir = path.dirname(path.resolve(target));
        if (!fs.existsSync(dir)) {
            process.stderr.write('error: folder not found: ' + dir + '\n');
            process.exit(1);
        }
        const { specTemplate } = require('../lib/spec-template.js');
        try {
            fs.writeFileSync(target, specTemplate(), { encoding: 'utf8', flag: 'wx' });
        } catch (e) {
            process.stderr.write('error: cannot write ' + target + ': ' + e.message + '\n');
            process.exit(1);
        }
        if (!args.quiet) process.stdout.write('[NEW] ' + target + '\n');
        const { startEditSession } = require('../lib/editor/cli.js');
        startEditSession({ files: [target], port: args.port, open: args.open, quiet: args.quiet })
            .then(() => sayHowToStop(args.quiet))
            .catch((e) => editFailed(e, args.port));
        return;
    }

    args.inputs = expandWildcards(args.inputs, args.check ? 2 : 1);
    for (const input of args.inputs) {
        if (!fs.existsSync(input)) {
            process.stderr.write(inputNotFoundMessage(input));
            process.exit(args.check ? 2 : 1);
        }
        if (fs.statSync(input).isDirectory()) fail(folderInputMessage(input), 2);
    }

    if (args.check) {
        require('../lib/check.js').runCheck(args.inputs, { json: args.json, quiet: args.quiet, version: VERSION })
            .then((code) => { process.exitCode = code; })
            .catch((e) => fail(fsErrorMessage(e, 'read', e && e.path) || 'error: could not check: ' + ((e && e.message) || e) + '\n', 2));
        return;
    }

    if (args.edit) {
        if (args.formatsExplicit || args.out !== null || args.bakeSvg || args.lang !== null) {
            process.stderr.write('error: --edit cannot be combined with --html/--pdf/--out/--bake-svg/--lang\n');
            process.exit(2);
        }
        const { startEditSession } = require('../lib/editor/cli.js');
        startEditSession({ files: args.inputs, port: args.port, open: args.open, quiet: args.quiet })
            .then(() => sayHowToStop(args.quiet))
            .catch((e) => editFailed(e, args.port));
        return; // do not fall through to render pipeline
    }
    if (args.port !== null) {
        process.stderr.write('error: --port is only valid with --edit or --new\n');
        process.exit(2);
    }

    const pairs = resolveOutputs(args);
    refuseOverwrites(pairs);
    const outputs = [];
    // v3.23.0 (perf): one child per INPUT, handed every output of it, so
    // `--html --pdf` renders the document once (it used to render it once per
    // format, in a child each) and prints the PDF in the browser that render
    // already opened. Pairs are input-major, and the child prints each
    // output's path right after that output's own line (--list-outputs;
    // stdout is ignored under --quiet, as before), so stdout reads as it did.
    const groups = [];
    for (const pair of pairs) {
        const last = groups[groups.length - 1];
        if (last && last.input === pair.input) last.outputs.push(pair.output);
        else groups.push({ input: pair.input, outputs: [pair.output] });
    }
    for (const { input, outputs: outs } of groups) {
        const stdio = args.quiet ? ['inherit', 'ignore', 'inherit'] : 'inherit';
        const childArgs = [LIB, input, ...outs, '--list-outputs'];
        if (args.bakeSvg) childArgs.push('--bake-svg');
        if (args.lang) childArgs.push('--lang=' + args.lang);
        const r = spawnSync(process.execPath, childArgs, {
            stdio,
            // The portable app's node has no console: without this its child opens one.
            windowsHide: !!process.env.MD2DOC_PORTABLE,
        });
        if (r.status === EXIT_FILE) process.exit(1);   // the child said which file and why
        if (r.status !== 0) {
            process.stderr.write('error: render failed for ' + input + ' (exit ' + r.status + ')\n');
            process.exit(r.status || 1);
        }
        outputs.push(...outs);
    }

    if (args.open) {
        for (const o of outputs) openViewer(o);
    }
}

main();
