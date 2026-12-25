import { FONT_SIZE_OPTIONS, type FontSize } from './fontPreferences'
import { THEME_OPTIONS, type ThemeMode } from './themePreferences'

export function FontSettings({
  value,
  onChange,
  theme,
  onThemeChange,
}: {
  value: FontSize
  onChange: (value: FontSize) => void
  theme: ThemeMode
  onThemeChange: (value: ThemeMode) => void
}) {
  return <section className="panel settings-card">
    <div className="settings-section-head">
      <i className="settings-head-icon is-violet" aria-hidden="true">◐</i>
      <div className="panel-title">外观与显示</div>
    </div>
    <p className="hint">使用当前设备的系统字体。字号与主题仅保存在这台设备，切换后立即生效。</p>
    <div className="settings-sub-label">字体大小</div>
    <div className="font-size-options" role="group" aria-label="字体大小">
      {FONT_SIZE_OPTIONS.map(option => <button
        key={option.value}
        type="button"
        aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}
      >{option.label}</button>)}
    </div>
    <div className="settings-sub-label" style={{ marginTop: 14 }}>主题外观</div>
    <div className="font-size-options" role="group" aria-label="主题外观">
      {THEME_OPTIONS.map(option => <button
        key={option.value}
        type="button"
        aria-pressed={theme === option.value}
        onClick={() => onThemeChange(option.value)}
      >{option.label}</button>)}
    </div>
    <div className="font-preview">
      <span className="tx-avatar tone-food" aria-hidden="true">食</span>
      <span>示例：今天支出 ¥26.00</span>
    </div>
  </section>
}
