'use strict';
// The shell scripts under deploy/, run for real on copies whose fixed paths point into a temp
// folder, with docker (and install, which needs root) replaced by stubs. Defects found in a
// read-through of the deploy files (2026-12-05), each reproduced here first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bin'));
  const stub = (name, body) => fs.writeFileSync(path.join(dir, 'bin', name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  // docker: logs its arguments; fails when they match $DOCKER_FAIL (an extended regex).
  stub('docker', `echo "$*" >> "${dir}/docker.log"\nif [ -n "\${DOCKER_FAIL:-}" ] && [[ "$*" =~ $DOCKER_FAIL ]]; then exit 1; fi`);
  stub('install', 'cp "${@: -2:1}" "${@: -1}"'); // install -m 600 -o root -g root SRC DST
  // A copy of the script with its fixed paths replaced ({ '/opt/reading': '<dir>/opt' }).
  const script = (rel, paths) => {
    let text = read(rel);
    for (const [from, to] of Object.entries(paths)) text = text.split(from).join(to);
    const file = path.join(dir, path.basename(rel));
    fs.writeFileSync(file, text);
    return file;
  };
  const run = (file, args = [], env = {}) => spawnSync('bash', [file, ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, ...env },
  });
  const dockerLog = () => (fs.existsSync(path.join(dir, 'docker.log')) ? fs.readFileSync(path.join(dir, 'docker.log'), 'utf8').trim().split('\n') : []);
  return { dir, stub, script, run, dockerLog };
}

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// The reading server as deploy.sh sees it: /opt/reading is a clone pinned to the first commit;
// the origin has two more (c2: app code only, c3: the Caddyfile too).
function readingServer(t) {
  const sb = sandbox(t);
  const src = path.join(sb.dir, 'src');
  fs.mkdirSync(path.join(src, 'eye-tracker'), { recursive: true });
  git(src, 'init', '-q', '-b', 'main');
  const commit = (files, msg) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(src, 'eye-tracker', f), text);
    git(src, 'add', '-A');
    git(src, 'commit', '-q', '-m', msg);
    return git(src, 'rev-parse', 'HEAD');
  };
  const c1 = commit({ Caddyfile: 'one\n', 'app.js': '1\n' }, 'c1');
  const opt = path.join(sb.dir, 'opt');
  git(sb.dir, 'clone', '-q', src, opt);
  git(opt, 'checkout', '-q', '--detach', c1);
  const c2 = commit({ 'app.js': '2\n' }, 'c2');
  const c3 = commit({ Caddyfile: 'two\n' }, 'c3');
  const app = path.join(opt, 'eye-tracker');
  fs.mkdirSync(path.join(app, 'data'));
  fs.writeFileSync(path.join(app, '.env'), 'SSO_SECRET=x\n');
  const home = path.join(sb.dir, 'home');
  fs.mkdirSync(home);
  const file = sb.script('deploy/new-server/deploy.sh', { '/opt/reading': opt, '/home/ubuntu': home });
  return { ...sb, opt, app, home, file, c1, c2, c3, head: () => git(opt, 'rev-parse', 'HEAD') };
}

test('deploy.sh: a new commit is built and the script waits for the app to be healthy', (t) => {
  const s = readingServer(t);
  const r = s.run(s.file, [s.c2]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.head(), s.c2);
  const up = s.dockerLog().find((l) => l.startsWith('compose up'));
  assert.match(up, /^compose up -d --build --wait --wait-timeout \d+ app$/, 'ps right after `up -d` would still say "starting"');
  assert.ok(!s.dockerLog().some((l) => /caddy/.test(l)), 'the Caddyfile did not change: caddy is left alone');
});

test('deploy.sh: an app that does not become healthy fails the deploy and shows its log', (t) => {
  const s = readingServer(t);
  const r = s.run(s.file, [s.c2], { DOCKER_FAIL: '^compose up' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FAILED/);
  assert.ok(s.dockerLog().some((l) => l.startsWith('compose logs')), 'the log lines are shown');
});

test('deploy.sh: a changed Caddyfile restarts caddy (it reads its config once, from a single-file mount)', (t) => {
  const s = readingServer(t);
  const r = s.run(s.file, [s.c3]);
  assert.equal(r.status, 0, r.stderr);
  const log = s.dockerLog();
  assert.ok(log.includes('compose restart caddy'), log.join(' | '));
  assert.ok(log.indexOf('compose restart caddy') > log.findIndex((l) => l.startsWith('compose up')), 'after the app is up');
});

test('deploy.sh: only a full commit number is deployed (a branch name is the stale copy on the server)', (t) => {
  const s = readingServer(t);
  for (const bad of ['main', s.c2.slice(0, 7), 'origin/main']) {
    const r = s.run(s.file, [bad]);
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /40/);
  }
  assert.equal(s.head(), s.c1);
  assert.deepEqual(s.dockerLog(), [], 'nothing was built');
});

test('deploy.sh: an uploaded pool is checked before it replaces the installed one', (t) => {
  const s = readingServer(t);
  const installed = path.join(s.app, 'data', 'passages.local.json');
  const upload = path.join(s.home, 'passages.local.json');
  fs.writeFileSync(installed, 'GOOD');
  fs.writeFileSync(upload, '{"cut off');
  const bad = s.run(s.file, [], { DOCKER_FAIL: '^run ' });
  assert.equal(bad.status, 3, bad.stderr);
  assert.match(bad.stderr, /STOP/);
  assert.equal(fs.readFileSync(installed, 'utf8'), 'GOOD', 'the pool in use is untouched');
  assert.ok(fs.existsSync(upload), 'the upload is left for a look');
  assert.ok(!s.dockerLog().some((l) => l.startsWith('compose')), 'nothing was rebuilt');
  // The check is the app's own loader, run on the upload in a node container.
  const check = s.dockerLog()[0];
  assert.match(check, /^run --rm /);
  assert.ok(check.includes(`-v ${upload}:/in.json:ro`) && check.includes('PASSAGES_FILE=/in.json') && check.includes("require('./server/passages.js')"), check);

  fs.writeFileSync(upload, 'NEW');
  const ok = s.run(s.file);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.readFileSync(installed, 'utf8'), 'NEW');
  assert.ok(!fs.existsSync(upload));
  assert.match(fs.readFileSync(path.join(s.app, '.env'), 'utf8'), /^PASSAGES_FILE=\/app\/data\/passages\.local\.json$/m);
});

test('the pool check: the loader refuses a cut-off file and a file that is not a passage set', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-'));
  const load = (text) => {
    const file = path.join(dir, 'p.json');
    fs.writeFileSync(file, text);
    return spawnSync(process.execPath, ['-e', "require('./server/passages.js')"], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PASSAGES_FILE: file } });
  };
  try {
    assert.equal(load(read('data/passages.json')).status, 0);
    assert.notEqual(load(read('data/passages.json').slice(0, 500)).status, 0, 'cut off');
    // The academy export under the pool's name: valid JSON, but no passage of ours in it.
    const exported = load(JSON.stringify({ table: 'ebs_passages_simplified', items: [{ id: 1, simplified_content: '글' }], count: 1 }));
    assert.notEqual(exported.status, 0, 'an export is not a pool: the app would start with nothing to read');
    assert.match(exported.stderr, /passages: .*elementary/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('print-sso-secret.sh: reads the one line, runs nothing from .env', (t) => {
  const s = sandbox(t);
  const app = path.join(s.dir, 'opt', 'eye-tracker');
  fs.mkdirSync(app, { recursive: true });
  const secret = 'a'.repeat(64);
  const marker = path.join(s.dir, 'ran');
  const file = s.script('deploy/new-server/print-sso-secret.sh', { '/opt/reading': path.join(s.dir, 'opt') });
  // What docker compose accepts in an env file, a shell does not: a value with spaces, a command.
  for (const line of [`SSO_SECRET='${secret}'`, `SSO_SECRET=${secret}`, `SSO_SECRET="${secret}"`, `export SSO_SECRET=${secret}`]) {
    fs.writeFileSync(path.join(app, '.env'), `ADMIN_PASSWORD=correct horse battery\nNOTE=x;touch ${marker}\nSSO_SECRET=old\n${line}\nPORT=3000\n`);
    const r = s.run(file);
    assert.equal(r.status, 0, `${line}: ${r.stderr}`);
    assert.equal(r.stdout, secret, line);
    assert.ok(!fs.existsSync(marker), 'a line of .env was run as a command');
  }
  fs.writeFileSync(path.join(app, '.env'), 'PORT=3000\n');
  const none = s.run(file);
  assert.notEqual(none.status, 0, 'no secret: an error, not an empty answer');
  assert.equal(none.stdout, '');
});

// The shared nginx server: a failed change must put the config back, never empty it.
function nginxServer(t, rel) {
  const s = sandbox(t);
  const conf = path.join(s.dir, 'default.conf');
  fs.writeFileSync(conf, 'server { server_name app.dahim.kr; }\n');
  fs.writeFileSync(path.join(s.dir, 'reading.nginx.conf'), read('deploy/oracle-shared-nginx/reading.nginx.conf'));
  s.stub('curl', 'printf 000'); // nothing answers
  s.stub('sleep', ':');
  const file = s.script(rel, { '/opt/dahim/nginx/default.conf': conf });
  return { ...s, conf, file };
}

test('apply-nginx-block.sh: a backup path that does not exist stops it before anything is changed', (t) => {
  const s = nginxServer(t, 'deploy/oracle-shared-nginx/apply-nginx-block.sh');
  const before = fs.readFileSync(s.conf, 'utf8');
  for (const env of [{ BAK: path.join(s.dir, 'typo.bak') }, { BAK: path.join(s.dir, 'empty.bak') }]) {
    fs.writeFileSync(path.join(s.dir, 'empty.bak'), '');
    const r = s.run(s.file, [], { ...env, DOCKER_FAIL: 'nginx -t' });
    assert.equal(r.status, 1);
    assert.equal(fs.readFileSync(s.conf, 'utf8'), before, 'the shared config was emptied or changed');
    assert.deepEqual(s.dockerLog(), []);
  }
  // With a real backup, a failed syntax check restores it.
  const bak = path.join(s.dir, 'good.bak');
  fs.writeFileSync(bak, before);
  const r = s.run(s.file, [], { BAK: bak, DOCKER_FAIL: 'nginx -t' });
  assert.equal(r.status, 1);
  assert.equal(fs.readFileSync(s.conf, 'utf8'), before);
});

test('add-sso-location.sh: a rollback is reported as a failure', (t) => {
  const s = nginxServer(t, 'deploy/oracle-shared-nginx/add-sso-location.sh');
  const block = read('deploy/oracle-shared-nginx/reading.nginx.conf').replace(/ {4}# \/sso\?t=[\s\S]*?\n {4}\}\n\n/, '');
  assert.ok(!block.includes('location = /sso'));
  const before = `server { server_name app.dahim.kr; }\n${block}`;
  fs.writeFileSync(s.conf, before);
  const r = s.run(s.file); // nginx restarts, but neither site answers
  assert.match(r.stdout, /FAILED: rolling back/);
  assert.equal(fs.readFileSync(s.conf, 'utf8'), before, 'rolled back');
  assert.equal(r.status, 1);
});

test('cloud-init: one failed DNS lookup does not end the wait for DNS', () => {
  const line = read('deploy/new-server/cloud-init.yaml').split('\n').find((l) => l.includes('dig +short'));
  assert.match(line, /\|\| true\)"\s*$/, 'under `set -e -o pipefail` a dig timeout would end the bootstrap without a FATAL line');
});

// The academy web folder serves any file that does not end in .php as text: a backup named
// admin_header.php.bak_... would show the page's source to anyone who guesses the name.
const hasPhp = spawnSync('php', ['-v']).status === 0;
test('menu scripts: the backup left in the web folder still ends in .php', { skip: hasPhp ? false : 'no local php' }, (t) => {
  const s = sandbox(t);
  const cases = [
    ['add-menu-link.php', 'admin_header.php', "<?php\n$menu = [\n    ['l'=>'리드인 도서 라이브러리','i'=>'fa-book','h'=>'/lib.php'],\n];\n"],
    ['add-student-menu-link.php', '_snav_data.php', "<?php\nreturn [\n    ['i'=>'book', 'l'=>'독해 트레이닝', 'h'=>'/t.php',\n     'nx'=>[['a']]],\n];\n"],
  ];
  for (const [script, name, src] of cases) {
    const target = path.join(s.dir, name);
    fs.writeFileSync(target, src);
    const r = spawnSync('php', [path.join(ROOT, 'deploy/academy-site', script), target], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${script}: ${r.stderr}`);
    assert.match(fs.readFileSync(target, 'utf8'), /reading_go\.php/);
    const left = fs.readdirSync(s.dir).filter((f) => f.startsWith(name) && f !== name);
    assert.equal(left.length, 1, left.join(' '));
    assert.match(left[0], /\.php$/, `${left[0]} would be served as text`);
    assert.equal(fs.readFileSync(path.join(s.dir, left[0]), 'utf8'), src, 'the backup is the original');
    assert.ok(r.stdout.includes(left[0]), 'the restore line names it');
  }
});
