import React, { useMemo } from 'react';
import { CaptureOverlay } from '@/components/CaptureOverlay/CaptureOverlay';
import { LivePinViewer } from '@/components/LivePinViewer/LivePinViewer';
import { PinViewer } from '@/components/PinViewer/PinViewer';
import { RecorderFrame } from '@/components/RecorderOverlay/RecorderFrame';
import { RecorderHud } from '@/components/RecorderOverlay/RecorderHud';
import { ScrollFrame } from '@/components/ScrollCapturePreview/ScrollFrame';
import { ScrollHud } from '@/components/ScrollCapturePreview/ScrollHud';
import { SettingsPanel } from '@/components/SettingsPanel/SettingsPanel';

/**
 * 多窗口视图路由器：根据 Tauri 窗口 URL 参数 (?view=...) 分发至对应的轻量专属界面
 */
export const App: React.FC = () => {
  const { view, id } = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      view: params.get('view') ?? 'settings',
      id: params.get('id') ?? '',
    };
  }, []);

  switch (view) {
    case 'capture':
      return <CaptureOverlay />;
    case 'pin':
      return <PinViewer pinId={id} />;
    case 'live':
      return <LivePinViewer liveId={id} />;
    case 'recorder-frame':
      return <RecorderFrame />;
    case 'recorder-hud':
      return <RecorderHud />;
    case 'scroll-frame':
      return <ScrollFrame />;
    case 'scroll-hud':
      return <ScrollHud />;
    case 'settings':
    default:
      return <SettingsPanel />;
  }
};

export default App;
