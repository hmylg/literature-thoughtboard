import { tr, systemLabel } from './i18n';
import { useState, type ReactNode } from 'react';
import { LanguageButton } from './Language';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import { call, errorMessage, openStorageFolder } from './bridge';
import type { PackMode } from './PackDialog';
import logo from '../src-tauri/icons/source/medium.svg';
import figure from '../../../examples/fixtures/thermal-demo.png';
import license from '../../../LICENSE?raw';
import { version } from '../package.json';
import './welcome.css';

type ProjectActions = {
  canExport: boolean;
  onPack: (mode: PackMode) => void;
  onPractice: (fresh?: boolean) => void;
};

export function Welcome({
  history,
  canExport,
  onPack,
  onPractice,
  onCreate,
  onAppearance,
  onHelp,
  children,
}: ProjectActions & {
  history: ReactNode;
  onCreate: () => void;
  onAppearance: () => void;
  onHelp: () => void;
  children?: ReactNode;
}) {
  return (
    <main className="start-page">
      <header>
        <div className="start-brand">
          <img width="36" height="36" src={logo} alt="" />
          <span lang="en">Literature Thoughtboard</span>
        </div>
        <nav aria-label={tr('工作板选项')}>
          {history}
          <LanguageButton />
          <button onClick={onAppearance}>{tr('显示设置')}</button>
          <button onClick={onHelp}>{tr('使用帮助')}</button>
        </nav>
      </header>
      <div className="start-content">
        <section className="start-intro">
          <h1>{tr('文献思想工作板')}</h1>
          <p>
            {tr(
              '把读到的证据和自己的想法写成卡片，在画板上梳理它们之间的关系。',
            )}
          </p>
          <div className="start-actions">
            <button className="primary" onClick={onCreate}>
              <Icon name="plus" size={18} />
              {tr('新建项目')}
            </button>
            <button onClick={() => onPack('open')}>{tr('打开项目文件')}</button>
            {canExport && (
              <button onClick={() => onPack('export')}>
                {tr('导出项目文件')}
              </button>
            )}
          </div>
          <div className="start-practice">
            <button onClick={() => onPractice()}>
              <Icon name="note" size={18} />
              {tr('打开新手画板')}
              <Icon name="chevronRight" />
            </button>
            <small>{tr('在独立项目里练习移动、添加、删除和撤销。')}</small>
          </div>
          {children}
        </section>
        <section className="start-demo" aria-label={tr('虚构示例')}>
          <div className="sample-board" aria-hidden="true">
            <div className="sample-link" />
            <div className="sample-observation">
              <b>{tr('温度场的差异')}</b>
              <img src={figure} alt="" width="156" height="65" />
            </div>
            <div className="sample-question">
              <span>{tr('待验证')}</span>
              <b>{tr('相界会放大这种差异吗？')}</b>
            </div>
          </div>
          <div className="sample-copy">
            <h2>{tr('从虚构示例开始')}</h2>
            <p>{tr('在两张画板里对照假设、证据和反例。')}</p>
            <button onClick={() => onPack('demo')}>
              {tr('预览示例项目 ')}
              <Icon name="chevronRight" />
            </button>
          </div>
        </section>
      </div>
      <footer>
        <span>{tr('项目保存在本机。换电脑前请导出 .thoughtpack 备份。')}</span>
        <span>v{version}</span>
      </footer>
    </main>
  );
}

const topics = ['开始使用', '快捷键', '备份与隐私', '关于'] as const;
const keys = [
  ['Ctrl / ⌘ + F', '在画板中查找思想卡'],
  ['Ctrl / ⌘ + S', '立即保存当前编辑'],
  ['Ctrl / ⌘ + Z', '撤销上一步'],
  ['Ctrl / ⌘ + Shift + Z', '重做上一步'],
  ['Delete / Backspace', '请求删除选中的单张卡，编辑文字时除外'],
  ['Esc', '关闭对话框或退出绘制'],
];
export function HelpDialog({
  onClose,
  onPack,
  onPractice,
  canResume,
  canExport,
}: ProjectActions & { onClose: () => void; canResume: boolean }) {
  const [topic, setTopic] = useState<(typeof topics)[number]>('开始使用');
  const [directory, setDirectory] = useState('');
  const [error, setError] = useState('');
  return (
    <Dialog title={tr('使用帮助')} onClose={onClose} className="help-dialog">
      <nav aria-label={tr('帮助主题')}>
        {topics.map((t) => (
          <button
            key={tr(t)}
            aria-pressed={topic === t}
            onClick={() => setTopic(t)}
          >
            {tr(t)}
          </button>
        ))}
      </nav>
      {topic === '开始使用' && (
        <>
          <div className="start-practice">
            <div>
              <button className="primary" onClick={() => onPractice()}>
                {canResume ? tr('继续新手练习') : tr('打开新手画板')}
                <Icon name="chevronRight" />
              </button>
              {canResume && (
                <button onClick={() => onPractice(true)}>
                  {tr('另开一份练习')}
                </button>
              )}
            </div>
            <small>{tr('在独立项目里练习移动、添加、删除和撤销。')}</small>
          </div>
          <ol className="help-start">
            <li>
              <b>{tr('收集文献')}</b>
              <p>
                {tr(
                  '新建项目，在左侧文献库点「＋」。可以录入题名等信息，也可以粘贴参考文献并核对解析结果。',
                )}
              </p>
            </li>
            <li>
              <b>{tr('把证据和想法写在一起')}</b>
              <p>
                {tr(
                  '在文献条目上点「＋ 记一条」，卡片会关联出处。也可以先点「＋ 思想卡」，写完后再补文献。',
                )}
              </p>
            </li>
            <li>
              <b>{tr('组织一组观点')}</b>
              <p>
                {tr(
                  '点「连线」，从一张卡的边缘拖到另一张卡，写下推理或疑问。用区域整理主题，在「成员」中核对归属。同一张卡可以属于多个区域。',
                )}
              </p>
            </li>
          </ol>
          <div className="dialog-actions">
            <button onClick={() => onPack('demo')}>{tr('预览示例项目')}</button>
          </div>
        </>
      )}
      {topic === '快捷键' && (
        <>
          <p>
            {tr('Windows 用 Ctrl，macOS 用 ⌘。普通输入框使用系统的文字撤销。')}
          </p>
          <dl className="help-shortcuts">
            {keys.map(([key, action]) => (
              <div key={key}>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{systemLabel(action)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {topic === '备份与隐私' && (
        <>
          <h3>{tr('自动保存和备份')}</h3>
          <p>
            {tr(
              '「已保存」表示修改已写入本机。要换电脑或留存版本，请从「更多操作」导出单个项目，或备份全部项目和全局文献库。把文件另存到可信的位置。',
            )}
          </p>
          <p>
            {tr(
              '在另一台电脑打开 .thoughtpack，核对预览后点「恢复并打开」。这会新建副本。外链 PDF、历史记录、显示设置和授权需要另行处理。',
            )}
          </p>
          <h3>{tr('查找存档')}</h3>
          <p>
            {tr(
              '存档文件夹指向本机最近一次成功导出的目录。首次使用时，默认打开资料库下的「存档」文件夹。建议另存一份到其他磁盘。',
            )}
          </p>
          <div className="dialog-actions">
            <button
              onClick={() => {
                setError('');
                openStorageFolder('archives', setError);
              }}
            >
              {tr('打开存档文件夹')}
            </button>
          </div>
          <h3>{tr('本机资料库')}</h3>
          <p>
            {tr(
              '自动保存的数据和原图保存在这里。请勿直接修改或移动数据库和图片。分享时请使用导出的项目文件。',
            )}
          </p>
          <div className="dialog-actions">
            <button
              onClick={() => {
                setError('');
                openStorageFolder('library', setError);
              }}
            >
              {tr('打开本机资料库文件夹')}
            </button>
            {directory ? (
              <p className="help-path">
                {tr('本机资料库 ')}
                <code>{directory}</code>
              </p>
            ) : (
              <button
                onClick={() =>
                  void call<string>('data_directory')
                    .then(setDirectory)
                    .catch((e) => setError(errorMessage(e)))
                }
              >
                {tr('显示本机资料库路径')}
              </button>
            )}
          </div>
          <h3>{tr('共享前请检查内容')}</h3>
          <p>
            {tr(
              '项目文件包含文献、笔记和内嵌原图，未加密。新项目默认不向智能体开放。授权后，客户端可能把读取的内容发给模型服务。',
            )}
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="dialog-actions">
            <button onClick={() => onPack('open')}>{tr('打开项目文件')}</button>
            {canExport && (
              <button className="primary" onClick={() => onPack('export')}>
                {tr('导出项目文件')}
              </button>
            )}
          </div>
        </>
      )}
      {topic === '关于' && (
        <>
          <div className="start-brand">
            <img src={logo} alt="" width="42" height="42" />
            <strong>
              {tr('文献思想工作板 v')}
              {version}
            </strong>
          </div>
          <p>Literature Thoughtboard contributors · MIT</p>
          <p>
            {tr(
              '第三方许可说明随安装包提供。请在 Windows 安装目录或 macOS 应用包的 Contents/Resources 中查看 THIRD_PARTY_NOTICES.txt。',
            )}
          </p>
          <details>
            <summary>MIT License</summary>
            <pre lang="en">{license}</pre>
          </details>
        </>
      )}
    </Dialog>
  );
}
