# Building and verifying a candidate

[中文首页](../../README.zh-CN.md) · [English overview](../../README.md) · [Contribution guide](../../CONTRIBUTING.md) · [Workflow](../../.github/workflows/ci.yml)

本页列出从干净源码到可安装候选包的步骤。运行成功以本次提交的日志为准。脚本不会创建远程仓库、发布 Release 或为用户配置智能体。Windows 实机、WebView2 和托管工作流需要分别核对。

## Environment

Use Git, Node.js 24 (CI uses 24.22.3), pnpm 11.25.0, Python 3.11 or newer and rustup. `rust-toolchain.toml` selects Rust 1.99.1 with rustfmt and Clippy. Use a fresh directory and the frozen lockfiles. Network access is needed to populate tool, package and browser caches.

- On macOS, install Xcode Command Line Tools and both Rust targets for universal packaging.
- On Windows x64, use Visual Studio Build Tools with desktop C++, the Windows SDK, WebView2 and the native `x86_64-pc-windows-msvc` Rust host. Use a short writable checkout path. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
- Commands below use `python3`. Use `python` on Windows if that is the command for Python 3.11+. Keep the default Cargo target directory during tests. Local scripts expect the CLI and MCP executables in `target/debug`.

```sh
rustup toolchain install 1.99.1 --profile minimal --component rustfmt,clippy
pnpm install --frozen-lockfile
```

macOS only

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

## Local checks

Run from the repository root. `pnpm prepare:agent` builds the local companion executable needed by Tauri. The tests use disposable SQLite libraries. The second release check inspects the actual Vite output, including files copied from the public directory.

```sh
python3 scripts/release.py
python3 -m unittest discover -s tests/release -v
python3 scripts/licenses.py --sources
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
python3 scripts/release.py --frontend
pnpm prepare:agent
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --locked -p thoughtboard-cli -p thoughtboard-mcp
pnpm test:mcp
pnpm test:reading
python3 scripts/demo.py
python3 scripts/demo.py --load
python3 scripts/demo.py --graph
pnpm exec playwright install chromium
pnpm exec playwright test --browser=chromium
```

On macOS also run `pnpm exec playwright install webkit`, `pnpm exec playwright test --browser=webkit` and `pnpm test:webkit`. The last command repeats the autosave regression ten times. Port 1420 must be free for each suite. The browser tests route requests to the Rust CLI. The installed WebView is checked separately.

On Mac the `@windows-wheel` case simulates the Windows platform reported by the browser and uses real browser wheel events. On Windows it uses the native platform settings. Check a physical touchpad on Windows before drawing conclusions about hardware sensitivity.

### Performance fixtures

The two larger suites are opt-in locally. On macOS use the following after generating the fixtures.

```sh
export THOUGHTBOARD_READING_FIXTURE=.build/fixtures/reading-200.thoughtpack
export THOUGHTBOARD_GRAPH_FIXTURE=.build/fixtures/graph-200.thoughtpack
pnpm exec playwright test --browser=chromium reading-load.spec.ts graph-load.spec.ts
```

Windows PowerShell

```powershell
$env:THOUGHTBOARD_READING_FIXTURE = '.build/fixtures/reading-200.thoughtpack'
$env:THOUGHTBOARD_GRAPH_FIXTURE = '.build/fixtures/graph-200.thoughtpack'
pnpm exec playwright test --browser=chromium reading-load.spec.ts graph-load.spec.ts
```

The graph test uses 100 fictional references, 200 illustrated cards, 100 connections, 30 regions and 120 membership rows. It records opening, zooming, dragging, editing and persisted results. Timings include automation and debug CLI overhead. The reading suite also exercises multiple projects. Neither fixture belongs in Git.

### Transfer test

The workflow generates a fresh fictional card on a second board, sends its project from macOS to Windows, restores and re-exports it, then reopens the returned file on macOS. Each step verifies the synthetic contents. To reproduce with two build hosts, run the matching command from the source root on each host and copy only the generated file between them. Use new destinations.

```sh
# First macOS checkout
node scripts/verify-reading.mjs --write-fixture to-windows.thoughtpack
python3 scripts/release.py --transfer to-windows.thoughtpack
# Windows checkout
python scripts/release.py --transfer to-windows.thoughtpack
node scripts/verify-reading.mjs --from to-windows.thoughtpack --write-return to-macos.thoughtpack
python scripts/release.py --transfer to-macos.thoughtpack
# Original macOS checkout
python3 scripts/release.py --transfer to-macos.thoughtpack
node scripts/verify-reading.mjs --from to-macos.thoughtpack
```

## Package a desktop app

Complete the local checks first. Each invocation requires an unused destination. The packaging script checks versions, the reviewed file set, dependencies, compiled frontend, executable names and local path leakage.

```sh
python3 scripts/package.py --output distribution
```

| Host | Output and scope |
| --- | --- |
| macOS | A universal DMG. The script checks arm64 and x86_64, applies ad hoc signatures, verifies and mounts the image, copies the app into a temporary folder, ejects the volume, then tests the installed copy. The check requires both localized names, `LSRequiresNativeExecution` and the native host architecture. |
| Windows x64 | An unsigned current-user NSIS setup. A local build never silently installs or removes the app. On a disposable hosted runner, `--windows-ci-install` installs before the default library exists and runs the WebView2 and application probes in isolation. It then creates a fictional default library, uninstalls, installs again with the existing library, reinstalls the same version and uninstalls. It checks installed executables, both shortcut targets, cleanup and preservation of the library and original image. Test cross-version upgrades separately. |

For an installed candidate, `thoughtboard-desktop --check-install` opens a temporary library, restores the embedded sample, reopens it, verifies a backup and its export directory, checks both practice projects and tests the bundled MCP process. `--check-window` launches a temporary WebView and waits for the rendered board, references, image and save state, then switches from Chinese to English and back and opens the practice board from Help. On macOS the executables are under `Contents/MacOS`. On Windows use the installation directory and the `.exe` suffix. Probes use synthetic data, and failure returns a nonzero exit code. Neither probe tests a real model account.

### Manual acceptance before release

1. Require successful native checks for the same commit. Keep cross-compilation, translation layers and native execution distinct. Inspect installers on a clean account, including a path with spaces and non-ASCII characters.
2. Verify checksums and signature or notarization status. Test first launch, upgrade and uninstall with a disposable library. Restart after an edit and confirm the previous library, original image, history and grants are intact. Verify both samples at normal and high display scaling. Move card 01, edit 02, add a card, delete 03 and undo. Confirm its link and membership return. Reopen the project and check progress.
3. Check a real Windows WebView2 and macOS WebView. Test a mouse wheel, trackpad, shortcut conflicts, input method, immediate typing after autosave, window close and clipboard images. Verify actual agent clients separately when available.
4. Test one project and a full-library backup on separate storage. Compare images, source notes, connections, memberships and reading positions after restore. Confirm new grants are disabled. Verify old-format export with the resume option off.
5. Keep each binary with its matching `SHA256SUMS` and `MPL-SOURCES.zip`. Record signer status and outstanding issues. Downloaded artifacts can be blocked by OS policy. Packaging alone does not imply signing, notarization or publication.

## License inventory

`scripts/licenses.py` compares project metadata, crates and npm lockfiles, installed declarations, reviewed optional platform entries, supplemental notices and the WebView2 loader. It checks the generated inventory and notice text byte for byte. `--sources` collects locked, unmodified MPL crate archives and their notices under `.build/legal`.

Review each new license, upstream file and checksum before using `--refresh`. Only `--refresh --lookup` asks the npm registry for missing platform-specific declarations. The ordinary check uses the reviewed ledger for missing optional bindings and verifies them when installed. A new declaration or unsupported lockfile format stops the build. Review licensing separately before redistribution. This check does not certify legal compliance or scan for security advisories.

## Prepare a source-only tree

```sh
python3 scripts/release.py --pack outgoing
```

This creates `outgoing/literature-thoughtboard`, a source ZIP and a checksum file. The folder includes hidden project files and omits Git history. Build from that folder to verify portability. Do not publish an entire development workspace.

In a Git checkout, inspect `git status --short`, `git diff --cached --check` and `python3 scripts/release.py --staged` before committing. The staged check reads blobs from Git. The approved asset hashes, exact source list and synthetic archive checks complement manual review. They cannot determine whether ordinary text or a screenshot discloses private information.

The workflow retains installer candidates and checksums for review for 14 days and the two synthetic exchange files for one day. It has read-only repository permissions and no release-publishing step.

## Enable installer downloads

Both READMEs have a download banner linking to installation instructions and a row of direct installer links. After publishing a tested release, verify the attached filenames, final signatures, and combined `SHA256SUMS`. Update the platform test notes in both READMEs, the guides and `scripts/downloads.py` to match the reviewed binaries. Keep the existing download links live until the replacement files are public.

Set `REPOSITORY` to the public owner and repository separated by a slash. Run these commands in the checkout for that version. To make only the Mac package available, use `--platform macos` in both commands.

```sh
python3 scripts/downloads.py --repo "$REPOSITORY" --platform macos windows
python3 scripts/downloads.py --repo "$REPOSITORY" --platform macos windows --write
python3 -m unittest discover -s tests/release -v
```

The first command previews both pages and the direct links. The second writes the [English](DOWNLOAD.md) and [Chinese](DOWNLOAD.zh-CN.md) pages and replaces only the row between the download markers in each README. The script reads the [public release by version tag](https://docs.github.com/en/rest/releases/releases#get-a-release-by-tag-name), checks asset names, upload state, size and download URLs, and rejects drafts or missing files. It uses the release’s pre-release flag and checks the checksum file as a maintainer asset. It performs no uploads, commits or publication. Review the diff and test both Mac links, the Windows link and the release page before committing the changes.

## Publishing the next version

1. Work in the existing public Git checkout. Start from the latest reviewed branch, preserve contributor changes and review additions, edits and deletions. Include dotfiles such as `.github`. Keep research material and development backups outside the checkout.
2. Update the version in `Cargo.toml`, `Cargo.lock`, both `package.json` files, `apps/desktop/src-tauri/tauri.conf.json` and the documentation. Update `CHANGELOG.md`. Rebuild the CLI and regenerate the Chinese and English versions of both bundled projects with `python3 scripts/demo.py --write`. Check the new reading and graph fixture hashes and review the dependency inventory, source list and asset hashes. Run the checks against the exact staged files.
3. Push the reviewed commits to the same repository. Check the macOS, Windows and archive transfer jobs for that commit. Download and test the installers before the artifacts expire.
4. Create a fresh version tag on that exact commit, for example `v0.1.5` after `v0.1.4`. Prepare a [draft release](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository). Attach the verified DMG, Windows setup, matching dependency sources and checksums. If source archives differ, give them distinct platform names. Recalculate one combined `SHA256SUMS` against the final signed files and filenames. Verify any signatures and state their status.
5. Include changes, system requirements, known limitations and backup instructions. Use a prerelease for candidates. Keep previous releases intact and issue a new patch version for fixes. Users currently download and install updates manually. They should export a verified full backup before replacing the app.
