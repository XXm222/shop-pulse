import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

export type AppScope = 'shop_monitor' | 'industry_monitor'
export type RoleName = 'admin' | 'operator' | 'viewer'

export interface AuthConfigState {
  auth_enabled: boolean
  local_login_enabled: boolean
  sso_enabled: boolean
  authenticated?: boolean
  sso_apps: never[]
}

export interface AuthUser {
  local_user_ref: string
  username: string
  display_name: string
  role: RoleName
  app_roles: Partial<Record<AppScope, RoleName>>
  allowed_apps: AppScope[]
  auth_source: 'local'
  application: string
  must_change_password: boolean
  csrf_token: string
  csrf_cookie_name: string
}

const activeCsrfByScope: Partial<Record<AppScope | 'default', string>> = {}

export function setActiveCsrf(scope: AppScope | undefined, token: string) {
  activeCsrfByScope[scope ?? 'default'] = token
  if (!scope) activeCsrfByScope.default = token
}

export function clearActiveCsrf(scope?: AppScope) {
  if (scope) delete activeCsrfByScope[scope]
  else {
    delete activeCsrfByScope.default
    delete activeCsrfByScope.shop_monitor
    delete activeCsrfByScope.industry_monitor
  }
}

export function getCookie(name: string): string {
  const prefix = name + '='
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length))
    }
  }
  return ''
}

export function readCsrfToken(app?: AppScope): string {
  const live = app ? activeCsrfByScope[app] || activeCsrfByScope.default : activeCsrfByScope.default
  if (live) return live
  return getCookie('sp_csrf')
}

export function scopeForPath(pathname: string): AppScope | undefined {
  const clean = pathname.replace(/\/$/, '') || '/'
  if (clean === '/api-docs' || clean === '/login') return undefined
  if (clean === '/industry') return 'industry_monitor'
  return 'shop_monitor'
}

export function sanitizeNextPath(raw: string | null): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/'
  if (trimmed.startsWith('/login')) return '/'
  return trimmed
}

export function userCanAccessScope(user: AuthUser | null, scope?: AppScope): boolean {
  if (!user) return false
  if (!scope) return true
  return user.allowed_apps.includes(scope)
}

export function roleLabel(role: RoleName): string {
  return role === 'admin' ? '管理员' : role === 'operator' ? '运营' : '只读'
}

export function effectiveAppRole(user: AuthUser, app?: AppScope): RoleName {
  if (app && user.app_roles[app]) return user.app_roles[app]!
  return user.role
}

export function redirectToLogin() {
  clearActiveCsrf()
  const target = window.location.pathname + window.location.search + window.location.hash
  if (window.location.pathname.replace(/\/$/, '') !== '/login') {
    window.location.assign('/login?next=' + encodeURIComponent(sanitizeNextPath(target)))
  }
}

interface AuthContextValue {
  config: AuthConfigState | null
  user: AuthUser | null
  loading: boolean
  refresh: () => Promise<void>
  setUser: (u: AuthUser | null) => void
  logout: (app?: AppScope) => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [config, setConfig] = useState<AuthConfigState | null>(null)
  const [user, setUserState] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const seqRef = useRef(0)

  const isLoginPage = location.pathname.replace(/\/$/, '') === '/login'
  const currentScope = scopeForPath(location.pathname)

  const setUser = useCallback(
    (u: AuthUser | null) => {
      setUserState(u)
      if (u) setActiveCsrf(currentScope, u.csrf_token)
      else clearActiveCsrf(currentScope)
    },
    [currentScope],
  )

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    try {
      const qs = currentScope ? `?app=${currentScope}` : ''
      const cfgRes = await fetch('/api/auth/config' + qs)
      if (seq !== seqRef.current) return
      const cfg: AuthConfigState = cfgRes.ok
        ? await cfgRes.json()
        : {
            auth_enabled: false,
            local_login_enabled: true,
            sso_enabled: false,
            authenticated: false,
            sso_apps: [],
          }
      setConfig(cfg)
      if (!cfg.auth_enabled || !cfg.authenticated) {
        setUserState(null)
        clearActiveCsrf(currentScope)
        return
      }
      const meRes = await fetch('/api/auth/me' + qs)
      if (seq !== seqRef.current) return
      if (meRes.ok) {
        const me: AuthUser = await meRes.json()
        setUserState(me)
        setActiveCsrf(currentScope, me.csrf_token)
      } else {
        setUserState(null)
        clearActiveCsrf(currentScope)
      }
    } catch {
      if (seq === seqRef.current) {
        setUserState(null)
        clearActiveCsrf(currentScope)
      }
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [currentScope])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (loading || !config?.auth_enabled || isLoginPage) return
    if (!user) {
      const target = location.pathname + location.search + location.hash
      navigate('/login?next=' + encodeURIComponent(sanitizeNextPath(target)), { replace: true })
    }
  }, [loading, config, isLoginPage, user, location.pathname, location.search, location.hash, navigate])

  const logout = useCallback(
    async (app?: AppScope) => {
      const scope = app ?? currentScope
      const csrf = user?.csrf_token || readCsrfToken(scope)
      const qs = scope ? `?app=${scope}` : ''
      await fetch('/api/auth/logout' + qs, {
        method: 'POST',
        headers: csrf ? { 'X-CSRFToken': csrf } : {},
      }).catch(() => null)
      setUserState(null)
      clearActiveCsrf(scope)
      navigate('/login', { replace: true })
    },
    [currentScope, user, navigate],
  )

  const value = useMemo(
    () => ({ config, user, loading, refresh, setUser, logout }),
    [config, user, loading, refresh, setUser, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用')
  return ctx
}
