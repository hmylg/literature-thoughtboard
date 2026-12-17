import { LanguagePicker } from './Language';
import { tr, systemLabel } from './i18n';
import { useState } from 'react';
import {
  applyAppearance,
  readAppearance,
  saveAppearance,
  scales,
  standard,
  weights,
  type Appearance,
} from './appearance';
import { Dialog } from './Dialog';

export function AppearanceDialog({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState(readAppearance);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function change(next: Appearance) {
    setBusy(true);
    setError('');
    try {
      await applyAppearance(next);
      setValue(next);
      saveAppearance(next);
    } catch {
      setError(tr('显示设置未能保存，请重新选择。'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={tr('显示设置')}
      onClose={onClose}
      className="appearance-dialog"
    >
      <LanguagePicker />
      <fieldset disabled={busy}>
        <legend>{tr('界面大小')}</legend>
        <div className="display-choices">
          {scales.map((s) => (
            <button
              key={s}
              aria-pressed={s === value.scale}
              onClick={() => void change({ ...value, scale: s })}
            >
              {s}%
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>{tr('文字粗细')}</legend>
        <div className="display-choices">
          {Object.entries(weights).map(([k, label]) => (
            <button
              key={k}
              aria-pressed={k === value.weight}
              onClick={() =>
                void change({ ...value, weight: k as Appearance['weight'] })
              }
            >
              {systemLabel(label)}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="reading-sample">
        <strong>{tr('阅读预览')}</strong>
        <p>{tr('从一篇文献出发，记录想法，连接证据。')}</p>
        <small>{tr('张与林，2026 · 第 34 页')}</small>
      </div>
      <p className="muted">
        {tr('设置立即生效，并记在这台设备上。画板仍可单独缩放。')}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button disabled={busy} onClick={() => void change(standard)}>
          {tr('恢复默认')}
        </button>
        <button className="primary" onClick={onClose}>
          {tr('完成')}
        </button>
      </div>
    </Dialog>
  );
}
