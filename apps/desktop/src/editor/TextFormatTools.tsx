import { tr, locale } from '../i18n';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  FORMAT_TEXT_COMMAND,
  type RangeSelection,
} from 'lexical';
import {
  $getSelectionStyleValueForProperty,
  $patchStyleText,
} from '@lexical/selection';
import { useEffect, useRef, useState } from 'react';

/** Shared by title and body. Native color/select controls must not lose the text range. */
export function TextFormatTools({
  title = false,
  fontSize = 15,
}: {
  title?: boolean;
  fontSize?: number;
}) {
  const [editor] = useLexicalComposerContext();
  const range = useRef<RangeSelection | null>(null);
  const [size, setSize] = useState(String(fontSize));
  const [color, setColor] = useState('#242a2d');
  const [formats, setFormats] = useState({
    bold: false,
    italic: false,
    underline: false,
  });
  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) =>
        editorState.read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return;
          range.current = selection.clone();
          setSize(
            $getSelectionStyleValueForProperty(
              selection,
              'font-size',
              `${fontSize}px`,
            ).replace('px', ''),
          );
          const selectedColor = $getSelectionStyleValueForProperty(
            selection,
            'color',
            '#242a2d',
          );
          if (/^#[\da-f]{6}$/i.test(selectedColor)) setColor(selectedColor);
          setFormats({
            bold: selection.hasFormat('bold'),
            italic: selection.hasFormat('italic'),
            underline: selection.hasFormat('underline'),
          });
        }),
      ),
    [editor, fontSize],
  );
  function prepare() {
    let selection = $getSelection();
    if (!$isRangeSelection(selection) && range.current) {
      selection = range.current.clone();
      $setSelection(selection);
    }
    if (title && (!$isRangeSelection(selection) || selection.isCollapsed()))
      selection = $getRoot().select(0, $getRoot().getChildrenSize());
    return selection;
  }
  function style(property: string, value: string) {
    editor.update(() => {
      const selection = prepare();
      if ($isRangeSelection(selection))
        $patchStyleText(selection, { [property]: value });
    });
  }
  return (
    <>
      {(['bold', 'italic', 'underline'] as const).map((format, i) => (
        <button
          key={format}
          type="button"
          aria-label={`${title ? tr('标题') + (locale() === 'en' ? ' ' : '') : ''}${[tr('粗体'), tr('斜体'), tr('下划线')][i]}`}
          aria-pressed={formats[format]}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            editor.update(() => {
              prepare();
              editor.dispatchCommand(FORMAT_TEXT_COMMAND, format);
            })
          }
        >
          {format === 'bold' ? (
            <b>B</b>
          ) : format === 'italic' ? (
            <i>I</i>
          ) : (
            <u>U</u>
          )}
        </button>
      ))}
      <input
        type="color"
        aria-label={title ? tr('标题文字颜色') : tr('文字颜色')}
        value={color}
        onChange={(e) => {
          setColor(e.target.value);
          style('color', e.target.value);
        }}
      />
      <select
        aria-label={title ? tr('卡片标题字号') : tr('文字大小')}
        value={size}
        onChange={(e) => {
          setSize(e.target.value);
          style('font-size', `${e.target.value}px`);
        }}
      >
        <option value="" disabled>
          {tr('混合')}
        </option>
        {[12, 14, 15, 16, 18, 20, 24, 28, 32, 36, 40].map((n) => (
          <option key={n} value={n}>
            {n}px
          </option>
        ))}
      </select>
    </>
  );
}
