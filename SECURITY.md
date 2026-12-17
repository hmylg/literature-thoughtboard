# Security and privacy

Please report security problems privately. If private vulnerability reporting is available on the repository, use **Security → Report a vulnerability**. Otherwise, ask for a private contact channel in a minimal public issue without describing the vulnerability. Do not post exploit details or private files in a public issue.

Include the app version, operating system and architecture, affected feature, expected behavior, actual effect and minimal steps using fictional data. If relevant, say whether the issue requires local file access, agent access, opening a project or changing settings. Use a supported private channel for technical details.

## Protect your library

- Local libraries and exported archives are unencrypted. A project may include references shared with other projects and full original images, even if a card shows only a crop. Protect backups like the source material.
- Import only expected files. Integrity checks detect damage and structural errors. They do not authenticate the sender.
- Keep the application and the bundled MCP executable together. A trusted local client can retrieve content from authorized projects. Its model provider may receive that content. Revoke access in the app and review client settings independently.
- Local file access by other software is controlled by the operating system. Content history and backups may retain earlier versions. Deleting a card is not a secure erasure mechanism.
- Never attach a real database, project export, external paper, token, client configuration, trace, crash dump or unredacted path to a report. Reproduce issues with the [synthetic example](examples/demo_workspace.thoughtpack).

## Distribution

[0.1.5](https://github.com/hmylg/literature-thoughtboard/releases/tag/v0.1.5) is the first stable release. There is no maintained older release line. The macOS app is ad hoc signed without Developer ID or notarization. The Windows installer is unsigned. Keep system protections enabled. Review [build and verification steps](docs/public/RELEASE.md) before running an artifact. There is no automated application update service.

## 中文提示

安全问题请通过仓库提供的私密渠道报告。若未开放私密报告，可先公开询问如何私下联系维护者，暂不描述具体问题。请用虚构项目复现，说明版本、系统和影响范围。不要发送实际论文、数据库、项目文件、密钥、配置或未脱敏的截图与日志。
