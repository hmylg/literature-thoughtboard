# Literature Thoughtboard

**English** · [简体中文](README.zh-CN.md) · **[Download](docs/public/DOWNLOAD.md)** · [Quick start](docs/public/GUIDE.en.md) · [Connect an agent](docs/public/GUIDE.en.md#connecting-a-local-agent)

**Your thoughts. Your data. Your AI.**

[![Download Literature Thoughtboard for Mac or Windows and see installation instructions.](docs/public/images/thoughtboard-download-en.svg)](docs/public/DOWNLOAD.md)

<!-- downloads:start -->
**[0.1.5 Release](https://github.com/hmylg/literature-thoughtboard/releases/tag/v0.1.5)** · [Mac (Apple silicon) ↓ DMG](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-macos-universal.dmg) · [Mac (Intel) ↓ DMG](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-macos-universal.dmg) · [Windows x64 ↓ EXE](https://github.com/hmylg/literature-thoughtboard/releases/download/v0.1.5/literature-thoughtboard-0.1.5-windows-x64-setup.exe)
<!-- downloads:end -->

Literature Thoughtboard is a local-first, open-source desktop app for organizing research papers and thinking visually. Put evidence, interpretations, and open questions on a free-form canvas. Draw the connections between them and invite an AI agent of your choice to work alongside you.

![A fictional research project with three papers in the library and six visible cards connected across two overlapping regions.](docs/public/images/board-en.png)

*Fictional research example · Start with the chart at the top left. Follow “Design a control” to see what might help distinguish two explanations.*

## Why we built this

I've had an annual subscription to LiquidText for nearly five years. From my undergraduate days through my doctoral studies, it has been a companion through coursework, long reading sessions, and many hours spent puzzling over research questions.

I especially love its free-form canvas. I can pull passages from different papers, lay them side by side, connect ideas, and follow the thread back to the original text months later. It changed the way I read and organize what I learn.

As Codex, Antigravity, and Claude became part of my daily research routine, I began to want something more from my workspace.

**I wanted my AI to read the papers and understand the thinking I'd recorded around them.**

Why had I put those two figures side by side? Which step in the argument still needed evidence? I wanted an agent to read my observations and questions, spot connections I'd missed, and help organize my notes with my permission. I wanted to see its changes on the same canvas and pick up the thread myself.

That was hard to do in my existing workflow. So my friend Han and I decided to build a literature thoughtboard of our own. We developed it on macOS and Windows using Codex and Claude Code. ChatGPT, Claude, and Gemini helped us explore designs, test ideas, and refine the app.

We chose a lightweight desktop architecture, local storage, and an open MCP interface so you can keep your data and choose your own AI tools. We made the project open source so you can change and extend the workspace to fit the way you think.

**We hope it helps you in your studies, work, and everyday life — and that your ideas and your AI can take flight together.**

## Features

| On the board | What you can do |
| --- | --- |
| Capture ideas | Put observations, interpretations, and questions on cards with text and images. Write your reasoning on the links between them. |
| Trace evidence | Cite multiple papers from a shared library. Record a role, page, figure, and note for each citation. Find the cards that refer to a paper. |
| Group and reuse ideas | A card can belong to several regions. Reshaping a region leaves its membership intact. Copying one across projects creates new cards, regions, and internal links while keeping the references. |
| Invite an agent | Choose which projects an external agent can search, read, or edit. |
| Revisit changes | Detect revision conflicts on save. Undo and redo survive restarts, with a history of up to 100 undoable changes across the library. |
| Work offline | Edit, back up, and transfer projects without a Thoughtboard account or an AI connection. |

## From evidence to ideas

When you come back to a figure you saved, do you remember why you kept it? Did it support an explanation or raise a new question?

Choose **Preview sample → Import and open** on the welcome screen. You can also find the [fictional research sample](examples/demo_workspace_en.thoughtpack) under **More → Help → Get started**.

1. On the first board, select **Design a control** below **Temperature differences** to read the reasoning behind the link.
2. Press ⌘F or Ctrl+F, choose **This project**, and search for **3b**. You'll get one result from each board.
3. Select **Check conditions in Fig. 3b**. Click the reference at the foot of the card to see the counterevidence on page 17. Choose **Go back** to return.

![Two results for 3b. A source note asks about sensor positions. A card on another board asks whether the experimental conditions match.](docs/public/images/figure-3b-en.png)

*The same paper raises a question on one card and serves as counterevidence on the other. [See the source note on the second card.](docs/public/images/counterexample-en.png)*

The papers, authors, page numbers, and data in this example are fictional. Thoughtboard keeps the context you record. Check the original paper before deciding what the evidence supports.

## Bring your own AI

**One workspace, two ways to think.**

![Read and revisit sources on your own. An optional agent can read with permission and suggest changes. Review them, then keep reading or allow edits via MCP.](docs/public/images/thoughtboard-collaboration-en.svg)

**Start with read-only access.** Go to **More → Connect an agent**. Set just the sample project to **Read only**, select **Save access**, and connect your client. Try asking it the following question.

> Find the cards about Fig. 3b in the sample project. Why does the same paper raise a question on one card and count as counterevidence on another? List the recorded sources and the experimental conditions I still need to check. Separate my notes from your suggestions. Leave the board unchanged.

**Enable editing when you're ready.** Projects start with **No access**. Writing requires both **Can edit** for the project and a write-enabled MCP server. We recommend reviewing the proposal in your client and asking for a batch preview first. A commit checks permissions and revisions. If one action fails, the entire batch rolls back. You can undo a successful batch in one step while it remains in the history.

The local Model Context Protocol (MCP) server exposes 33 tools. The app offers setup for Codex, Claude Code, and Antigravity. Other local stdio MCP clients can be configured manually. Check what your client can actually read. The full signed-in Antigravity workflow still needs testing. [Connection steps and permissions](docs/public/GUIDE.en.md#connecting-a-local-agent)

## Installation

**[Choose your installer](docs/public/DOWNLOAD.md)** or [open the illustrated guide](docs/public/GUIDE.en.md#installation). Download only from this project’s GitHub Releases page. Before upgrading, export a full `.thoughtpack` backup.

- **macOS** · Both Mac links download the same universal DMG. Open it, drag the app into Applications, eject the disk image, and open the installed copy. Search for “Literature Thoughtboard” or “文献工作板”. The app runs natively on Apple silicon. The Intel build still needs a hardware test. The app has an ad hoc signature, without Developer ID signing or Apple notarization. [If macOS shows a warning](docs/public/GUIDE.en.md#installation).
- **Windows x64** · Run the EXE for your account, then open the app from the desktop or Start menu. Setup may download WebView2 if needed. Upgrading, reinstalling, or uninstalling keeps your projects, references, and images. The installer is unsigned. [If Windows shows a warning, read this first](docs/public/DOWNLOAD.md#windows).

[Illustrated guide and FAQ](docs/public/GUIDE.en.md) · [Build and release checks](docs/public/RELEASE.md)

### Run from source

Install Git, Node.js 24, pnpm 11.25.0, Python 3.11 or newer, rustup, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). The project pins Rust 1.99.1. Use Xcode Command Line Tools on macOS, or the MSVC desktop C++ workload and WebView2 on Windows x64.

```sh
pnpm install --frozen-lockfile
pnpm desktop
```

This builds the local MCP executable before opening the desktop app. `pnpm dev` only starts a browser preview without library access. Development builds share the platform library by default. [Use a separate folder for experiments](CONTRIBUTING.md).

### Open the practice board

Choose **Open practice board** on the welcome screen or project home. Drag the six dots on card 01, write a question on 02, add a card, then delete 03 and undo. The sidebar tracks your progress. In the second row, trace a chart to its source, read a link, and move a group of cards.

Practice creates a separate project. Choose **Resume practice** to continue, or **Help → Get started → Start a fresh copy** to keep both versions. Switch between English and Simplified Chinese on the welcome screen, project home, or the board's **More** menu. Your existing content stays in its original language.

[See the practice board](docs/public/images/practice-en.png) · [English practice file](examples/quick_start_en.thoughtpack) · [Guide and shortcuts](docs/public/GUIDE.en.md)

## Architecture

![The desktop app, external agent, and CLI share a Rust core. The local library stores active data. A separate archive can be exported, verified, and restored.](docs/public/images/thoughtboard-architecture-en.svg)

React, React Flow, Lexical, SVG, and Paper.js render cards, rich text, connections, and regions. Tauri commands, the local MCP server, and the CLI share a Rust core that handles object identity, permissions, revisions, transactions, and history. Undoing a content change leaves current permissions in place.

SQLite holds structured data. Original images are stored separately from crop settings. **Saved** means the local transaction has committed. [Data formats in Chinese](schemas/README.md) · [Changelog](CHANGELOG.md)

## Local data and privacy

- **Back up and move projects.** In **More → Export project**, select one project or the entire library. After verification, choose **Open archive folder** and copy the `.thoughtpack` to trusted storage. On the other device, select **Open project file**, review the preview, and choose **Restore and open**. The new copy is independent. Edits do not merge automatically.
- **Check original images before sharing.** A ZIP-compatible archive includes a manifest, structured data, full embedded images, and crop settings. The app checks archive integrity automatically. Archives are unencrypted. Cropped-out areas remain in the originals. External PDFs, unsaved drafts, history, client settings, and agent permissions stay on the original device.
- **Check your client's data policy.** An external agent may send authorized content to its model provider. Project permissions govern Thoughtboard tools. The operating system controls direct access to local files.

The app has no built-in PDF reader, full-text OCR, automatic paper downloads or verification, bundled language model, cloud sync, or real-time multi-user editing. [Security](SECURITY.md)

## Authors & Contributors

### Human Authors & Contributors

- **[Hanyu Wang](https://github.com/hmylg)** — Project founder, responsible for product design and macOS development.
- **[Han](https://github.com/han-w-arch)** — Co-author, responsible for Windows development, optimization, and testing.

### AI Collaborators

We used **ChatGPT, Claude, and Gemini** to explore designs, troubleshoot, and refine the documentation. We developed and debugged the app with **Codex and Claude Code**. The project authors make design decisions, review the code, and take responsibility for releases.

**Built by humans, with AI, for humans and AI.**

## Acknowledgements & contributions

We're grateful to LiquidText, Heptabase, MarginNote, and Miro for inspiring how we approach reading, note-taking, and visual thinking.

Tell us how you read papers with Thoughtboard, suggest improvements, report an issue, or adapt it to your own research workflow. [Contribution guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 Literature Thoughtboard contributors. Dependencies retain their own licenses. See [third-party notices](THIRD_PARTY_NOTICES.txt), the [dependency inventory](third-party/inventory.json), and [Rust standard library notices](third-party/RUST-COPYRIGHT.html).
