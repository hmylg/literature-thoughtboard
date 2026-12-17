import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(
  /^host: (.+)$/m,
)[1];
const universal = 'universal-apple-darwin';
const target =
  process.env.THOUGHTBOARD_BUILD_UNIVERSAL === '1'
    ? universal
    : process.env.TAURI_ENV_TARGET_TRIPLE ||
      process.env.CARGO_BUILD_TARGET ||
      host;
if (!/^[a-z0-9_]+(?:-[a-z0-9_]+){2,}$/.test(target))
  throw Error('Unexpected target triple');
// TAURI_ENV_DEBUG is set to 'true' for debug, and is often omitted in release.
const release =
  process.env.TAURI_ENV_PLATFORM !== undefined &&
  process.env.TAURI_ENV_DEBUG !== 'true';
const profile = release ? 'release' : 'dev';
console.error(`[prepare-mcp] ${target} • ${profile}`);
const output = resolve(root, 'apps/desktop/src-tauri/binaries');
mkdirSync(output, { recursive: true });

function build(triple) {
  // Tauri stages a sidecar next to the desktop binary, sometimes overwriting
  // Cargo's executable. Rebuild this package in the requested profile only.
  // Ask Cargo for its artifact path so custom target directories work too.
  const args =
    triple === host && target !== universal ? [] : ['--target', triple];
  const pkg = ['--locked', '-p', 'thoughtboard-mcp'];
  execFileSync('cargo', ['clean', '--profile', profile, ...pkg, ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  const messages = execFileSync(
    'cargo',
    [
      'build',
      '--profile',
      profile,
      ...pkg,
      ...args,
      '--message-format=json-render-diagnostics',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const artifact = messages
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find(
      (item) =>
        item.reason === 'compiler-artifact' &&
        item.target.name === 'thoughtboard-mcp' &&
        item.executable,
    );
  if (!artifact) throw Error('Cargo did not produce thoughtboard-mcp');
  const suffix = triple.includes('windows') ? '.exe' : '';
  const path = resolve(output, `thoughtboard-mcp-${triple}${suffix}`);
  copyFileSync(artifact.executable, path);
  return path;
}
if (target === universal) {
  const inputs = ['aarch64-apple-darwin', 'x86_64-apple-darwin'].map(build);
  const combined = resolve(output, `thoughtboard-mcp-${universal}`);
  execFileSync('lipo', ['-create', ...inputs, '-output', combined], {
    stdio: 'inherit',
  });
  const archs = execFileSync('lipo', ['-archs', combined], { encoding: 'utf8' })
    .trim()
    .split(/\s+/);
  if (!archs.includes('x86_64') || !archs.includes('arm64'))
    throw Error('Incomplete universal MCP');
} else build(target);
