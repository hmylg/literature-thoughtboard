import { tr, useLanguage } from '../i18n';
import {
  DecoratorNode,
  $getNodeByKey,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from 'lexical';
import { useEffect, useRef, useState, type JSX } from 'react';
import { ImageCropDialog } from './ImageCropDialog';
import { call, errorMessage } from '../bridge';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { Icon } from '../Icon';
export type ImageData = {
  assetId: string;
  blockId: string;
  alt: string;
  width: number;
  crop: { x: number; y: number; w: number; h: number };
};
export type SerializedImage = Spread<
  ImageData & { type: 'thought-image'; version: 1 },
  SerializedLexicalNode
>;
// Immutable assets can appear in many cards. Share one in-flight request
// and one object URL, releasing them when the final nearby image goes away.
const images = new Map<
  string,
  { url: Promise<string>; users: number; timer?: number }
>();
// Bound concurrent disk reads even when a large board is zoomed out.
const pending: Array<() => void> = [];
let loading = 0;
async function loadImage(id: string) {
  if (loading >= 4) await new Promise<void>((resolve) => pending.push(resolve));
  else loading++;
  try {
    if (!images.has(id)) throw new Error(tr('图片暂时离开画面'));
    const bytes = await call<ArrayBuffer | number[]>('asset_bytes', { id });
    return URL.createObjectURL(
      new Blob([Array.isArray(bytes) ? new Uint8Array(bytes) : bytes]),
    );
  } finally {
    const next = pending.shift();
    if (next) next();
    else loading--;
  }
}
function acquire(id: string) {
  let item = images.get(id);
  if (!item) {
    const url = Promise.resolve().then(() => loadImage(id));
    item = { url, users: 0 };
    images.set(id, item);
    void url.catch(() => {
      if (images.get(id) === item) images.delete(id);
    });
  }
  const entry = item;
  clearTimeout(entry.timer);
  entry.users++;
  return {
    url: entry.url,
    release() {
      if (--entry.users) return;
      // React can reparent an editor twice in the same frame.
      entry.timer = window.setTimeout(() => {
        if (images.get(id) === entry) images.delete(id);
        void entry.url.then(
          (url) => URL.revokeObjectURL(url),
          () => {},
        );
      }, 250);
    },
  };
}
function AssetImage({ data, nodeKey }: { data: ImageData; nodeKey: NodeKey }) {
  useLanguage();
  const [editor] = useLexicalComposerContext();
  const [ratio, setRatio] = useState(1.8),
    [src, setSrc] = useState(''),
    [error, setError] = useState('');
  const [selected, setSelected] = useState(false),
    [menu, setMenu] = useState(false),
    [cropping, setCropping] = useState(false),
    [caption, setCaption] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const resize = useRef<{
    x: number;
    width: number;
    scale: number;
    next: number;
  } | null>(null);
  const figure = useRef<HTMLElement>(null);
  function edit(patch: Partial<ImageData>) {
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if (node instanceof ImageNode)
        node.getWritable().__data = { ...node.__data, ...patch };
    });
  }
  const keep = selected || cropping || caption || menu;
  const [near, setNear] = useState(false);
  useEffect(() => {
    const target = figure.current;
    if (!target || !('IntersectionObserver' in window)) {
      setNear(true);
      return;
    }
    let release: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        clearTimeout(release);
        if (entries[entries.length - 1].isIntersecting) setNear(true);
        else release = window.setTimeout(() => setNear(false), 1800);
      },
      { rootMargin: '480px' },
    );
    observer.observe(target);
    return () => {
      clearTimeout(release);
      observer.disconnect();
    };
  }, []);
  const load = near || keep;
  useEffect(() => {
    setError('');
    setSrc('');
    if (!load) return;
    const asset = acquire(data.assetId);
    let active = true;
    asset.url
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
      asset.release();
    };
  }, [data.assetId, load]);
  return (
    <figure
      ref={figure}
      tabIndex={0}
      className={`card-image nodrag nopan ${selected ? 'image-selected' : ''}`}
      style={{ width: previewWidth ?? data.width }}
      contentEditable={false}
      onClick={() => setSelected(true)}
      onFocus={() => setSelected(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setSelected(false);
          setMenu(false);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setSelected(true);
        setMenu(true);
      }}
    >
      {error ? (
        <span role="alert">{error}</span>
      ) : (
        <div
          className="image-window"
          style={{ aspectRatio: (ratio * data.crop.w) / data.crop.h }}
        >
          <img
            decoding="async"
            src={src || undefined}
            alt={data.alt}
            draggable={false}
            onLoad={(e) =>
              setRatio(
                e.currentTarget.naturalWidth / e.currentTarget.naturalHeight,
              )
            }
            style={{
              width: `${100 / data.crop.w}%`,
              height: `${100 / data.crop.h}%`,
              left: `${(-100 * data.crop.x) / data.crop.w}%`,
              top: `${(-100 * data.crop.y) / data.crop.h}%`,
            }}
          />
        </div>
      )}
      <figcaption>{data.alt}</figcaption>
      {selected && (
        <div className="image-actions">
          <button
            aria-label={tr('裁剪图片')}
            title={tr('裁剪图片')}
            onClick={() => {
              setCropping(true);
              setMenu(false);
            }}
          >
            {tr('裁剪')}
          </button>
          <button
            aria-label={tr('图片更多操作')}
            onClick={() => setMenu(!menu)}
          >
            <Icon name="more" />
          </button>
        </div>
      )}
      {menu && (
        <div
          className="image-context"
          role="menu"
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            role="menuitem"
            onClick={() => {
              setCropping(true);
              setMenu(false);
            }}
          >
            {tr('裁剪图片')}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              edit({ crop: { x: 0, y: 0, w: 1, h: 1 } });
              setMenu(false);
            }}
          >
            {tr('恢复完整图片')}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setCaption(!caption);
              setMenu(false);
            }}
          >
            {tr('编辑图片说明')}
          </button>
          <button
            role="menuitem"
            className="danger"
            onClick={() =>
              editor.update(() => $getNodeByKey(nodeKey)?.remove())
            }
          >
            {tr('移除此图片')}
          </button>
        </div>
      )}
      {selected && (
        <button
          className="image-resize-handle"
          aria-label={tr('调整图片大小')}
          title={tr('拖动调整图片大小')}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = figure.current!.getBoundingClientRect();
            resize.current = {
              x: e.clientX,
              width: figure.current!.clientWidth,
              scale: rect.width / figure.current!.clientWidth,
              next: data.width,
            };
          }}
          onPointerMove={(e) => {
            const r = resize.current;
            if (!r) return;
            r.next = Math.max(
              40,
              Math.min(3000, r.width + (e.clientX - r.x) / r.scale),
            );
            setPreviewWidth(r.next);
          }}
          onPointerUp={() => {
            if (resize.current) edit({ width: resize.current.next });
            resize.current = null;
            setPreviewWidth(null);
          }}
          onPointerCancel={() => {
            resize.current = null;
            setPreviewWidth(null);
          }}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault();
              edit({
                width: Math.max(
                  40,
                  Math.min(
                    3000,
                    data.width + (e.key === 'ArrowRight' ? 10 : -10),
                  ),
                ),
              });
            }
          }}
        />
      )}
      {caption && (
        <input
          aria-label={tr('图片说明')}
          value={data.alt}
          onChange={(e) => edit({ alt: e.target.value })}
        />
      )}
      {cropping && (
        <ImageCropDialog
          src={src}
          ratio={ratio}
          initial={data.crop}
          onClose={() => setCropping(false)}
          onApply={(crop) => {
            edit({ crop });
            setCropping(false);
          }}
        />
      )}
    </figure>
  );
}
export class ImageNode extends DecoratorNode<JSX.Element> {
  __data: ImageData;
  static getType() {
    return 'thought-image';
  }
  static clone(node: ImageNode) {
    return new ImageNode(node.__data, node.__key);
  }
  static importJSON(json: SerializedImage) {
    return new ImageNode({
      assetId: json.assetId,
      blockId: json.blockId,
      alt: json.alt,
      width: json.width,
      crop: { ...json.crop },
    });
  }
  constructor(data: ImageData, key?: NodeKey) {
    super(key);
    this.__data = { ...data, crop: { ...data.crop } };
  }
  createDOM() {
    const element = document.createElement('div');
    element.className = 'image-block';
    return element;
  }
  updateDOM() {
    return false;
  }
  exportJSON(): SerializedImage {
    return {
      ...super.exportJSON(),
      ...this.__data,
      crop: { ...this.__data.crop },
      type: 'thought-image',
      version: 1,
    };
  }
  decorate() {
    return <AssetImage data={this.__data} nodeKey={this.__key} />;
  }
}
