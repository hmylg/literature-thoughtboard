import {
  alternateLanguage,
  setLanguage,
  switchLanguage,
  useLanguage,
} from './i18n';

export function LanguageButton() {
  const lang = useLanguage();
  return (
    <button
      className="language-button"
      lang={lang === 'en' ? 'zh-CN' : 'en'}
      onClick={switchLanguage}
    >
      {alternateLanguage()}
    </button>
  );
}
export function LanguagePicker() {
  const lang = useLanguage();
  return (
    <fieldset className="language-picker">
      <legend>{lang === 'en' ? 'Language' : '界面语言'}</legend>
      <div className="display-choices">
        <button
          lang="zh-CN"
          aria-pressed={lang === 'zh-CN'}
          onClick={() => setLanguage('zh-CN')}
        >
          简体中文
        </button>
        <button
          lang="en"
          aria-pressed={lang === 'en'}
          onClick={() => setLanguage('en')}
        >
          English
        </button>
      </div>
    </fieldset>
  );
}
