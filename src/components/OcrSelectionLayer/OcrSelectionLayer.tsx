import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, QrCode, X } from 'lucide-react';
import type { OcrResult, OcrWord } from '@/types';

interface FlatWord extends OcrWord {
  flatIndex: number;
  lineIndex: number;
}

interface OcrSelectionLayerProps {
  result: OcrResult;
  imageWidth: number;
  imageHeight: number;
  onCopyText: (text: string) => void;
  onClose: () => void;
}

/**
 * 透明词级 OCR 覆盖层：支持像网页文字一样在截图或贴图原图上直接鼠标划词选中并复制
 */
export const OcrSelectionLayer: React.FC<OcrSelectionLayerProps> = ({
  result,
  imageWidth,
  imageHeight,
  onCopyText,
  onClose,
}) => {
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);

  const flatWords = useMemo<FlatWord[]>(() => {
    const list: FlatWord[] = [];
    result.lines.forEach((line, lineIndex) => {
      line.words.forEach((word) => {
        list.push({ ...word, flatIndex: list.length, lineIndex });
      });
    });
    return list;
  }, [result]);

  const selectedRange = useMemo<[number, number] | null>(() => {
    if (anchorIndex === null || focusIndex === null) return null;
    return [Math.min(anchorIndex, focusIndex), Math.max(anchorIndex, focusIndex)];
  }, [anchorIndex, focusIndex]);

  const selectedText = useMemo(() => {
    if (!selectedRange) return '';
    const [start, end] = selectedRange;
    const picked = flatWords.slice(start, end + 1);
    if (picked.length === 0) return '';

    const parts: string[] = [];
    let currentLine = picked[0].lineIndex;
    let lineBuf = '';

    for (const w of picked) {
      if (w.lineIndex !== currentLine) {
        parts.push(lineBuf);
        lineBuf = w.text;
        currentLine = w.lineIndex;
      } else {
        if (lineBuf.length > 0) {
          const prevChar = lineBuf[lineBuf.length - 1];
          const currChar = w.text[0];
          const isCjk =
            /[\u3000-\u9fff\uff00-\uffef]/.test(prevChar) ||
            /[\u3000-\u9fff\uff00-\uffef]/.test(currChar);
          if (!isCjk) lineBuf += ' ';
        }
        lineBuf += w.text;
      }
    }
    if (lineBuf) parts.push(lineBuf);
    return parts.join('\n');
  }, [flatWords, selectedRange]);

  const handleCopySelectionOrAll = useCallback(() => {
    const text = selectedText.trim() || result.fullText.trim();
    if (text) {
      onCopyText(text);
    }
  }, [onCopyText, result.fullText, selectedText]);

  useEffect(() => {
    const onWindowMouseUp = () => setIsSelecting(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        e.stopPropagation();
        handleCopySelectionOrAll();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        if (flatWords.length > 0) {
          setAnchorIndex(0);
          setFocusIndex(flatWords.length - 1);
        }
      }
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [flatWords.length, handleCopySelectionOrAll]);

  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 45,
        cursor: 'text',
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) {
          setAnchorIndex(null);
          setFocusIndex(null);
        }
      }}
    >
      {/* 词级可划选热区 */}
      {flatWords.map((word) => {
        const isHighlighted =
          selectedRange !== null &&
          word.flatIndex >= selectedRange[0] &&
          word.flatIndex <= selectedRange[1];

        return (
          <div
            key={word.flatIndex}
            title={word.text}
            onMouseDown={(e) => {
              e.stopPropagation();
              setAnchorIndex(word.flatIndex);
              setFocusIndex(word.flatIndex);
              setIsSelecting(true);
            }}
            onMouseEnter={() => {
              if (isSelecting) {
                setFocusIndex(word.flatIndex);
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              // 双击快速选中整行文字
              const lineWords = flatWords.filter((w) => w.lineIndex === word.lineIndex);
              if (lineWords.length > 0) {
                setAnchorIndex(lineWords[0].flatIndex);
                setFocusIndex(lineWords[lineWords.length - 1].flatIndex);
              }
            }}
            style={{
              position: 'absolute',
              left: `${(word.rect.x / safeW) * 100}%`,
              top: `${(word.rect.y / safeH) * 100}%`,
              width: `${(word.rect.width / safeW) * 100}%`,
              height: `${(word.rect.height / safeH) * 100}%`,
              backgroundColor: isHighlighted
                ? 'rgba(56, 189, 248, 0.42)'
                : 'rgba(56, 189, 248, 0.08)',
              borderBottom: isHighlighted
                ? '1.5px solid #38bdf8'
                : '1px dashed rgba(56, 189, 248, 0.42)',
              borderRadius: 2,
              transition: 'background-color 0.08s ease',
            }}
          />
        );
      })}

      {/* 右上角轻量 OCR 操作条 */}
      <div
        className="glass-panel"
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 8,
          right: 8,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 8px',
          borderRadius: 8,
          cursor: 'default',
          zIndex: 55,
        }}
      >
        <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>
          OCR ({result.lines.length} 行)
        </span>
        <button
          type="button"
          onClick={handleCopySelectionOrAll}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '3px 8px',
            borderRadius: 5,
            background: 'var(--accent-strong)',
            color: '#fff',
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          <Copy size={12} />
          {selectedText ? '复制选中' : '复制全部'}
        </button>
        <button
          type="button"
          className="tool-btn danger"
          style={{ width: 22, height: 22 }}
          title="退出 OCR 选字层"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {/* 若检测到二维码，底部弹出快捷复制卡片 */}
      {result.qrCodes.length > 0 && (
        <div
          className="glass-panel"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: 8,
            bottom: 8,
            maxWidth: 'calc(100% - 16px)',
            padding: '6px 10px',
            borderRadius: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            cursor: 'default',
            zIndex: 55,
          }}
        >
          {result.qrCodes.map((qr, idx) => (
            <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <QrCode size={14} color="#38bdf8" style={{ flexShrink: 0 }} />
              <span
                style={{
                  fontSize: 11,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 260,
                }}
                title={qr}
              >
                {qr}
              </span>
              <button
                type="button"
                onClick={() => onCopyText(qr)}
                style={{
                  padding: '2px 7px',
                  borderRadius: 4,
                  background: 'rgba(56, 189, 248, 0.2)',
                  color: 'var(--accent)',
                  fontSize: 11,
                  flexShrink: 0,
                }}
              >
                复制二维码
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
