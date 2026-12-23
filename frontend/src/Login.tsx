import { useEffect, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Button, Input } from 'antd'
import { Lock, ShieldCheck, User } from 'lucide-react'
import brand from './brand.json'
import { sanitizeNextPath, useAuth, type AuthUser } from './auth'
import './login.css'

export default function Login() {
  const { user, setUser } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const nextPath = sanitizeNextPath(params.get('next'))

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    document.title = '登录 · ShopPulse'
  }, [])

  useEffect(() => {
    if (user) navigate(nextPath, { replace: true })
  }, [user, nextPath, navigate])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('请输入账号和密码')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setError(typeof body?.detail === 'string' ? body.detail : '登录失败，请稍后重试')
        return
      }
      setUser(body as AuthUser)
      navigate(nextPath, { replace: true })
    } catch {
      setError('无法连接后端服务，请检查服务是否已启动')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="loginRoot">
      <div className="loginCard">
        <div className="loginBrand">
          <img src={brand.mark} alt="" />
          <div>
            <h1>ShopPulse</h1>
            <p>多平台电商监控与客服质检</p>
          </div>
        </div>

        {error && <Alert type="error" showIcon style={{ marginBottom: 16 }} title={error} />}

        <form className="loginForm" onSubmit={onSubmit}>
          <div className="loginField">
            <label htmlFor="login-username">账号</label>
            <Input
              id="login-username"
              size="large"
              autoComplete="username"
              prefix={<User size={15} style={{ color: '#8a96a3' }} />}
              placeholder="请输入登录账号（默认 admin）"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="loginField">
            <label htmlFor="login-password">密码</label>
            <Input.Password
              id="login-password"
              size="large"
              autoComplete="current-password"
              prefix={<Lock size={15} style={{ color: '#8a96a3' }} />}
              placeholder="请输入密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={submitting}
            style={{ marginTop: 4 }}
          >
            登录
          </Button>
        </form>

        <div className="loginFooter">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={14} style={{ color: '#00777a' }} />
            本地账号会话与 CSRF 双重保护
          </span>
          <span>业务账号与平台账密隔离</span>
        </div>
      </div>
    </div>
  )
}
