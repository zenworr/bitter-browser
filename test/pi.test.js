import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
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
    let connections = 0;
    const event = (target) => ({ ...target, method: 'Runtime.executionContextsCleared', params: {} });
    const server = createServer((socket) => {
      connections++;
      const line = (message) => JSON.stringify(message) + '\n';
      const reply = (id, result, ...events) => socket.write([{ id, result }, ...events].map(line).join(''));
      let evaluation, late;
      createInterface({ input: socket }).on('line', (text) => {
        const args = JSON.parse(text);
        requests.push(args);
        const { id, method, params } = args;
        switch (method) {
          case 'Runtime.evaluate': {
            const result = { result: { type: 'string', value: 'PRIVATE' } };
            if (mode === 'nested') evaluation = () => reply(id, result);
            else reply(id, result);
            break;
          }
          case 'Accessibility.getFullAXTree':
            reply(id, { nodes: Array(5000).fill({ role: 'cell', name: 'intermediate' }) });
            evaluation?.(); // Complete the two concurrent calls in reverse order.
            break;
          case 'tabs.get':
            if (params[0] === 404) socket.write(line({ id, error: { message: 'No such tab' } }));
            else if (mode === 'nested') late = () => reply(id, { id: 7 });
            else reply(id, { id: 7 });
            break;
          case 'tabs.create':
            late(); // The timed-out reply arrives while another call is pending.
            reply(id, { id: 42 });
            break;
          case 'debugger.events': {
            const target = args.tabId ? { tabId: args.tabId } : { targetId: args.targetId };
            reply(id, target, event(target));
            break;
          }
          case 'Page.captureScreenshot':
            reply(id, { data: '/9j/2Q==' }, ...(mode === 'direct' ? [event({ tabId: 7 })] : []));
            // Subscription loss must remain visible even if the next command succeeds.
            if (mode === 'direct') socket.end();
            break;
          default:
            socket.write(line({ id, error: { message: 'Unexpected ' + method } }));
        }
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
    assert.equal(connections, { direct: 2, nested: 1, excluded: 0 }[mode]);
    assert.equal(requests.length, { direct: 7, nested: 6, excluded: 0 }[mode]);
    assert.equal(new Set(requests.map((r) => r.id)).size, requests.length);
    assert(requests.every((r) => Number.isInteger(r.id) && !('file' in r) && !('timeoutMs' in r)));
    if (mode === 'excluded') return;
    assert.equal(JSON.stringify(messages).includes('PRIVATE'), mode === 'direct');
    assert(results.flatMap((r) => r.content).some((b) => b.type === 'image' && b.data === '/9j/2Q=='));
    assert.equal(requests[0].params.returnByValue, true);
    assert(!JSON.stringify(messages).includes('intermediate'));
    if (mode === 'nested') {
      assert.deepEqual(requests[3].params, [{ active: false }]);
      assert.match(results[0].content.at(-1).text, /true,7,5000,42.*time.*out.*No such tab/i);
    } else {
      const schema = JSON.parse(results[0].content[0].text);
      assert.equal(schema.socket, path);
      for (const [file, domain] of [
        [schema.browser, 'Page'],
        [schema.javascript, 'Runtime'],
      ]) {
        assert(JSON.parse(readFileSync(file)).domains.some((d) => d.domain === domain));
      }
      assert.match(readFileSync(schema.extensions, 'utf8'), /namespace tabs/);
      const files = JSON.parse(readFileSync(`${cwd}/files.json`));
      const [tree, tab, first, second] = results.slice(2, 6).map((r) => JSON.parse(r.content[0].text).path);
      assert.equal(JSON.parse(files[tree]).nodes.length, 5000);
      assert.deepEqual(JSON.parse(files[tab]), { id: 7 });
      assert.equal(first, second);
      const events = files[first]
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.deepEqual(events, [
        event({ tabId: 7 }),
        event({ targetId: 'worker' }),
        event({ tabId: 7 }),
        { method: 'debugger.onDisconnect' },
      ]);
      for (const file of Object.keys(files)) assert(!existsSync(file), file);
    }
  });
}
