import React, { useEffect, useState } from 'react';
import { FolderOpen, Keyboard, Monitor, Pin, Save, Settings2, Video } from 'lucide-react';
import { getSettings, saveSettings, triggerCapture } from '@/services/tauri-bridge';
import type { AppSettings, PinDoubleClickAction, RecordingFormat } from '@/types';

type TabKey = 'general' | 'capture' | 'pin' | 'record';

/**
 * SnapPin 偏好设置中心：自定义全局快捷键、截图保存目录与画质、贴图/动态贴图行为及录屏参数
 */
export const SettingsPanel: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('general');
  const [recordingShortcutField, setRecordingShortcutField] = useState<
    keyof Pick<
      AppSettings,
      | 'captureShortcut'
      | 'pinClipboardShortcut'
      | 'togglePinsShortcut'
      | 'restorePinShortcut'
    > | null
  >(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    getSettings()
      .then(setSettings)
      .catch(() => {});
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2000);
  };

  // 实时捕获用户按下的组合热键
  useEffect(() => {
    if (!recordingShortcutField || !settings) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingShortcutField(null);
        return;
      }

      const ignoredModifiers = ['Control', 'Shift', 'Alt', 'Meta'];
      if (ignoredModifiers.includes(e.key)) {
        return;
      }

      const parts: string[] = [];
      if (e.ctrlKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');

      let keyName = e.key;
      if (keyName.length === 1) keyName = keyName.toUpperCase();
      if (keyName === ' ') keyName = 'Space';
      parts.push(keyName);

      const accelerator = parts.join('+');
      setSettings((prev) => (prev ? { ...prev, [recordingShortcutField]: accelerator } : prev));
      setRecordingShortcutField(null);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingShortcutField, settings]);

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await saveSettings(settings);
      setSettings(updated);
      showToast('设置已保存并立即生效');
    } catch (err) {
      showToast(`保存失败：${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  if (!settings) {
    return (
      <div
        style={{
          height: '100vh',
          background: 'var(--bg-panel-solid)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-secondary)',
        }}
      >
        正在加载偏好设置...
      </div>
    );
  }

  const tabs: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'general', label: '快捷键与常规', icon: <Keyboard size={16} /> },
    { key: 'capture', label: '截图与导出', icon: <Monitor size={16} /> },
    { key: 'pin', label: '贴图与实时镜像', icon: <Pin size={16} /> },
    { key: 'record', label: '区域录屏', icon: <Video size={16} /> },
  ];

  return (
    <div
      style={{
        display: 'flex',
        height: '100vh',
        background: '#0f141e',
        color: 'var(--text-primary)',
      }}
    >
      {/* 左侧导航栏 */}
      <aside
        style={{
          width: 204,
          background: '#131926',
          borderRight: '1px solid var(--border-subtle)',
          padding: '18px 12px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 9,
              padding: '4px 10px 18px',
            }}
          >
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                background: 'linear-gradient(135deg, #0ea5e9, #38bdf8)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Settings2 size={16} color="#fff" />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>SnapPin</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>实时截屏效率工具</div>
            </div>
          </div>

          <nav style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  padding: '9px 12px',
                  borderRadius: 8,
                  fontSize: 13,
                  fontWeight: activeTab === tab.key ? 600 : 400,
                  background: activeTab === tab.key ? 'var(--bg-active)' : 'transparent',
                  color: activeTab === tab.key ? 'var(--accent)' : 'var(--text-secondary)',
                  textAlign: 'left',
                }}
              >
                {tab.icon}
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        <button
          type="button"
          onClick={() => void triggerCapture()}
          style={{
            padding: '9px 12px',
            borderRadius: 8,
            background: 'rgba(56, 189, 248, 0.14)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: 'var(--accent)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          立即测试截屏 ({settings.captureShortcut})
        </button>
      </aside>

      {/* 右侧设置表单区 */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px 28px' }}>
          {activeTab === 'general' && (
            <Section title="全局快捷键与启动项" desc="点击快捷键输入框后直接按下新的组合键即可录制">
              <ShortcutRow
                label="开始截屏"
                value={settings.captureShortcut}
                recording={recordingShortcutField === 'captureShortcut'}
                onStartRecord={() => setRecordingShortcutField('captureShortcut')}
              />
              <ShortcutRow
                label="剪贴板内容一键贴图"
                value={settings.pinClipboardShortcut}
                recording={recordingShortcutField === 'pinClipboardShortcut'}
                onStartRecord={() => setRecordingShortcutField('pinClipboardShortcut')}
              />
              <ShortcutRow
                label="一键隐藏 / 显示全部贴图"
                value={settings.togglePinsShortcut}
                recording={recordingShortcutField === 'togglePinsShortcut'}
                onStartRecord={() => setRecordingShortcutField('togglePinsShortcut')}
              />
              <ShortcutRow
                label="恢复最近关闭的贴图"
                value={settings.restorePinShortcut}
                recording={recordingShortcutField === 'restorePinShortcut'}
                onStartRecord={() => setRecordingShortcutField('restorePinShortcut')}
              />

              <ToggleRow
                label="Windows 开机自动启动"
                desc="随系统登录自动静默驻留托盘，随时响应快捷键"
                checked={settings.launchAtStartup}
                onChange={(checked) => setSettings({ ...settings, launchAtStartup: checked })}
              />
            </Section>
          )}

          {activeTab === 'capture' && (
            <Section title="截图保存与交互" desc="配置默认导出目录、图片格式及双击选区快捷行为">
              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  默认截图与录屏保存目录
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={settings.defaultSaveDir}
                    onChange={(e) => setSettings({ ...settings, defaultSaveDir: e.target.value })}
                    style={inputStyle}
                  />
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: '0 10px',
                      borderRadius: 7,
                      background: 'rgba(255,255,255,0.06)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <FolderOpen size={15} />
                  </span>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 18 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    默认保存格式
                  </label>
                  <select
                    value={settings.imageFormat}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        imageFormat: e.target.value as AppSettings['imageFormat'],
                      })
                    }
                    style={inputStyle}
                  >
                    <option value="png" style={{ background: '#131926' }}>PNG（无损高清推荐）</option>
                    <option value="jpg" style={{ background: '#131926' }}>JPG（体积更小）</option>
                    <option value="webp" style={{ background: '#131926' }}>WebP（现代高压缩）</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    JPG 压缩画质 ({settings.jpegQuality}%)
                  </label>
                  <input
                    type="range"
                    min={60}
                    max={100}
                    value={settings.jpegQuality}
                    onChange={(e) =>
                      setSettings({ ...settings, jpegQuality: Number(e.target.value) })
                    }
                    style={{ width: '100%', marginTop: 8 }}
                  />
                </div>
              </div>

              <ToggleRow
                label="双击截屏选区直接复制并完成"
                desc="选中截图区域后双击左键即可快速写入剪贴板并退出"
                checked={settings.autoCopyOnDoubleClick}
                onChange={(checked) =>
                  setSettings({ ...settings, autoCopyOnDoubleClick: checked })
                }
              />
            </Section>
          )}

          {activeTab === 'pin' && (
            <Section title="静态贴图与实时动态贴图" desc="优化悬浮贴图操作习惯与动态镜像刷新率">
              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  双击静态贴图动作
                </label>
                <select
                  value={settings.pinDoubleClickAction}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      pinDoubleClickAction: e.target.value as PinDoubleClickAction,
                    })
                  }
                  style={inputStyle}
                >
                  <option value="thumbnail" style={{ background: '#131926' }}>切换 128×128 缩略图模式</option>
                  <option value="close" style={{ background: '#131926' }}>直接关闭贴图（可快捷键恢复）</option>
                  <option value="copyAndClose" style={{ background: '#131926' }}>复制贴图并关闭</option>
                </select>
              </div>

              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  实时动态贴图默认目标帧率 ({settings.livePinFps} FPS)
                </label>
                <input
                  type="range"
                  min={15}
                  max={60}
                  step={5}
                  value={settings.livePinFps}
                  onChange={(e) => setSettings({ ...settings, livePinFps: Number(e.target.value) })}
                  style={{ width: '100%' }}
                />
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                  推荐 30 FPS（流畅且极低 CPU 占用）；监控高频动画或视频可调至 60 FPS。
                </div>
              </div>
            </Section>
          )}

          {activeTab === 'record' && (
            <Section title="区域实时录屏默认值" desc="支持零依赖高质量 GIF 与 Windows 硬件加速 H.264 MP4">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    默认录屏封装格式
                  </label>
                  <select
                    value={settings.recordingFormat}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        recordingFormat: e.target.value as RecordingFormat,
                      })
                    }
                    style={inputStyle}
                  >
                    <option value="gif" style={{ background: '#131926' }}>GIF 动图（自动合并静止帧）</option>
                    <option value="mp4" style={{ background: '#131926' }}>MP4 视频（H.264 硬件编码）</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    默认录屏帧率
                  </label>
                  <select
                    value={settings.recordingFps}
                    onChange={(e) =>
                      setSettings({ ...settings, recordingFps: Number(e.target.value) })
                    }
                    style={inputStyle}
                  >
                    <option value={15} style={{ background: '#131926' }}>15 FPS（最省体积）</option>
                    <option value={24} style={{ background: '#131926' }}>24 FPS（流畅平衡推荐）</option>
                    <option value={30} style={{ background: '#131926' }}>30 FPS（高流畅度）</option>
                  </select>
                </div>
              </div>
            </Section>
          )}
        </div>

        {/* 底部保存栏 */}
        <footer
          style={{
            padding: '14px 28px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'flex-end',
            background: '#131926',
          }}
        >
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 18px',
              borderRadius: 8,
              background: 'var(--accent-strong)',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            <Save size={15} />
            {saving ? '保存中...' : '保存并应用设置'}
          </button>
        </footer>
      </main>

      {toast && <div className="floating-toast">{toast}</div>}
    </div>
  );
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: 36,
  padding: '0 11px',
  borderRadius: 8,
  border: '1px solid var(--border-subtle)',
  background: '#171e2d',
  color: 'var(--text-primary)',
  fontSize: 13,
  outline: 'none',
};

const Section: React.FC<{ title: string; desc: string; children: React.ReactNode }> = ({
  title,
  desc,
  children,
}) => (
  <div>
    <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>{title}</h2>
    <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 20 }}>{desc}</p>
    {children}
  </div>
);

const ShortcutRow: React.FC<{
  label: string;
  value: string;
  recording: boolean;
  onStartRecord: () => void;
}> = ({ label, value, recording, onStartRecord }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '11px 14px',
      borderRadius: 9,
      background: '#151c2b',
      border: '1px solid var(--border-subtle)',
      marginBottom: 10,
    }}
  >
    <span style={{ fontSize: 13 }}>{label}</span>
    <button
      type="button"
      onClick={onStartRecord}
      style={{
        minWidth: 136,
        height: 30,
        padding: '0 12px',
        borderRadius: 7,
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        fontWeight: 600,
        border: recording ? '1.5px solid #38bdf8' : '1px solid var(--border-subtle)',
        background: recording ? 'rgba(56, 189, 248, 0.16)' : '#1d2638',
        color: recording ? '#38bdf8' : 'var(--text-primary)',
      }}
    >
      {recording ? '请按下快捷键...' : value}
    </button>
  </div>
);

const ToggleRow: React.FC<{
  label: string;
  desc: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}> = ({ label, desc, checked, onChange }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '12px 14px',
      borderRadius: 9,
      background: '#151c2b',
      border: '1px solid var(--border-subtle)',
      marginTop: 14,
    }}
  >
    <div>
      <div style={{ fontSize: 13, fontWeight: 500 }}>{label}</div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{desc}</div>
    </div>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      style={{ width: 18, height: 18, accentColor: '#0ea5e9', cursor: 'pointer' }}
    />
  </div>
);
