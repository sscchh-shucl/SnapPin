import { useCallback, useMemo, useState } from 'react';
import type { AnnotationItem, AnnotationTool } from '@/types';

export interface AnnotationStyleState {
  color: string;
  strokeWidth: number;
  filled: boolean;
  mosaicBlockSize: number;
  fontSize: number;
  textWithBackground: boolean;
}

const DEFAULT_STYLE: AnnotationStyleState = {
  color: '#fa5151',
  strokeWidth: 4,
  filled: false,
  mosaicBlockSize: 14,
  fontSize: 22,
  textWithBackground: false,
};

/**
 * 管理截图/贴图上的矢量标注列表、微信风格工具切换（再点取消）与无限撤销/重做栈
 */
export function useAnnotations() {
  const [activeTool, setActiveTool] = useState<AnnotationTool>('select');
  const [style, setStyle] = useState<AnnotationStyleState>(DEFAULT_STYLE);
  const [past, setPast] = useState<AnnotationItem[][]>([]);
  const [items, setItems] = useState<AnnotationItem[]>([]);
  const [future, setFuture] = useState<AnnotationItem[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 微信交互习惯：再次点击已激活的工具按钮，取消绘制态回到选区调整/移动态
  const toggleTool = useCallback((tool: AnnotationTool) => {
    setActiveTool((prev) => (prev === tool ? 'select' : tool));
  }, []);

  const commit = useCallback((nextItems: AnnotationItem[]) => {
    setItems((prev) => {
      setPast((p) => [...p.slice(-49), prev]);
      setFuture([]);
      return nextItems;
    });
  }, []);

  const addItem = useCallback(
    (item: AnnotationItem) => {
      commit([...items, item]);
      setSelectedId(item.id);
    },
    [commit, items],
  );

  const updateItemLive = useCallback((updated: AnnotationItem) => {
    setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
  }, []);

  const pushSnapshotBeforeLiveEdit = useCallback(() => {
    setPast((p) => [...p.slice(-49), items]);
    setFuture([]);
  }, [items]);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    commit(items.filter((it) => it.id !== selectedId));
    setSelectedId(null);
  }, [commit, items, selectedId]);

  const undo = useCallback(() => {
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1];
      setFuture((f) => [items, ...f]);
      setItems(previous);
      setSelectedId(null);
      return prevPast.slice(0, -1);
    });
  }, [items]);

  const redo = useCallback(() => {
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const next = prevFuture[0];
      setPast((p) => [...p, items]);
      setItems(next);
      setSelectedId(null);
      return prevFuture.slice(1);
    });
  }, [items]);

  const resetAll = useCallback(() => {
    setPast([]);
    setItems([]);
    setFuture([]);
    setSelectedId(null);
    setActiveTool('select');
  }, []);

  const nextStepNumber = useMemo(() => {
    let maxNum = 0;
    for (const item of items) {
      if (item.type === 'step') {
        maxNum = Math.max(maxNum, item.number);
      }
    }
    return maxNum + 1;
  }, [items]);

  const updateStyle = useCallback((patch: Partial<AnnotationStyleState>) => {
    setStyle((prev) => ({ ...prev, ...patch }));
  }, []);

  return useMemo(
    () => ({
      activeTool,
      setActiveTool,
      toggleTool,
      style,
      updateStyle,
      items,
      selectedId,
      setSelectedId,
      addItem,
      updateItemLive,
      pushSnapshotBeforeLiveEdit,
      deleteSelected,
      undo,
      redo,
      resetAll,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      nextStepNumber,
    }),
    [
      activeTool,
      toggleTool,
      style,
      updateStyle,
      items,
      selectedId,
      addItem,
      updateItemLive,
      pushSnapshotBeforeLiveEdit,
      deleteSelected,
      undo,
      redo,
      resetAll,
      past.length,
      future.length,
      nextStepNumber,
    ],
  );
}
