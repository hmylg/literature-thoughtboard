import { tr, locale } from './i18n';
import { Dialog } from './Dialog';
import { installDesktopGuards } from './desktopGuards';
// The illustrated setup guide ships inside the app (apps/desktop/public/guide)
// so it opens offline, from the installed build, without a browser or a new
// plugin. It is plain static HTML served from the app's own origin.
export const SETUP_GUIDE_URL = 'guide/index.html';
export function GuideDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title={tr('图解：连接智能体')}
      onClose={onClose}
      className="guide-dialog"
    >
      <iframe
        className="guide-frame"
        src={locale() === 'en' ? 'guide/en.html' : SETUP_GUIDE_URL}
        title={tr('连接智能体的图解步骤')}
        onLoad={(event) => {
          // After a contents link is clicked, keys stay in the iframe.
          // Bind to this document only, never to the standalone guide.
          const frame = event.currentTarget.contentDocument?.defaultView;
          if (!frame) return;
          installDesktopGuards(frame);
          frame.addEventListener('keydown', (key) => {
            if (key.key !== 'Escape' || key.isComposing) return;
            key.preventDefault();
            onClose();
          });
        }}
      />
    </Dialog>
  );
}
