import { tr } from '../i18n';
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import {
  ListNode,
  ListItemNode,
  INSERT_UNORDERED_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
} from '@lexical/list';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_HIGH,
  PASTE_COMMAND,
  type SerializedEditorState,
} from 'lexical';
import { TextFormatTools } from './TextFormatTools';
import { useEffect, useRef, useState } from 'react';
import { ImageNode } from './ImageNode';
import { call, errorMessage } from '../bridge';
import type { Asset } from '../types';

function Tools() {
  const [editor] = useLexicalComposerContext();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  async function insert(file: File) {
    try {
      if (file.size > 10 * 1024 * 1024)
        throw new Error(tr('图片不能超过 10 MiB'));
      const asset = await call<Asset>('import_asset', {
        bytes: [...new Uint8Array(await file.arrayBuffer())],
      });
      editor.update(() => {
        const image = new ImageNode({
          assetId: asset.id,
          blockId: crypto.randomUUID(),
          alt: file.name || tr('粘贴的图片'),
          width: 260,
          crop: { x: 0, y: 0, w: 1, h: 1 },
        });
        const selection = $getSelection();
        if ($isRangeSelection(selection))
          selection.insertNodes([image, $createParagraphNode()]);
        else $getRoot().append(image, $createParagraphNode());
      });
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  useEffect(
    () =>
      editor.registerCommand(
        PASTE_COMMAND,
        (event) => {
          if (!(event instanceof ClipboardEvent)) return false;
          const image = [...(event.clipboardData?.files ?? [])].find((f) =>
            f.type.startsWith('image/'),
          );
          if (image) {
            event.preventDefault();
            void insert(image);
            return true;
          }
          // External HTML is deliberately not imported; plain text stays local.
          const text = event.clipboardData?.getData('text/plain');
          if (text !== undefined) {
            event.preventDefault();
            const selection = $getSelection();
            if ($isRangeSelection(selection)) selection.insertRawText(text);
            return true;
          }
          return false;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    [editor],
  );
  return (
    <div
      className="editor-tools nodrag nopan"
      role="toolbar"
      aria-label={tr('正文格式')}
    >
      <TextFormatTools />
      <button
        aria-label={tr('项目列表')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() =>
          editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
        }
      >
        {tr('• 列表')}
      </button>
      <button
        aria-label={tr('编号列表')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() =>
          editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
        }
      >
        1.
      </button>
      <button onClick={() => file.current?.click()}>{tr('＋ 图片')}</button>
      <input
        ref={file}
        hidden
        type="file"
        accept="image/png,image/jpeg"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void insert(f);
          e.target.value = '';
        }}
      />
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
export function ExternalContent({
  content,
  dirty,
  hasDraft,
}: {
  content: SerializedEditorState;
  dirty: boolean;
  /** Live check for unsaved typing. `dirty` can be one render behind: a key
   *  pressed between a save settling and this effect running must not be
   *  overwritten by the saved copy. */
  hasDraft?: () => boolean;
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    if (dirty || hasDraft?.()) return;
    // The core returns JSON objects with alphabetically sorted keys, so compare
    // after normalising through Lexical. Replacing an unchanged state would
    // reset the caret to the start after every autosave.
    const incoming = editor.parseEditorState(JSON.stringify(content));
    if (
      JSON.stringify(editor.getEditorState().toJSON()) ===
      JSON.stringify(incoming.toJSON())
    )
      return;
    editor.setEditorState(incoming, { tag: 'external' });
  }, [content, dirty, editor, hasDraft]);
  return null;
}
export function CardEditor({
  content,
  dirty,
  hasDraft,
  onChange,
}: {
  content: SerializedEditorState;
  dirty: boolean;
  hasDraft?: () => boolean;
  onChange: (content: SerializedEditorState) => void;
}) {
  return (
    <LexicalComposer
      initialConfig={{
        namespace: 'thought-card',
        nodes: [ImageNode, ListNode, ListItemNode],
        editorState: JSON.stringify(content),
        onError: (error) => {
          throw error;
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
      <Tools />
      <ListPlugin />
      <RichTextPlugin
        contentEditable={
          <ContentEditable
            aria-label={tr('思想卡正文')}
            className="editor-content nodrag nopan nowheel"
          />
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
      <OnChangePlugin
        ignoreSelectionChange
        onChange={(state, _editor, tags) => {
          if (!tags.has('external')) onChange(state.toJSON());
        }}
      />
      <ExternalContent content={content} dirty={dirty} hasDraft={hasDraft} />
    </LexicalComposer>
  );
}
