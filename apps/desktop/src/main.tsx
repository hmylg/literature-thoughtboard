import { tr, syncLanguage } from './i18n';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyAppearance, readAppearance } from './appearance';
import { installCanvasWheel } from './canvasWheel';
import { installDesktopGuards } from './desktopGuards';
syncLanguage();
installDesktopGuards();
installCanvasWheel();
void applyAppearance(readAppearance()).catch((e) =>
  console.warn(tr('显示设置加载失败'), e),
);
createRoot(document.getElementById('root')!).render(<App />);
