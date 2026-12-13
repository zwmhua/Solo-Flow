import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check-docs.mjs', import.meta.url));
const required = ['README.md', 'WORKFLOW.md', 'MODEL_ROUTING.md', 'ARCHITECTURE.md', 'docs/workbench/data-contract-v0.md'];
const version = '> Solo-Flow 文档版本：**v4.0**';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'solo-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, text = 'document\n') => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
  };
  for (const name of required) put(name);
  put('WORKFLOW.md', version);
  put('instructions/role.md');
  put('templates/.github/ISSUE_TEMPLATE/task.md');
  put('project-skeleton/docs/nodes/example.md');
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  return { root, put, run };
}

function fails(result, ...parts) {
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  for (const part of parts) assert.ok((result.stderr + result.stdout).includes(part), `missing ${part} in output`);
}

test('existing links, references, fenced examples and linked templates', t => {
  const { root, put, run } = fixture(t);
  put('target space.md');
  put('templates/example.md', '[ignored](missing.md)');
  put('project-skeleton/example.md', '[ignored](missing.md)');
  // Both linked examples are now sources too.
  put('templates/missing.md');
  put('project-skeleton/missing.md');
  put('README.md', [
    '[file](target%20space.md?x=1#part) ![image](target%20space.md)',
    '[reference][ok] [shortcut] [https](https://example.invalid) [mail](mailto:a@b)',
    '[protocol](//example.invalid/a) [anchor](#part) `inline [no](missing.md)`',
    '[ok]: target%20space.md', '[shortcut]: /target%20space.md',
    '```js', '[ignored](missing.md)', '```', '~~~markdown', '[ignored](missing.md)', '~~~',
    '[template](templates/example.md) [skeleton](project-skeleton/example.md)',
  ].join('\n'));
  put('docs/workbench/nested.md', '[root](../../README.md)');
  const result = run();
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  for (const dir of ['templates', 'project-skeleton']) {
    rmSync(path.join(root, dir, 'missing.md'));
    fails(run(), dir + '/example.md', 'missing.md');
    put(dir + '/missing.md');
  }
});

for (const name of required) {
  test(`missing required document: ${name}`, t => {
    const { root, run } = fixture(t);
    rmSync(path.join(root, name));
    fails(run(), name);
  });
  test(`empty required document: ${name}`, t => {
    const { put, run } = fixture(t);
    put(name, '  \n');
    fails(run(), name);
  });
}

test('missing docs directory and directory used as required file fail', t => {
  const { root, run } = fixture(t);
  rmSync(path.join(root, 'docs'), { recursive: true });
  fails(run(), 'docs');
  mkdirSync(path.join(root, 'README.md.dir'));
  rmSync(path.join(root, 'README.md'));
  mkdirSync(path.join(root, 'README.md'));
  fails(run(), 'README.md');
});

for (const [name, body, target] of [
  ['README.md', '[bad](missing.md)', 'missing.md'],
  ['docs/workbench/nested.md', '[bad](missing.md)', 'missing.md'],
  ['README.md', '![bad](missing.png)', 'missing.png'],
  ['README.md', '[bad][ref]\n[ref]: missing.md', 'missing.md'],
  ['README.md', '```\n[ignored](x)\n```\n[bad](after.md)', 'after.md'],
  ['WORKFLOW.md', '[template](templates/missing.md)', 'templates/missing.md'],
  ['README.md', '[bad](../outside.md)', '../outside.md'],
  ['README.md', '[bad](%2e%2e/outside.md)', '%2e%2e/outside.md'],
  ['README.md', '[bad](%ZZ)', '%ZZ'],
]) {
  test(`reject ${name}: ${target}`, t => {
    const { put, run } = fixture(t);
    put(name, name === 'WORKFLOW.md' ? version + '\n' + body : body);
    fails(run(), name, target);
  });
}

test('unreadable document is reported as failure', t => {
  const { root, run } = fixture(t);
  rmSync(path.join(root, 'docs/workbench/data-contract-v0.md'));
  mkdirSync(path.join(root, 'docs/workbench/data-contract-v0.md'));
  fails(run(), 'docs/workbench/data-contract-v0.md');
});

test('document read permission failure is reported', t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('permission semantics unavailable');
  const { root, run } = fixture(t);
  const file = path.join(root, 'docs/workbench/data-contract-v0.md');
  const mode = statSync(file).mode & 0o777;
  try {
    chmodSync(file, 0);
    fails(run(), 'docs/workbench/data-contract-v0.md', 'EACCES');
  } finally {
    chmodSync(file, mode);
  }
});

test('symlink outside repository is rejected when symlinks are available', t => {
  const { root, put, run } = fixture(t);
  try { symlinkSync(tmpdir(), path.join(root, 'outside'), 'dir'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip(`symlink unavailable: ${error.code}`);
    throw error;
  }
  put('README.md', '[outside](outside)');
  fails(run(), 'README.md', 'outside');
});

for (const [source, target] of [
  ['ARCHITECTURE.md', 'README.md'],
  ['instructions/role.md', '../README.md'],
  ['templates/.github/ISSUE_TEMPLATE/task.md', '../../../README.md'],
  ['project-skeleton/docs/nodes/example.md', '../../../README.md'],
]) {
  test(`scan relative links exactly once in ${source}`, t => {
    const { put, run } = fixture(t);
    put(source, `[valid](${target})\n` + '`[example](missing.md)`');
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Checked 8 documents and 1 local targets\./);
  });
  test(`locate broken link in ${source}`, t => {
    const { put, run } = fixture(t);
    put(source, '~~~\n[ignored](example.md)\n~~~\n[bad](missing.md)');
    fails(run(), source + ':4:', 'missing.md');
  });
}

test('architecture must be a readable file', t => {
  const { root, run } = fixture(t);
  const file = path.join(root, 'ARCHITECTURE.md');
  rmSync(file);
  mkdirSync(file);
  fails(run(), 'ARCHITECTURE.md', 'not a file');
});

test('a missing source tree cannot silently pass', t => {
  const { root, run } = fixture(t);
  rmSync(path.join(root, 'instructions'), { recursive: true });
  fails(run(), 'instructions', 'ENOENT');
});

for (const [target, reason] of [
  ['../../outside.md', 'path escapes repository'],
  ['%2e%2e/%2e%2e/outside.md', 'path escapes repository'],
  ['%00', 'invalid path'], ['%5Coutside', 'invalid path'], ['%ZZ', 'URI malformed'],
]) {
  test(`reject abnormal path in instructions: ${target}`, t => {
    const { put, run } = fixture(t);
    put('instructions/role.md', `[bad](${target})`);
    fails(run(), 'instructions/role.md', target, reason);
  });
}

test('reject a linked source tree', t => {
  const { root, run } = fixture(t);
  const alias = path.join(root, 'instructions');
  rmSync(alias, { recursive: true });
  symlinkSync(path.join(root, 'docs'), alias, 'junction');
  fails(run(), 'instructions', 'symlink directory');
});

test('reject an escaping link target in instructions', t => {
  const { root, put, run } = fixture(t);
  put('instructions/role.md', '[outside](../outside)');
  symlinkSync(tmpdir(), path.join(root, 'outside'), 'junction');
  fails(run(), 'instructions/role.md', '../outside', 'symlink escapes repository');
});

const comment = '<!-- Solo-Flow 文档版本：v3.1 -->';

for (const [source, declaration] of [
  ['templates/.github/ISSUE_TEMPLATE/task.md', comment],
  ['instructions/role.md', '> Solo-Flow 文档版本：**v3.1**'],
]) {
  test(`report first-line conflicts with or without a UTF-8 BOM in ${source}`, t => {
    const { put, run } = fixture(t);
    for (const prefix of ['', '\uFEFF']) {
      put(source, prefix + declaration);
      fails(run(), source + ':1:', 'v3.1', 'expected v4.0');
    }
  });
}

test('accept matching first-line versions with a UTF-8 BOM', t => {
  const { put, run } = fixture(t);
  put('WORKFLOW.md', '\uFEFF' + version);
  put('templates/.github/pull_request_template.md', '\uFEFF<!-- Solo-Flow 文档版本：v4.0 -->');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

test('ignore fenced examples after a UTF-8 BOM and preserve subsequent line numbers', t => {
  const { put, run } = fixture(t);
  const source = 'docs/example.md';
  const example = ['\uFEFF~~~md', comment, '[example](missing.md)', '~~~'].join('\n');
  put(source, example);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  put(source, example + '\n[broken](gone.md)');
  fails(run(), source + ':5:', 'gone.md');
});

for (const [source, declaration] of [
  ['README.md', '> Solo-Flow 文档版本：**v3.1**'],
  ['templates/.github/ISSUE_TEMPLATE/task.md', comment],
  ['project-skeleton/STATUS.md', comment],
  ['docs/acceptance-automation.md', '# 历史\n' + comment],
  ['instructions/role.md', version + '\n' + comment],
]) {
  test(`report expected and actual versions in ${source}`, t => {
    const { put, run } = fixture(t);
    put(source, declaration);
    fails(run(), source, 'expected v4.0', 'v3.1');
  });
}

for (const [body, reason] of [
  ['# v4.0\n`' + version + '`', 'missing'],
  [version + '\n' + version, 'duplicate'],
  [version + '\n' + comment, 'duplicate'],
  ['> Solo-Flow 文档版本：**v4.0** 或 v3.1', 'invalid'],
]) {
  test(`reject ${reason} workflow declaration: ${body.split('\n').at(-1)}`, t => {
    const { put, run } = fixture(t);
    put('WORKFLOW.md', body);
    fails(run(), 'WORKFLOW.md', reason);
  });
}

test('reject ambiguous or repeated non-workflow declarations', t => {
  const { put, run } = fixture(t);
  put('README.md', version + '\n' + version);
  fails(run(), 'README.md', 'duplicate');
  put('README.md', '<!-- Solo-Flow 文档版本：v4.0 / v5.0 -->');
  fails(run(), 'README.md', 'invalid');
});

test('derive the version from WORKFLOW, including patch releases', t => {
  const { put, run } = fixture(t);
  put('WORKFLOW.md', '> Solo-Flow 文档版本：**v6.2.1**');
  put('templates/new.md', '<!-- Solo-Flow 文档版本：v6.2.1 -->');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  put('README.md', version);
  fails(run(), 'README.md', 'expected v6.2.1', 'v4.0');
});

for (const [source, title] of [
  ['docs/solo-flow-v5-pilot.md', '# Solo-Flow v5.0 试点规范（未启用）'],
  ['docs/acceptance-automation.md', '# 历史回顾 v3.1'],
]) {
  test(`ignore version examples but check links in ${source}`, t => {
    const { put, run } = fixture(t);
    const body = [
      title, '> 迁移前的 v3.1 规则，默认 v4.0，GPT-5.4', '[历史 v2.4](../README.md)',
      '`' + comment + '`', '```md', comment, '```', '~~~', '> Solo-Flow 文档版本：**v9.9**', '~~~',
    ].join('\n');
    put(source, body);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    put(source, body + '\n[broken](gone.md)');
    fails(run(), source, 'gone.md');
  });
}
