import { tr } from './i18n';
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_HIGH,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
  type SerializedEditorState,
} from 'lexical';
import { useEffect, useMemo } from 'react';
import { TextFormatTools } from './editor/TextFormatTools';
import { ExternalContent } from './editor/CardEditor';

function SingleLine() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const enter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        if (event?.isComposing || editor.isComposing()) return false;
        event?.preventDefault();
        editor.blur();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const paste = editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        if (!(event instanceof ClipboardEvent)) return false;
        event.preventDefault();
        const selection = $getSelection();
        if ($isRangeSelection(selection))
          selection.insertRawText(
            (event.clipboardData?.getData('text/plain') ?? '').replace(
              /[\r\n]+/g,
              ' ',
            ),
          );
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    return () => {
      enter();
      paste();
    };
  }, [editor]);
  return null;
}
export function CardTitle({
  title,
  content,
  fontSize,
  dirty,
  hasDraft,
  onChange,
}: {
  title: string;
  content: SerializedEditorState | null;
  fontSize: number;
  dirty: boolean;
  hasDraft?: () => boolean;
  onChange: (fields: Record<string, unknown>) => void;
}) {
  const value = useMemo(
    () =>
      content ??
      ({
        root: {
          type: 'root',
          version: 1,
          direction: null,
          format: '',
          indent: 0,
          children: [
            {
              type: 'paragraph',
              version: 1,
              direction: null,
              format: '',
              indent: 0,
              children: [
                {
                  type: 'text',
                  version: 1,
                  text: title,
                  format: 0,
                  style: '',
                  mode: 'normal',
                  detail: 0,
                },
              ],
            },
          ],
        },
      } as unknown as SerializedEditorState),
    [content, title],
  );
  return (
    <div
      className="inline-title nodrag nopan"
      onPointerDown={(e) => e.stopPropagation()}
      style={{ fontSize }}
    >
      <LexicalComposer
        initialConfig={{
          namespace: 'card-title',
          editorState: JSON.stringify(value),
          onError: (e) => {
            throw e;
          },
          theme: {
            text: {
              bold: 'text-bold',
              italic: 'text-italic',
              underline: 'text-underline',
            },
          },
        }}
      >
        <div className="title-tools" role="toolbar" aria-label={tr('标题格式')}>
          <TextFormatTools title fontSize={fontSize} />
        </div>
        <div role="heading" aria-level={3}>
          <RichTextPlugin
            contentEditable={
              <ContentEditable
                aria-label={tr('思想卡标题')}
                aria-multiline={false}
                className="title-content"
                spellCheck={false}
              />
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
        </div>
        <SingleLine />
        <OnChangePlugin
          ignoreSelectionChange
          onChange={(state, _editor, tags) => {
            if (!tags.has('external'))
              onChange({ title_content_json: state.toJSON() });
          }}
        />
        <ExternalContent content={value} dirty={dirty} hasDraft={hasDraft} />
      </LexicalComposer>
    </div>
  );
}
