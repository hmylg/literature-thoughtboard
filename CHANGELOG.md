# Changelog

## [0.1.5](https://github.com/hmylg/literature-thoughtboard/releases/tag/v0.1.5) · Release · 2026-12-17

- Fix an intermittent startup failure when the desktop app and local agents open the same new library at once. The fix retries only the initial switch to SQLite write-ahead logging. Existing data and archive formats are unchanged.
- Check that three simultaneous first opens share the same library ID and leave the database intact.

## [0.1.4](https://github.com/hmylg/literature-thoughtboard/releases/tag/v0.1.4) · Pre-release · 2026-12-17

First public pre-release for macOS (Apple silicon and Intel) and Windows x64. [Download and install](docs/public/DOWNLOAD.md) · [下载与安装](docs/public/DOWNLOAD.zh-CN.md)

- Keep each board's zoom and reading position when switching boards immediately after returning from project home.
- Open a hands-on practice board from Welcome, project home or Help. Six editable cards demonstrate moving, resizing, writing, adding, deleting, undoing, citing, linking and grouping.
- Track five saved actions in the sidebar. Resume a practice project or make a fresh copy without replacing earlier work. Use separate English and Chinese boards.
- Verify both embedded practice projects during installation checks. Open the board from Help in the packaged WebView test.
- Clarify Windows upgrade, reinstall and removal options in English and Simplified Chinese. Test setup with and without an existing library on the hosted Windows runner.
- Fix Windows release checks for the macOS-only file watcher and Git exclude paths. Use the selected Python interpreter in archive tests.

## 0.1.3 · Earlier candidate

- Switch between Simplified Chinese and English from the home screen, the board or display settings. The preference stays on the device. Existing projects, citations and history keep their original text.
- Preview and import the fictional sample in either language. Follow the English offline setup guide and the illustrated walkthrough.
- Find one installed Mac app under both 文献工作板 and Literature Thoughtboard. Require native execution on Apple silicon and keep the Intel slice for Intel Macs.
- Verify the installed architecture on macOS and switch languages in the installed window test. Both archive formats and the SQLite schema remain compatible with the previous candidate.

## 0.1.2 · Earlier candidate

- Open the most recent export folder from the project home, the board or the export dialog. Until the first export, use the local library’s 存档 folder. A disconnected destination can be replaced by choosing a new location on the next export.
- Open the active local library separately from **使用帮助 → 备份与隐私**. Project files never include the local folder preference.
- Verify archive location handling in the installation probe. Check the Windows desktop and Start menu shortcuts during install, reinstall and removal on hosted Windows runners.

## 0.1.1 · Earlier candidate

- Add Antigravity to the agent dialog and the MCP setup command. Preview the target file, configure one workspace or all folders, and keep existing tool restrictions. Changing clients returns to workspace scope.
- Start from an empty library, preview an embedded fictional project and import an editable copy. The offline Help dialog explains shortcuts, backups, the actual library path and licensing.
- Follow a connection to its reasoning and search for a citation on a second board. The sample uses all four built-in citation roles.
- Keep the intended board when redoing a multi-board import into an empty library. Protect new typing immediately after autosave and preserve genuine revision conflicts.
- Refine canvas zoom, focus, region adjustments, high-DPI dialogs and nested keyboard handling. Bundle only the path geometry part of Paper.js.
- Keep both project formats readable. A saved reading position selects 1.1.0. A project without one uses 1.0.0. The SQLite schema remains at v6.
- Package the MCP executable and notices with the desktop. Add a universal macOS DMG builder, Windows x64 NSIS checks, an isolated WebView probe, a two-way project transfer workflow, release privacy checks and a locked license inventory.
- Add bilingual setup, recovery and contribution instructions. The project uses MIT with collective attribution. Dependency licenses are separate.

### Validation status

This entry describes source changes. Native Windows acceptance and a successful hosted workflow must be confirmed for the actual revision before release. The macOS build has no Developer ID signature or notarization. The Windows installer has no publisher signature.

## 0.1.0 · Development baseline

Local SQLite library, project collections, illustrated cards, annotated connections, semantic regions, cross-project copy, persistent history, authorized stdio MCP access and verified project archives. Later development builds added optional reading positions. For an older reader, export without a reading position.
