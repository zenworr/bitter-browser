import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

// Run the installed Pi CLI offline. Neither a real profile nor a model key is needed.
for (const [mode, flags] of [
  ['direct', []],
  ['nested', ['--tools', '+codemode']],
  ['excluded', ['--tools', '+codemode', '--exclude-tools', 'browser']],
  ['excluded', ['--no-tools']],
]) {
  test(`Pi: ${mode} ${flags.join(' ')}`, async (t) => {
    const cwd = mkdtempSync(resolve(tmpdir(), 'bb-'));
    const path = `${cwd}/socket`;
    const requests = [];
    const server = createServer((socket) => {
      let body = '';
      socket.on('data', (chunk) => {
        body += chunk;
        if (!body.includes('\n')) return;
        const args = JSON.parse(body);
        requests.push(args);
        const data = {
          'Runtime.evaluate': { result: { type: 'string', value: 'PRIVATE' } },
          'Page.captureScreenshot': { data: '/9j/2Q==' },
          'Accessibility.getFullAXTree': { nodes: Array(5000).fill({ role: 'cell', name: 'intermediate' }) },
          'tabs.create': { id: 42 },
        }[args.method];
        socket.end(JSON.stringify({ data }) + '\n');
      });
    });
    t.after(() => {
      server.close();
      rmSync(cwd, { recursive: true, force: true });
    });
    server.listen(path);
    await once(server, 'listening');
    const offline = ['--offline', '--no-session', '--no-mcp', '-ns', '-np', '-nc'];
    const args = [
      ...offline,
      '-e',
      resolve(import.meta.dirname, '../pi.ts'),
      '-e',
      resolve(import.meta.dirname, 'faux.ts'),
      ...flags,
      '--provider',
      'faux',
      '--model',
      'faux-1',
      '-p',
      'fixture',
    ];
    const run = promisify(execFile)('pi', args, {
      cwd,
      timeout: 20000,
      env: {
        HOME: cwd,
        TMPDIR: cwd,
        PI_CODING_AGENT_DIR: `${cwd}/agent`,
        PI_OFFLINE: '1',
        SCENARIO: mode,
        PATH: process.env.PATH,
        XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? `${homedir()}/.local/share`,
        BITTER_BROWSER_SOCKET: path,
      },
    });
    run.child.stdin.end();
    await run;
    const messages = JSON.parse(readFileSync(`${cwd}/messages.json`));
    const { toolsAdded = [], sections } = messages[0];
    assert.equal(
      toolsAdded.some((tool) => tool.name === 'browser'),
      mode === 'direct',
    );
    assert.equal(/\bbrowser\b/.test(sections.codemode), mode === 'nested');
    const results = messages.filter((m) => m.role === 'toolResult');
    assert(!results.some((r) => r.isError), JSON.stringify(results));
    assert.equal(requests.length, { direct: 3, nested: 4, excluded: 0 }[mode]);
    if (mode === 'excluded') return;
    assert.equal(JSON.stringify(messages).includes('PRIVATE'), mode === 'direct');
    assert(results.flatMap((r) => r.content).some((b) => b.type === 'image' && b.data === '/9j/2Q=='));
    assert.equal(requests[0].params.returnByValue, true);
    assert(!JSON.stringify(messages).includes('intermediate'));
    if (mode === 'nested') {
      assert.deepEqual(requests[2].params, [{ active: false }]);
      assert.match(results[0].content.at(-1).text, /true,7,5000,42/);
    } else {
      const file = JSON.parse(readFileSync(`${cwd}/file.json`));
      assert.equal(file.count, 5000);
      assert(!existsSync(file.path));
    }
  });
}
