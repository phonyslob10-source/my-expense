import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AuthMember } from './types'
import { partnerOf } from './authPreferences'

export function AuthSheet({
  open,
  currentUser,
  authEnabled,
  onClose,
  onLogin,
  onLogout,
}: {
  open: boolean
  currentUser: AuthMember | null
  authEnabled: boolean
  onClose: () => void
  onLogin: (member: AuthMember, password: string) => Promise<void>
  onLogout: () => void
}) {
  const [selected, setSelected] = useState<AuthMember>(currentUser ?? 'Jerry')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open) return
    setSelected(currentUser ?? 'Jerry')
    setPassword('')
    setError('')
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, currentUser, loading, onClose])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!password.trim()) {
      setError('请输入密码 / PIN')
      return
    }
    setLoading(true)
    setError('')
    try {
      await onLogin(selected, password.trim())
      setPassword('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setLoading(false)
    }
  }

  return createPortal(
    <div className="wheel-backdrop" onClick={() => !loading && onClose()}>
      <div
        className="wheel-sheet auth-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="登录家庭成员账户"
        onClick={e => e.stopPropagation()}
      >
        <div className="wheel-handle" aria-hidden="true" />
        <div className="wheel-toolbar">
          <button type="button" className="wheel-action wheel-cancel" onClick={onClose} disabled={loading}>关闭</button>
          <div className="wheel-heading">
            <strong>{currentUser ? '切换成员账户' : '成员登录'}</strong>
            <small>登录后可记本人账，共同账需对方审批</small>
          </div>
          <span style={{ width: 52 }} aria-hidden="true" />
        </div>

        <form className="auth-form" onSubmit={e => void handleSubmit(e)}>
          <div className="auth-member-grid" role="group" aria-label="选择成员">
            {(['Jerry', 'Flora'] as AuthMember[]).map(m => (
              <button
                key={m}
                type="button"
                className={`auth-member-btn${selected === m ? ' selected' : ''}`}
                aria-pressed={selected === m}
                onClick={() => { setSelected(m); setError('') }}
              >
                <i className={`acc-avatar ${m === 'Flora' ? 'flora' : 'jerry'}`} aria-hidden="true">{m[0]}</i>
                <div>
                  <strong>{m}</strong>
                  <small>{currentUser === m ? '当前已登录' : `共同账由 ${partnerOf(m)} 审批`}</small>
                </div>
              </button>
            ))}
          </div>

          {!authEnabled && (
            <div className="budget-recon-banner is-info" style={{ marginTop: 10 }}>
              <span>服务端尚未配置成员密码，当前为免登录兼容模式。</span>
            </div>
          )}

          {/* Standard username + current-password enables iOS Face ID / Android biometric password autofill. */}
          <input type="text" name="username" value={selected} autoComplete="username" readOnly hidden />

          <label className="auth-pin-label">
            <span>{selected} 的登录密码 / PIN</span>
            <input
              type="password"
              name="password"
              aria-label="登录密码"
              autoComplete="current-password"
              placeholder="请输入密码或 PIN"
              value={password}
              onChange={e => { setPassword(e.target.value); setError('') }}
              disabled={!authEnabled || loading}
            />
          </label>

          {error && <div className="budget-error" role="alert">{error}</div>}

          <p className="hint" style={{ margin: '6px 0 12px' }}>
            在 iPhone Safari / Android 登录时选择“存储密码”，下次即可直接用面容 ID / 指纹一键填充。
          </p>

          <button type="submit" className="primary wide" disabled={!authEnabled || loading}>
            {loading ? '验证中…' : `以 ${selected} 身份登录`}
          </button>

          {currentUser && (
            <button
              type="button"
              className="secondary wide"
              onClick={() => { onLogout(); onClose() }}
              disabled={loading}
            >
              退出 {currentUser} 登录
            </button>
          )}
        </form>
      </div>
    </div>,
    document.body
  )
}
