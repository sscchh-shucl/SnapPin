export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface MonitorInfo {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface DetectedWindow {
  hwnd: number;
  title: string;
  className: string;
  rect: Rect;
  zOrder: number;
  isChild: boolean;
}

export interface CaptureSessionMeta {
  sessionId: string;
  width: number;
  height: number;
  virtualX: number;
  virtualY: number;
  cursor: [number, number] | null;
  monitors: MonitorInfo[];
  windows: DetectedWindow[];
  timestampMs: number;
}

export interface PinWindowMeta {
  id: string;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  opacity: number;
  clickThrough: boolean;
  createdAt: number;
}

export interface LivePinMeta {
  id: string;
  sourceRect: Rect;
  fps: number;
  paused: boolean;
  opacity: number;
}

export type RecordingFormat = 'gif' | 'mp4';

export interface RecordingConfig {
  rect: Rect;
  format: RecordingFormat;
  fps: number;
  showCursor: boolean;
  outputPath?: string | null;
}

export interface RecordingStatus {
  recordingId: string;
  isRecording: boolean;
  isPaused: boolean;
  format: RecordingFormat;
  fps: number;
  elapsedMs: number;
  frameCount: number;
  rect: Rect;
  outputPath: string;
}

export interface OcrWord {
  text: string;
  rect: Rect;
}

export interface OcrLine {
  text: string;
  words: OcrWord[];
  rect: Rect;
}

export interface OcrResult {
  fullText: string;
  lines: OcrLine[];
  qrCodes: string[];
  language: string;
}

export interface ScrollSessionStatus {
  sessionId: string;
  isRunning: boolean;
  autoScroll: boolean;
  rect: Rect;
  stitchedWidth: number;
  stitchedHeight: number;
  frameCount: number;
  reachedBottom: boolean;
}

export type PinDoubleClickAction = 'thumbnail' | 'close' | 'copyAndClose';

export interface AppSettings {
  captureShortcut: string;
  pinClipboardShortcut: string;
  togglePinsShortcut: string;
  restorePinShortcut: string;
  defaultSaveDir: string;
  imageFormat: 'png' | 'jpg' | 'webp';
  jpegQuality: number;
  autoCopyOnDoubleClick: boolean;
  pinDoubleClickAction: PinDoubleClickAction;
  recordingFps: number;
  recordingFormat: RecordingFormat;
  livePinFps: number;
  launchAtStartup: boolean;
}

export type AnnotationTool =
  | 'select'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter'
  | 'mosaic'
  | 'blur'
  | 'text'
  | 'step';

export interface BaseAnnotation {
  id: string;
  type: Exclude<AnnotationTool, 'select'>;
  color: string;
  strokeWidth: number;
}

export interface RectAnnotation extends BaseAnnotation {
  type: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  filled: boolean;
}

export interface EllipseAnnotation extends BaseAnnotation {
  type: 'ellipse';
  x: number;
  y: number;
  width: number;
  height: number;
  filled: boolean;
}

export interface ArrowAnnotation extends BaseAnnotation {
  type: 'arrow';
  start: Point;
  end: Point;
}

export interface LineAnnotation extends BaseAnnotation {
  type: 'line';
  start: Point;
  end: Point;
}

export interface PenAnnotation extends BaseAnnotation {
  type: 'pen' | 'highlighter';
  points: Point[];
}

export interface MosaicAnnotation extends BaseAnnotation {
  type: 'mosaic' | 'blur';
  points: Point[];
  blockSize: number;
}

export interface TextAnnotation extends BaseAnnotation {
  type: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number;
  withBackground: boolean;
}

export interface StepAnnotation extends BaseAnnotation {
  type: 'step';
  x: number;
  y: number;
  number: number;
  radius: number;
}

export type AnnotationItem =
  | RectAnnotation
  | EllipseAnnotation
  | ArrowAnnotation
  | LineAnnotation
  | PenAnnotation
  | MosaicAnnotation
  | TextAnnotation
  | StepAnnotation;

export type SelectionHandle =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w'
  | 'move';
