# Start with a single question

[English overview](../../README.md) · [Downloads](DOWNLOAD.md) · [中文指南](QUICKSTART.md) · [Build and test](RELEASE.md)

Choose **English** on the welcome screen or project home. On a board, choose **… → English**. You can also use **Display settings → Language**. Choose **简体中文** to switch back. Thoughtboard remembers your choice on this device. Your work stays in its original language.

Import the sample after switching to English to follow this guide. You can work offline without setting up an agent.

## Installation

[Choose your Mac or Windows installer](DOWNLOAD.md). Download only from this project’s GitHub Releases page. Export a full `.thoughtpack` backup before upgrading.

**macOS** · Open the DMG, drag Literature Thoughtboard into Applications, eject the disk image, and launch the installed copy. Use Spotlight to find **Literature Thoughtboard** or **文献工作板**. The universal app runs natively on Apple silicon (arm64). It includes an Intel build (x86_64) that still needs a hardware test. The app has an ad hoc signature and lacks Developer ID signing and Apple notarization. If macOS cannot verify the developer, first confirm that you downloaded the app from this project’s GitHub Releases page.

Only if you trust the app and are sure it has not been modified, follow [Apple’s instructions](https://support.apple.com/en-us/102445) for **System Settings → Privacy & Security → Open Anyway**. If macOS reports damage or malware, or you are unsure, stop. Keep system protections enabled. You can also [build from source](../../README.md#run-from-source).

![Mounted macOS image showing the app and Applications shortcut](images/install-macos.png)

**Windows x64** · The installer is unsigned, so Windows may show “Unknown publisher”. If you see “Windows protected your PC”, first confirm that you downloaded the installer from this project’s GitHub Releases page. If you trust the source and Windows offers the option, you can select **More info → Run anyway**. If you’re unsure or the option is missing, stop. Keep Windows protections enabled.

Run `*-windows-x64-setup.exe` to install for your user account. Setup may need an internet connection to install WebView2. Leave the desktop shortcut selected on the final screen. Launch the app from the desktop or Start.

## Try the practice board

![Welcome screen with the practice board on the left and a research sample on the right](images/welcome-en.png)

Choose **Open practice board** to create a separate local project. If you already have a project, click the home icon or use **More → Help → Get started**. The fictional reference is marked “practice” and also appears under **All references**. Agents have no access to the new project by default.

![Practice board with five steps in the sidebar and six editable cards](images/practice-en.png)

1. **Move** card 01 by dragging the six dots in the top right. Click the card and drag a corner handle to resize it.
2. **Edit** card 02. Finish the sentence “I want to find out…”.
3. **Add** a card with **＋ Card** or double-click a blank spot. Click **Find card 03** in the sidebar if you lose your place.
4. **Delete** card 03 with **… → Delete card → Delete**. The link disappears too.
5. **Undo** with the curved left arrow at the top. The card returns with its link and region membership. Choose **Show full board** to explore the chart, citation and links below.

You can collapse the checklist. Choose **Resume practice** to continue or **Help → Start a fresh copy** to try again and keep both versions. Switch languages to start a separate practice project in the other language.

The checklist stays on this device. Exporting the project saves your edited board. You can also open the [English](../../examples/quick_start_en.thoughtpack) or [Chinese](../../examples/quick_start.thoughtpack) practice file as a regular project without the checklist.

## A guided tour

1. Select **Preview sample**. Expand the board names to read without writing. **Import and open** imports a copy. Existing users can find it in **Help → Get started**.
2. On the first board, select the label **Design a control** under the illustrated card to read the reasoning. Short connections may show a dot. Hover or focus to reveal the label.
3. Use ⌘F or Ctrl+F, change the search scope to **This project**, and type **3b**. Choose **Check conditions in Fig. 3b**. Click the source at the foot of the card to see the counterexample on page 17. Select **Go back** to go back.
4. Select the two overlapping regions in turn. Under **Members**, both include **Compare two explanations**. Editing an outline leaves confirmed memberships unchanged.

![Source details after navigating to a second board, captured in Chromium using the real Rust CLI and a disposable SQLite library](images/counterexample-en.png)

Select **New project** for a new project. Use **＋** beside **Library** to add a paper and check its metadata. **Add note** creates a linked note. **＋ Card** creates an independent card. **Manage references** edits citation roles and source notes. Select **Link** to connect two cards or **Region** to group them. **Saved** means the local transaction committed. Keep the window open and compare drafts if a revision conflict appears.

## Shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Find a card | ⌘F | Ctrl+F |
| Save now | ⌘S | Ctrl+S |
| Undo / redo | ⌘Z / ⇧⌘Z | Ctrl+Z / Ctrl+Shift+Z |
| Choose / open a search hit | ↑ ↓ / Return | ↑ ↓ / Enter |
| Request deletion of a selected card | Delete | Delete or Backspace |
| Nudge a focused region and its members | Arrows, Shift for larger steps | Same |
| Close a dialog or exit drawing | Esc | Esc |

Text fields retain their normal editing behavior. Content history spans the local library. Display size and board zoom are independent.

## Backup and recovery

1. Wait for **Saved**. Select **More → Export project** and choose a single project or **Back up all projects and the entire library**.
2. **Include reading position** saves the current board and optional card when available (format 1.1.0). Turn it off for older readers (format 1.0.0).
3. Select **Choose where to save** and choose a new name. Wait for **Export verified**. Use **Open archive folder** to find the saved file. Copy the verified `.thoughtpack` to separate, trusted storage and keep a previous working version.
4. On the other computer, use **Open project file → Choose project file**. Review counts, board names and references. Edit the proposed name if needed. Choose **Restore and open** to create a new copy.
5. Check images, connections, memberships and source notes. Reopen the app before retiring the previous copy. Identical references and images can be shared. Edits made to separate project copies do not merge.

Backups are unencrypted and include original embedded images, including areas hidden by cropping. External PDFs, unsaved drafts, history, display preferences and agent permissions stay local.

## Connecting a local agent

In **More → Connect an agent**, set the sample to **Read only** and select **Save access**. Choose Claude Code, Codex or Antigravity for one-click setup. For other clients, use manual stdio MCP settings. Use **Test local service** to verify the bundled executable, then ask the client to call `tb_list_workspaces`. This is separate from testing the client itself. Revoke access with **No access** and save. A client could send retrieved content to its model provider. Recheck permissions after restoring a copy. Choose **View setup guide** for the [offline instructions](../../apps/desktop/public/guide/en.html) or read the [detailed protocol guide in Chinese](AGENT_GUIDE.md).

For **Antigravity**, choose **One project folder** and enter the folder open in the client. Check the path above **Set up** before clicking it. This writes `.agents/mcp_config.json` in that workspace. **All folders** uses `.gemini/config/mcp_config.json` under your home directory. Keep these files and backups out of Git. Refresh **MCP Servers** or restart Antigravity, open a new conversation and ask it to call `tb_list_workspaces`. If the server was disabled or its tools filtered, those settings are preserved. See [Google’s MCP guide](https://antigravity.google/docs/mcp/).

### Before allowing edits

![Projects start hidden. Read only allows search. Can edit also requires a write-enabled server. A batch commits or rolls back as a whole.](images/thoughtboard-permissions-en.svg)

Set the project to **Can edit** and start the MCP server with `--allow-write`. Editing a shared reference requires edit access to every project that uses it. For a batch, preview `tb_apply_batch` with `dry_run: true`. Check the changes before submitting with a new command ID and current revisions. A successful batch takes one entry in the undo history.

## FAQ

**Where are my backups?** Select **Open archive folder** on the project home or from **More**. It opens the last successful export directory or, initially, the local library’s `存档` folder. If the drive is unavailable, reconnect it or choose another location on the next export. For the active database and images use **Help → Backups and privacy → Open library folder**. Avoid editing these files by hand.

**Is the library empty after changing builds?** Open **Help → Backups and privacy → Show library path**. A launcher or `THOUGHTBOARD_DATA_DIR` may point elsewhere. Export from the old location and restore into the new one. Avoid copying just `data.sqlite` from a running app.

**Where is the default library?** On macOS, check `~/Library/Application Support/org.thoughtboard.LiteratureThoughtboard`. On Windows, check `%LOCALAPPDATA%\thoughtboard\LiteratureThoughtboard\data`. Use the actual in-app path if they differ. Upgrading, reinstalling, or uninstalling keeps your projects, references, and images in the default library. Export a backup before upgrading.

**What if verification fails?** Preserve the original. Check the version, disk space and copy. Preview a fresh copy or return to a previous verified backup. Do not bypass integrity checks.

**Why did I get another project?** Each restore creates a separate project. Keep the copies distinct by giving them meaningful names, dates or version labels.
