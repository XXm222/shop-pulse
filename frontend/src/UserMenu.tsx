import { useEffect, useState } from 'react'
import {
  App,
  Button,
  Checkbox,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Select,
  Table,
  Tag,
  type MenuProps,
} from 'antd'
import { ChevronDown, KeyRound, LogOut, Shield, UserCheck, UserPlus, Users } from 'lucide-react'
import {
  effectiveAppRole,
  readCsrfToken,
  roleLabel,
  useAuth,
  type AppScope,
  type RoleName,
} from './auth'

interface ManagedUser {
  local_user_ref: string
  username: string
  display_name: string
  role: RoleName
  allowed_apps: AppScope[]
  status: 'active' | 'disabled'
  must_change_password: boolean
  has_password: boolean
  version: number
}

const APP_OPTIONS = [{ label: '店铺监控与客服质检', value: 'shop_monitor' }]

export function UserMenu({ scope }: { scope?: AppScope }) {
  const { config, user, logout, refresh } = useAuth()
  const { message } = App.useApp()

  const [pwOpen, setPwOpen] = useState(false)
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwSaving, setPwSaving] = useState(false)

  const [usersOpen, setUsersOpen] = useState(false)
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [usersLoading, setUsersLoading] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [newInitPw, setNewInitPw] = useState('')
  const [newRole, setNewRole] = useState<RoleName>('operator')
  const [newApps, setNewApps] = useState<AppScope[]>(['shop_monitor'])
  const [creating, setCreating] = useState(false)

  const forceChangePw = !!user?.must_change_password && user.auth_source === 'local'

  useEffect(() => {
    if (forceChangePw) setPwOpen(true)
  }, [forceChangePw])

  if (!config?.auth_enabled || !user) return null

  const csrf = () => user.csrf_token || readCsrfToken(scope)
  const scopeQs = scope ? `?app=${scope}` : ''

  async function loadUsers() {
    setUsersLoading(true)
    try {
      const res = await fetch('/api/auth/users' + scopeQs)
      if (!res.ok) throw new Error('读取账号列表失败')
      setUsers(await res.json())
    } catch (e) {
      message.error(e instanceof Error ? e.message : '读取账号失败')
    } finally {
      setUsersLoading(false)
    }
  }

  async function submitPasswordChange() {
    if (!oldPassword || !newPassword) {
      message.warning('请填写原密码与新密码')
      return
    }
    if (newPassword !== confirmPassword) {
      message.warning('两次输入的新密码不一致')
      return
    }
    setPwSaving(true)
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrf(),
        },
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        message.error(typeof body?.detail === 'string' ? body.detail : '修改密码失败')
        return
      }
      message.success('密码已修改')
      setOldPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPwOpen(false)
      await refresh()
    } finally {
      setPwSaving(false)
    }
  }

  async function submitCreateUser() {
    if (!newUsername.trim() || !newDisplayName.trim() || !newInitPw) {
      message.warning('请填写完整账号信息')
      return
    }
    setCreating(true)
    try {
      const res = await fetch('/api/auth/users' + scopeQs, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrf(),
        },
        body: JSON.stringify({
          username: newUsername.trim(),
          display_name: newDisplayName.trim(),
          password: newInitPw,
          role: newRole,
          allowed_apps: newApps,
          must_change_password: true,
        }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        message.error(typeof body?.detail === 'string' ? body.detail : '创建失败')
        return
      }
      message.success('账号已创建')
      setCreateOpen(false)
      setNewUsername('')
      setNewDisplayName('')
      setNewInitPw('')
      setNewRole('operator')
      setNewApps(['shop_monitor'])
      await loadUsers()
    } finally {
      setCreating(false)
    }
  }

  async function patchUser(target: ManagedUser, patch: Record<string, unknown>) {
    try {
      const res = await fetch(
        `/api/auth/users/${encodeURIComponent(target.local_user_ref)}${scopeQs}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRFToken': csrf(),
          },
          body: JSON.stringify({ version: target.version, ...patch }),
        },
      )
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        message.error(typeof body?.detail === 'string' ? body.detail : '更新失败')
        return
      }
      message.success('已更新账号配置')
      await loadUsers()
    } catch {
      message.error('网络异常，更新账号失败')
    }
  }

  const items: MenuProps['items'] = [
    {
      key: 'identity',
      disabled: true,
      label: (
        <div style={{ lineHeight: 1.4, color: '#1d2530' }}>
          <div style={{ fontWeight: 600 }}>{user.display_name}</div>
          <div style={{ fontSize: 12, color: '#6b7684' }}>
            {user.username} · 本地密码
          </div>
        </div>
      ),
    },
    { type: 'divider' },
    ...(user.auth_source === 'local'
      ? [
          {
            key: 'password',
            icon: <KeyRound size={14} />,
            label: '修改密码',
            onClick: () => setPwOpen(true),
          },
        ]
      : []),
    ...(user.role === 'admin'
      ? [
          {
            key: 'users',
            icon: <Users size={14} />,
            label: '账号与权限管理',
            onClick: () => {
              setUsersOpen(true)
              void loadUsers()
            },
          },
        ]
      : []),
    { type: 'divider' },
    {
      key: 'logout',
      danger: true,
      icon: <LogOut size={14} />,
      label: '退出登录',
      onClick: () => void logout(scope),
    },
  ]

  return (
    <>
      <Dropdown menu={{ items }} trigger={['click']} placement="bottomRight">
        <button
          type="button"
          className="userMenuTrigger"
          aria-label="当前账号菜单"
          data-testid="user-menu-trigger"
        >
          <UserCheck size={14} />
          <span className="userMenuName">{user.display_name}</span>
          <span className={`userMenuRole role-${effectiveAppRole(user, scope)}`}>
            {roleLabel(effectiveAppRole(user, scope))}
          </span>
          <ChevronDown size={13} />
        </button>
      </Dropdown>

      <Modal
        open={pwOpen}
        title={forceChangePw ? '首次登录请修改初始密码' : '修改登录密码'}
        okText="保存新密码"
        cancelText="取消"
        closable={!forceChangePw}
        maskClosable={!forceChangePw}
        keyboard={!forceChangePw}
        cancelButtonProps={forceChangePw ? { style: { display: 'none' } } : undefined}
        confirmLoading={pwSaving}
        onOk={submitPasswordChange}
        onCancel={() => {
          if (!forceChangePw) setPwOpen(false)
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 8 }}>
          <Input.Password
            placeholder="请输入原密码"
            aria-label="原密码"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
          />
          <Input.Password
            placeholder="请输入新密码（至少 8 位，含字母与数字）"
            aria-label="新密码"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <Input.Password
            placeholder="再次输入新密码"
            aria-label="确认新密码"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </div>
      </Modal>

      <Drawer
        open={usersOpen}
        onClose={() => setUsersOpen(false)}
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Shield size={16} style={{ color: '#00777a' }} />
            账号与权限管理
          </span>
        }
        size="min(820px, 94vw)"
        extra={
          <Button
            type="primary"
            icon={<UserPlus size={14} />}
            onClick={() => setCreateOpen(true)}
          >
            新增账号
          </Button>
        }
      >
        <Table<ManagedUser>
          rowKey="local_user_ref"
          loading={usersLoading}
          dataSource={users}
          pagination={false}
          size="small"
          columns={[
            {
              title: '账号 / 姓名',
              render: (_, r) => (
                <div>
                  <div style={{ fontWeight: 600 }}>{r.display_name}</div>
                  <div style={{ fontSize: 12, color: '#6b7684' }}>
                    {r.username} ({r.local_user_ref})
                  </div>
                </div>
              ),
            },
            {
              title: '角色',
              width: 118,
              render: (_, r) => (
                <Select
                  size="small"
                  value={r.role}
                  disabled={r.local_user_ref === user.local_user_ref}
                  style={{ width: 96 }}
                  options={[
                    { value: 'admin', label: '管理员' },
                    { value: 'operator', label: '运营' },
                    { value: 'viewer', label: '只读' },
                  ]}
                  onChange={(role) => void patchUser(r, { role })}
                />
              ),
            },
            {
              title: '模块权限',
              render: (_, r) => (
                <Checkbox.Group
                  options={APP_OPTIONS}
                  value={r.allowed_apps}
                  disabled={r.local_user_ref === user.local_user_ref}
                  onChange={(vals) => void patchUser(r, { allowed_apps: vals })}
                />
              ),
            },
            {
              title: '状态',
              width: 100,
              render: (_, r) => (
                <Tag color={r.status === 'active' ? 'green' : 'red'}>
                  {r.status === 'active' ? '启用' : '停用'}
                </Tag>
              ),
            },
            {
              title: '操作',
              width: 90,
              render: (_, r) =>
                r.local_user_ref === user.local_user_ref ? (
                  <span style={{ fontSize: 12, color: '#8c96a4' }}>当前账号</span>
                ) : (
                  <Button
                    size="small"
                    danger={r.status === 'active'}
                    onClick={() =>
                      void patchUser(r, {
                        status: r.status === 'active' ? 'disabled' : 'active',
                      })
                    }
                  >
                    {r.status === 'active' ? '停用' : '启用'}
                  </Button>
                ),
            },
          ]}
        />
      </Drawer>

      <Modal
        open={createOpen}
        title="新增本地账号"
        okText="创建"
        cancelText="取消"
        confirmLoading={creating}
        onOk={submitCreateUser}
        onCancel={() => setCreateOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 8 }}>
          <Input
            placeholder="登录用户名（字母/数字/._-）"
            aria-label="新用户名"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
          />
          <Input
            placeholder="员工姓名"
            aria-label="员工姓名"
            value={newDisplayName}
            onChange={(e) => setNewDisplayName(e.target.value)}
          />
          <Input.Password
            placeholder="初始密码（至少 8 位，含字母与数字）"
            aria-label="初始密码"
            value={newInitPw}
            onChange={(e) => setNewInitPw(e.target.value)}
          />
          <Select
            aria-label="账号角色"
            value={newRole}
            options={[
              { value: 'operator', label: '运营（可查看与处理异常/客服质检）' },
              { value: 'viewer', label: '只读（仅查阅看板与质检结果）' },
              { value: 'admin', label: '管理员（含账号与权限管理）' },
            ]}
            onChange={(v) => setNewRole(v)}
          />
          <div>
            <div style={{ fontSize: 12, color: '#596471', marginBottom: 6 }}>授权模块</div>
            <Checkbox.Group
              options={APP_OPTIONS}
              value={newApps}
              onChange={(vals) => setNewApps(vals as AppScope[])}
            />
          </div>
        </div>
      </Modal>
    </>
  )
}
