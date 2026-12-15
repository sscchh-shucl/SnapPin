import React from 'react';

/**
 * 滚动长截图区域镂空青色边框（鼠标穿透且不入镜）
 */
export const ScrollFrame: React.FC = () => (
  <div
    style={{
      position: 'fixed',
      inset: 0,
      border: '2.5px solid #38bdf8',
      boxSizing: 'border-box',
      pointerEvents: 'none',
      borderRadius: 2,
      boxShadow: 'inset 0 0 0 1px rgba(255, 255, 255, 0.35)',
    }}
  />
);
