"""Prepare reviewable Markdown links to approved public releases. No uploads or commits."""
import argparse
import json
from pathlib import Path
import re
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / 'docs/public'
VERSION = json.loads((ROOT / 'package.json').read_bytes())['version']
PAGES = {'en': 'DOWNLOAD.md', 'zh': 'DOWNLOAD.zh-CN.md'}
READMES = {'en': 'README.md', 'zh': 'README.zh-CN.md'}
PLATFORMS = {
    'macos': f'literature-thoughtboard-{VERSION}-macos-universal.dmg',
    'windows': f'literature-thoughtboard-{VERSION}-windows-x64-setup.exe',
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_repo(repo):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*', repo),
            'Use the public GitHub owner/repository name')
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', VERSION), 'Check package version')


def published(repo, info, platforms):
    """Use only the version in this checkout and the platforms explicitly approved."""
    check_repo(repo)
    tag = 'v' + VERSION
    prefix = f'https://github.com/{repo}/releases'
    require(info['tag_name'] == tag and info['draft'] is False and info['published_at'],
            'Expected a published release for this version')
    page = f'{prefix}/tag/{tag}'
    require(info['html_url'] == page, 'Unexpected repository or release URL')
    links = {'page': page, 'preview': info['prerelease']}
    require(platforms and set(platforms) <= set(PLATFORMS), 'Select approved platforms')
    for key in [*platforms, 'checksums']:
        filename = 'SHA256SUMS' if key == 'checksums' else PLATFORMS[key]
        matches = [a for a in info['assets'] if a['name'] == filename]
        require(len(matches) == 1, 'Missing or duplicate release asset: ' + filename)
        asset = matches[0]
        target = f'{prefix}/download/{tag}/{filename}'
        require(asset['state'] == 'uploaded' and asset['size'] > 0
                and asset['browser_download_url'] == target,
                'Check release asset, state and URL: ' + filename)
        links[key] = target
    return links


def release_label(lang, preview):
    if lang == 'zh':
        return VERSION + (' 预发布版' if preview else ' 正式版')
    return VERSION + (' Pre-release' if preview else ' Release')


def update_readme(text, lang, links):
    """Only replace the single quick-download line below the banner."""
    start, end = '<!-- downloads:start -->\n', '\n<!-- downloads:end -->'
    before, _, rest = text.partition(start)
    old, _, after = rest.partition(end)
    require(text.count(start) == text.count(end) == 1 and end in rest and '\n' not in old,
            'Check the download markers in ' + READMES[lang])
    items = [f"**[{release_label(lang, links['preview'])}]({links['page']})**"]
    if 'macos' in links:
        chips = ('Apple 芯片', 'Intel') if lang == 'zh' else ('Apple silicon', 'Intel')
        items += [f"[Mac ({chip}) ↓ DMG]({links['macos']})" for chip in chips]
    if 'windows' in links:
        items.append(f"[Windows x64 ↓ EXE]({links['windows']})")
    return before + start + ' · '.join(items) + end + after


def render(lang, links):
    def t(zh, en):
        return zh if lang == 'zh' else en

    lines = [
        t('# 下载文献思想工作板', '# Download Literature Thoughtboard'), '',
        t('[English](DOWNLOAD.md) · **简体中文** · [返回首页](../../README.zh-CN.md) · [安装图解](QUICKSTART.md)',
          '**English** · [简体中文](DOWNLOAD.zh-CN.md) · [Overview](../../README.md) · [Installation guide](GUIDE.en.md)'),
        '',
    ]
    if links:
        label = release_label(lang, links['preview'])
        lines += [f"**{label}** · [{t('官方发布页', 'Official GitHub release')}]({links['page']})", '']
    else:
        lines += [t(f'**{VERSION} 候选版 · 安装包尚未公开。** 选择设备可先看安装步骤，也可以[从源码启动](../../README.zh-CN.md#从源码启动)。',
                    f'**{VERSION} candidate · Installers are not public yet.** Choose your device for instructions or [run from source](../../README.md#run-from-source).'), '']
    lines += [t('请只从本项目的 GitHub Releases 页面下载。两个 Mac 入口共用同一个通用安装包，只需下载一次。',
                'Download only from this project’s GitHub Releases page. Both Mac links use the same universal DMG. Download it just once.'), '']
    for kind, name, platform in [
        ('apple', t('Mac · Apple 芯片', 'Mac · Apple silicon'), 'macos'),
        ('intel', t('Mac · Intel 芯片', 'Mac · Intel'), 'macos'),
        ('windows', 'Windows x64', 'windows'),
    ]:
        ext = 'DMG' if platform == 'macos' else 'EXE'
        if platform in links:
            action = t('下载', 'Download') + f' {name} · {ext}'
            target = links[platform]
        else:
            action = name + t(' · 暂未开放下载，查看安装说明', ' · Pending release, see instructions')
            target = '#' + platform
        lines += [f'[![{action}](images/thoughtboard-{kind}-{lang}.svg)]({target})',
                  '', f'**[{action}]({target})**', '']
    lines += [t('## 怎么选', '## Which Mac do I have?'), '',
              t('打开苹果菜单 →「关于本机」。如果「芯片」显示 Apple M 系列，选第一项。如果「处理器」显示 Intel，选第二项。任一 Mac 入口都只需下载一次。',
                'Open the Apple menu → About This Mac. An Apple M-series chip means Apple silicon. An Intel processor means Intel. Download the DMG only once.'), '',
              '## macOS', '',
              t('打开 DMG，把 Literature Thoughtboard 拖入「应用程序」。推出映像，从「应用程序」启动。可搜「文献工作板」或「Literature Thoughtboard」。',
                'Open the DMG, drag Literature Thoughtboard into Applications, eject the disk image, then open the installed app.'), '',
              t('已在 Apple 芯片 Mac 上验证原生运行，无需 Rosetta。安装包包含 Intel 版本，尚未在 Intel Mac 上实测。应用使用临时签名，未做 Developer ID 签名和 Apple 公证。',
                'The app runs natively on Apple silicon without Rosetta. The included Intel build has not been tested on an Intel Mac. The app has an ad hoc signature, without Developer ID signing or Apple notarization.'), '',
              '## Windows', '',
              t('适用 Intel 或 AMD 的 64 位 Windows 电脑。运行安装程序，按当前用户安装，保留「创建桌面快捷方式」。可从桌面或开始菜单启动。缺少 WebView2 时安装程序可能需要联网。',
                'For 64-bit Windows PCs with Intel or AMD processors. Run the installer for your user account and keep the desktop shortcut selected. Launch from the desktop or Start. Setup may need to download WebView2.'), '',
              t('升级、重装或卸载都不会删除你的项目、文献和图片。稳妥起见，升级前可先导出一份存档。',
                'Upgrading, reinstalling, or uninstalling keeps your projects, references, and images. For extra safety, export a backup before upgrading.'), '',
              t('安装包尚未签名，Windows 可能提示「未知发布者」。如果看到「Windows 已保护你的电脑」，请先确认安装包来自本项目的 GitHub Releases 页面。确认来源且系统允许时，可选「更多信息 → 仍要运行」。来源不明或没有此选项时，请停止安装，不要关闭系统保护。',
                'The installer is unsigned, so Windows may show “Unknown publisher”. If you see “Windows protected your PC”, first confirm that you downloaded the installer from this project’s GitHub Releases page. If you trust the source and Windows offers the option, you can select **More info → Run anyway**. If you’re unsure or the option is missing, stop. Keep Windows protections enabled.'), '']
    lines += [t('已在 Windows 测试环境验证空资料库下的首次安装、重装和卸载。此前的候选包还在一台 Windows 11 电脑上实测了保留资料的跨版本升级。',
                'Automated Windows checks covered a first install with an empty library, reinstallation and removal. An earlier candidate was also tested on a Windows 11 PC to confirm that upgrading preserved the existing library.'), '']
    lines += [t('## 第一次打开', '## First launch'), '',
              t('选择界面语言，点「打开新手画板」开始练习。遇到系统拦截请保留安全设置，查看[安装图解](QUICKSTART.md)或[从源码启动](../../README.zh-CN.md#从源码启动)。',
                'Choose a language and select **Open practice board**. If the OS blocks installation, keep protections enabled. See the [illustrated guide](GUIDE.en.md) or [run from source](../../README.md#run-from-source).')]
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, help='Public owner/repository')
    parser.add_argument('--platform', choices=PLATFORMS, nargs='+', required=True,
                        help='All platforms approved for download')
    parser.add_argument('--write', action='store_true', help='Update both download pages and README links')
    args = parser.parse_args()
    check_repo(args.repo)
    request = urllib.request.Request(
        f'https://api.github.com/repos/{args.repo}/releases/tags/v{VERSION}',
        headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'Literature-Thoughtboard'})
    with urllib.request.urlopen(request, timeout=20) as response:
        links = published(args.repo, json.load(response), args.platform)
    # Validate both README sections before writing any of the four files.
    outputs = {}
    for lang, name in PAGES.items():
        readme = ROOT / READMES[lang]
        outputs[DOCS / name] = render(lang, links)
        outputs[readme] = update_readme(readme.read_text(encoding='utf-8'), lang, links)
    for path, text in outputs.items():
        if args.write:
            path.write_bytes(text.encode())
        else:
            print(path.relative_to(ROOT))
            print(text if path.parent == DOCS else text.split('<!-- downloads:start -->\n')[1].splitlines()[0])


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(f'Cannot prepare downloads: {error}')
