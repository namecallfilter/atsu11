// Moves the patch to the Atsumaru release its own updater is offered, when nothing the patch depends on
// changed in it. Sets `status` to current, updated or conflict; a conflict is described in build/atsumaru.md.
//
//   node .github/scripts/atsumaru.mjs                    the daily check
//   node .github/scripts/atsumaru.mjs --accept           after fixing a conflict: record the release as supported
//   node .github/scripts/atsumaru.mjs --download <file>  save the release the patch supports
//
// Needs JAVA_HOME, ANDROID_HOME, the Reseam CLI (RESEAM_BIN, or `reseam` on PATH) and wreq-js, installed the way
// .github/actions/setup does.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { fetch, getEmulationHeaders } from 'wreq-js';

const API = 'https://atsu.moe/api/android/latest';
const CDN = 'https://cdn.atsu.moe/static/';
const CAPSOLVER = 'https://api.capsolver.com';
const PATCH = 'apps/atsu/patch/src/main/kotlin/app/atsu11/patch/ElevenReaderPatch.kt';
const SNAPSHOT = 'apps/atsu/atsumaru.json';
const STUBS = 'apps/atsu/extensions/reader/build/classes/java/stubs';
const REPORT = 'build/atsumaru.md';
const BROWSER = {browser: 'chrome', os: 'windows'};
const USER_AGENT = getEmulationHeaders(BROWSER.browser, BROWSER.os).get('user-agent');
const capKey = process.env.CAPSOLVER_KEY;
const proxy = process.env.CAPSOLVER_PROXY;

const accept = process.argv.includes('--accept');
const reseam = process.env.RESEAM_BIN ?? 'reseam';
const sha256 = data => createHash('sha256').update(data).digest('hex');
const output = (name, value) => process.env.GITHUB_OUTPUT
    ? appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`) : console.log(`${name}=${value}`);

class Conflict extends Error {}

function run(failure, command, args, options) {
    const result = spawnSync(command, args, {encoding: 'utf8', maxBuffer: 1 << 28, ...options});
    if (result.error) throw result.error;
    const log = stripVTControlCharacters(result.stdout + result.stderr);
    if (result.status) throw new Conflict(`${failure}\n\n\`\`\`text\n${log.trim().split('\n').slice(-40).join('\n')}\n\`\`\``);
    return log;
}

function extract(archive, names, into) {
    mkdirSync(into);
    run('unpacking failed', join(process.env.JAVA_HOME, 'bin', 'jar'), ['xf', resolve(archive), ...names], {cwd: into});
    return names.map(name => join(into, name));
}

// Reads `dexdump -d`: for every class its parent, what it declares, and for the classes `keep` picks the code,
// without the addresses, pool indexes and debug records that differ between two builds of the same source, and
// without the numbers of R8's synthetic lambdas, which shift when unrelated code changes.
async function dexdump(files, keep) {
    const tools = join(process.env.ANDROID_HOME, 'build-tools');
    const version = readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, {numeric: true})).at(-1);
    const child = spawn(join(tools, version, 'dexdump'), ['-d', ...files], {stdio: ['ignore', 'pipe', 'inherit']});
    const classes = new Map();
    let current, block, name;
    for await (const line of createInterface({input: child.stdout})) {
        let found;
        if ((found = line.match(/^  Class descriptor  : '(.+)'/))) {
            current = {parents: [], declares: new Set(), head: [], members: new Map(), kept: keep(found[1])};
            classes.set(found[1], current);
            block = current.head;
        } else if (!current || /^Class #|^  source_file_idx|^\s+#\d+\s+: \(in /.test(line)) {
            continue;
        } else if ((found = line.match(/^  Superclass        : '(.+)'|^    #\d+\s+: '(.+)'/))) {
            current.parents.push(found[1] ?? found[2]);
        } else if ((found = line.match(/^      name          : '(.+)'/))) {
            name = found[1];
            if (!current.members.has(name)) current.members.set(name, []);
            block = current.members.get(name);
        } else if ((found = line.match(/^      type          : '(.+)'/))) {
            current.declares.add(`${name}:${found[1]}`);
        }
        if (!current.kept || /^\s+0x[0-9a-f]+ (line=|- 0x[0-9a-f]+ reg=)|^[0-9a-f]+:\s+\|\[/.test(line)) continue;
        block.push(line.replace(/^[0-9a-f]+: [0-9a-f. ]*\|[0-9a-f]+: /, '').replace(/ \/\/ \w+@[0-9a-f]+$/, '')
            .replace(/(\$\$ExternalSyntheticLambda)\d+/g, '$1'));
    }
    if (await new Promise(done => child.on('close', done))) throw new Error('dexdump failed');
    return classes;
}

const dotted = descriptor => descriptor.slice(1, -1).replaceAll('/', '.');

// `Class*` is that class and the ones nested in it, whole. `Class#method` is the methods of that name.
function fingerprint(app, key) {
    const [owner, method] = key.split('#');
    const lines = [];
    for (const descriptor of [...app.keys()].sort()) {
        const name = dotted(descriptor), {head, members} = app.get(descriptor);
        if (method ? name !== owner : name !== owner.slice(0, -1) && !name.startsWith(owner.slice(0, -1) + '$')) continue;
        if (method) lines.push(...members.get(method) ?? []);
        else lines.push(descriptor, ...head, ...[...members.keys()].sort().flatMap(member => members.get(member)));
    }
    return lines.length ? sha256(lines.join('\n')) : null;
}

// What a stub declares is what the injected code expects the app's class of that name to declare. The rest of
// what it uses on those classes comes from Android.
function stubs() {
    const files = readdirSync(STUBS, {recursive: true}).filter(name => name.endsWith('.class'));
    const javap = run('The stubs cannot be read.', join(process.env.JAVA_HOME, 'bin', 'javap'),
        ['-p', '-s', ...files.map(name => join(STUBS, name))]);
    const expected = new Map();
    let owner, member;
    for (const line of javap.split(/\r?\n/)) {
        let found;
        if ((found = line.match(/^\S.*\b(?:class|interface|enum) ([\w.$]+)/))) {
            expected.set(owner = found[1], new Set());
        } else if (/^  \S/.test(line)) {
            found = line.match(/^  .*?([\w$.]+)(\(.*\))?;$/);
            member = found && (found[2] && found[1] === owner ? '<init>' : found[1]);
        } else if (member && (found = line.match(/^    descriptor: (\S+)/))) {
            expected.get(owner).add(`${member}:${found[1]}`);
        }
    }
    return expected;
}

function declares(app, owner, member) {
    const found = app.get(owner);
    return !!found && (found.declares.has(member) || found.parents.some(parent => declares(app, parent, member)));
}

async function capSolver(method, body) {
    const response = await globalThis.fetch(`${CAPSOLVER}/${method}`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientKey: capKey, ...body}),
    });
    const result = await response.json();
    if (result.errorId || result.errorCode) {
        throw new Error(`CapSolver ${method} failed: ${result.errorDescription || result.errorCode || result.errorId}`);
    }
    return result;
}

// CapSolver's clearance is tied to the IP that solved it, so the proxy must be static or sticky.
async function solveCloudflare(url, html) {
    const {taskId} = await capSolver('createTask', {
        task: {type: 'AntiCloudflareTask', websiteURL: url, proxy, userAgent: USER_AGENT, html},
    });
    for (let attempt = 0; attempt < 60; attempt++) {
        await new Promise(done => setTimeout(done, 3000));
        const result = await capSolver('getTaskResult', {taskId});
        if (result.status === 'ready') return result.solution;
    }
    throw new Error('CapSolver did not finish the Cloudflare challenge in time');
}

// atsu.moe turns away Node's own fetch.
async function download(url) {
    const options = {...BROWSER, ...(proxy ? {proxy} : {})};
    let response = await fetch(url, options);
    if (!response.ok) {
        const html = await response.text();
        const mitigated = response.headers.get('cf-mitigated') ?? 'no cf-mitigated';
        if (response.status !== 403 || !capKey || !proxy) {
            const missing = response.status === 403 && (!capKey || !proxy)
                ? ' (set CAPSOLVER_KEY and a static CAPSOLVER_PROXY to solve it)' : '';
            throw new Error(`${url} answered ${response.status} (${mitigated})${missing}: ${html.slice(0, 300)}`);
        }
        const solution = await solveCloudflare(url, html);
        const cookies = solution.cookies ?? {cf_clearance: solution.token};
        const cookie = Object.entries(cookies).filter(([, value]) => value)
            .map(([name, value]) => `${name}=${value}`).join('; ');
        const headers = {Cookie: cookie, ...(solution.userAgent ? {'User-Agent': solution.userAgent} : {})};
        response = await fetch(url, {...options, headers});
        if (!response.ok) {
            const again = response.headers.get('cf-mitigated') ?? 'no cf-mitigated';
            throw new Error(`${url} answered ${response.status} (${again}) after CapSolver: ${(await response.text()).slice(0, 300)}`);
        }
    }
    return response;
}

async function downloadApk({key, sha256: checksum}, file) {
    const bytes = Buffer.from(await (await download(CDN + key)).arrayBuffer());
    if (sha256(bytes) !== checksum) throw new Error('The downloaded APK does not match its checksum');
    writeFileSync(file, bytes);
}

const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
if (process.argv[2] === '--download') {
    await downloadApk(snapshot.apk, process.argv[3]);
    process.exit();
}

const latest = await (await download(API)).json();
const apk = latest.apks['arm64-v8a'];
if (![latest.versionName, apk.key, apk.sha256].every(value => /^[\w./-]+$/.test(value))) {
    throw new Error('Unexpected release data: ' + JSON.stringify(latest));
}
const source = readFileSync(PATCH, 'utf8');
const literal = version => `"moe.atsu"("${version}")`;
const current = source.match(/"moe\.atsu"\("([^"]+)"\)/)[1];
output('version', latest.versionName);
if (!accept && latest.versionName === current) {
    output('status', 'current');
    process.exit();
}

const work = mkdtempSync(join(tmpdir(), 'atsumaru-'));
const file = join(work, 'atsu.apk');
await downloadApk(apk, file);
writeFileSync(PATCH, source.replace(literal(current), literal(latest.versionName)));

const watched = {};
try {
    const gradle = process.platform === 'win32' ? ['cmd', '/c', '.\\gradlew.bat'] : ['./gradlew'];
    run('The bundle does not build.', gradle[0], [...gradle.slice(1), 'bundle', '--no-daemon', '--console=plain']);
    const bundle = join('build', 'reseam', readdirSync('build/reseam').find(name => name.endsWith('.reseam')));
    const {bundles: [{public_key: key, files}]} = JSON.parse(
        run('The bundle cannot be read.', reseam, ['bundle', 'list', '--json', bundle]).replace(/^[^{]*/, ''));
    const patched = run('The patch does not apply.', reseam,
        ['patch', file, '--bundle', bundle, '--trust', key, '--output', join(work, 'patched.apk')]);
    if (!/applied=1 .*failed=0/.test(patched)) throw new Conflict('The patch did not run:\n\n```text\n' + patched.trim() + '\n```');

    const names = run('The APK cannot be read.', join(process.env.JAVA_HOME, 'bin', 'jar'), ['tf', file]).split(/\r?\n/);
    const targets = Object.keys(snapshot.watched).map(target => target.replace(/[*#].*/, ''));
    const app = await dexdump(extract(file, names.filter(entry => /^classes\d*\.dex$/.test(entry)), join(work, 'app')),
        descriptor => targets.some(target => dotted(descriptor).startsWith(target)));
    const ours = await dexdump(extract(bundle, files.filter(entry => entry.endsWith('.dex')), join(work, 'bundle')), () => true);

    const problems = [];
    const expected = stubs();
    const gone = new Set();
    for (const {members} of ours.values()) {
        for (const line of [...members.values()].flat()) {
            const [, owner, member] = line.match(/(L[^;\s]+;)\.([^:\s]+:\S+)/) ?? [];
            if (expected.get(owner && dotted(owner))?.has(member) && !declares(app, owner, member)) {
                gone.add(`\`${dotted(owner)}.${member}\``);
            }
        }
    }
    if (gone.size) problems.push('The injected code uses these, and Atsumaru no longer has them:\n\n- ' + [...gone].join('\n- '));

    for (const target of Object.keys(snapshot.watched)) watched[target] = fingerprint(app, target);
    const changed = Object.keys(watched).filter(target => watched[target] !== snapshot.watched[target]);
    const lost = changed.filter(target => !watched[target]);
    if (lost.length) problems.push('These no longer exist under the names the patch watches:\n\n- `' + lost.join('`\n- `') + '`');
    if (!accept && changed.length > lost.length) {
        problems.push('The patch replaces, hooks or leans on this code, and it changed:\n\n- `' +
            changed.filter(target => watched[target]).join('`\n- `') + '`');
    }
    if (problems.length) throw new Conflict(problems.join('\n\n'));
} catch (problem) {
    writeFileSync(PATCH, source);
    if (!(problem instanceof Conflict)) throw problem;
    mkdirSync('build', {recursive: true});
    writeFileSync(REPORT, [
        `Atsumaru ${latest.versionName} is out. The patch supports ${current} and could not be moved to it automatically.`,
        problem.message,
        `| Atsumaru | APK | SHA-256 |\n|---|---|---|\n` +
        `| ${current} | ${CDN}${snapshot.apk.key} | \`${snapshot.apk.sha256}\` |\n` +
        `| ${latest.versionName} | ${CDN}${apk.key} | \`${apk.sha256}\` |`,
        `Once the patch works on ${latest.versionName}, run \`node .github/scripts/atsumaru.mjs --accept\`, commit what it changes and tag a release.`,
    ].join('\n\n') + '\n');
    console.error(problem.message);
    output('status', 'conflict');
    process.exit();
}
writeFileSync(SNAPSHOT, JSON.stringify({apk: {key: apk.key, sha256: apk.sha256}, watched}, null, 2) + '\n');
output('status', 'updated');
