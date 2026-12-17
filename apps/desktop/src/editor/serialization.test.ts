import { createEditor } from 'lexical';
import { expect, it } from 'vitest';
import { ImageNode } from './ImageNode';
it('roundtrips three paragraphs and two images without embedding image bytes or losing crop/style', () => {
  const paragraph = (text: string) => ({
    type: 'paragraph',
    version: 1,
    children: [
      {
        type: 'text',
        version: 1,
        text,
        format: 1,
        style: 'color: #ac593e; font-size: 18px',
        mode: 'normal',
        detail: 0,
      },
    ],
    direction: null,
    format: '',
    indent: 0,
  });
  const image = (id: string) => ({
    type: 'thought-image',
    version: 1,
    assetId: id.repeat(64),
    blockId: `block-${id}`,
    width: 240,
    alt: 'synthetic image',
    crop: { x: 0.1, y: 0, w: 0.8, h: 1 },
  });
  const input = {
    root: {
      type: 'root',
      version: 1,
      children: [
        paragraph('观察'),
        image('a'),
        paragraph('推理'),
        image('b'),
        paragraph('疑问'),
      ],
      direction: null,
      format: '',
      indent: 0,
    },
  };
  const editor = createEditor({
    namespace: 'test',
    nodes: [ImageNode],
    onError: (e) => {
      throw e;
    },
  });
  const first = editor.parseEditorState(JSON.stringify(input)).toJSON();
  const second = editor.parseEditorState(JSON.stringify(first)).toJSON();
  expect(second).toEqual(first);
  expect(second.root.children).toHaveLength(5);
  expect(second.root.children[1]).toMatchObject(image('a'));
  expect(JSON.stringify(second)).not.toContain('data:image');
});
