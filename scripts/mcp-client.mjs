import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
export function mcpClient(
  dataDir,
  writable = false,
  executable,
  extraArgs = [],
) {
  return configuredClient(
    executable ??
      resolve(
        `target/debug/thoughtboard-mcp${process.platform === 'win32' ? '.exe' : ''}`,
      ),
    [
      '--data-dir',
      dataDir,
      ...(writable ? ['--allow-write'] : []),
      ...extraArgs,
    ],
  );
}
export function configuredClient(executable, args) {
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  // 'close' follows process termination and closure of stdio handles. Await it
  // before deleting a temporary SQLite directory, especially on Windows.
  const closed = new Promise((resolve) => child.once('close', resolve));
  let closing = false;
  let next = 1,
    stderr = '';
  child.stderr.on('data', (data) => {
    stderr += data;
  });
  const reader = createInterface({ input: child.stdout });
  reader.on('line', (line) => {
    try {
      const value = JSON.parse(line);
      const request = pending.get(value.id);
      if (request) {
        clearTimeout(request.timer);
        pending.delete(value.id);
        if (value.error) request.reject(new Error(JSON.stringify(value.error)));
        else request.resolve(value.result);
      }
    } catch (error) {
      for (const request of pending.values()) request.reject(error);
    }
  });
  child.on('error', (error) => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  });
  child.on('exit', (code) => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(`MCP exited ${code}: ${stderr}`));
    }
    pending.clear();
  });
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (closing || child.exitCode !== null || child.signalCode !== null) {
        reject(new Error('MCP client is closed'));
        return;
      }
      const id = next++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout: ${method} ${stderr}`));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
      );
    });
  return {
    child,
    request,
    async initialize() {
      const result = await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'thoughtboard-acceptance', version: '0.1.0' },
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }) + '\n',
      );
      return result;
    },
    async call(name, args = {}) {
      const result = await request('tools/call', { name, arguments: args });
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    },
    async close() {
      if (!closing) {
        closing = true;
        reader.close();
        child.stdin.end();
        child.kill();
      }
      await closed;
    },
  };
}
