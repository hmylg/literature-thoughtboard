# Contributing to Literature Thoughtboard

We welcome reports and patches in English or Chinese. Start with a reproducible example, the user-visible behavior you want, and the smallest change that covers it. Work in a branch based on `main`.

## Use an isolated library

Install the [toolchain and operating system prerequisites](docs/public/RELEASE.md). In a fresh checkout run `pnpm install --frozen-lockfile`. Keep development data separate from your working library.

macOS, in a terminal opened at the repository root

```sh
THOUGHTBOARD_DATA_DIR="$PWD/.local-data/dev" pnpm desktop
```

Windows, in a PowerShell session at the repository root

```powershell
$env:THOUGHTBOARD_DATA_DIR = Join-Path (Get-Location) '.local-data\dev'
pnpm desktop
```

Preview the [fictional sample](examples/demo_workspace.thoughtpack) from the welcome screen. Leave agent access off unless testing it. In tests, direct both data and client setup to disposable directories. Never run setup against personal client configuration.

## Preserve these behaviors

- Use the Rust core for persistent changes from the desktop, CLI and MCP. The saved indicator follows a committed transaction. Reject stale revisions and preserve local drafts.
- Keep the bibliography global, collections project-specific and citations independent. Region membership is explicit. Copies get new IDs.
- Add migrations for schema changes and test upgraded undo and redo history. Keep project archives portable, verified and recoverable as new copies.
- Limit agent actions to authorized scopes. Test both successful operation and revocation. Never assume a stable reference conveys permission.
- Provide a regression test and a short description of what the user will notice. Record platforms and tests actually run, with any gaps.

## Check the change

Follow the [verification sequence](docs/public/RELEASE.md#local-checks). Run focused tests while developing and the relevant full suite before review. Update both READMEs and the changelog when behavior changes.

The public source set uses a restrictive `.gitignore` and an independent sorted list in `scripts/release-files.json`. For a new source file, review the contents and explicitly add its path to the list. Review image metadata and all visible pixels before changing a binary or SVG digest. Keep private data outside this tree. Do not generate the list from an unreviewed working directory.

```sh
python3 scripts/release.py
git status --short
git diff --cached --check
python3 scripts/release.py --staged
```

On Windows, use `python` for Python 3.11 or newer. The last command reads the complete Git index, including the staged portions of partially staged files. Stage only the reviewed files before running it. A new Git repository created from a ZIP on Windows may need `git update-index --chmod=+x .githooks/pre-commit` after staging. Existing clones retain the hook's executable bit.

The optional local hook can be enabled for this checkout with `git config --local core.hooksPath .githooks`. Check any existing hooks first. The scanner has limits, especially for free-form notes, images, repository history and Git author information. Review these separately. Report sensitive issues through [the security process](SECURITY.md).

Contribute only material you can distribute under the [project license](LICENSE). Identify third-party sources and licenses separately. Avoid mixing unrelated reformatting or dependency changes into a fix.
