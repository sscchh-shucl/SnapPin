import React from 'react';

/**
 * 区域录屏镂空红色指示边框（鼠标完全穿透且已开启 WDA_EXCLUDEFROMCAPTURE，绝不入镜）
 */
export const RecorderFrame: React.FC = () => (
  <div
    style={{
      position: 'fixed',
      inset: 0,
      border: '2.5px dashed #f43f5e',
      boxSizing: 'border-box',
      pointerEvents: 'none',
      borderRadius: 2,
      boxShadow: 'inset 0 0 0 1px rgba(255, 255, 255, 0.35)',
    }}
  />
);
