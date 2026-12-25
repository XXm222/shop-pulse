import { useNavigate } from 'react-router-dom'
import { useAuth } from './auth'
import { Seg } from './ui'

export function CollectionTabs({ intel = false }: { intel?: boolean }) {
  const navigate = useNavigate()
  const { user, config } = useAuth()
  if (user?.role !== 'admin' && (!config || config.auth_enabled)) return null
  return (
    <Seg
      labels={['平台采集', '情报采集']}
      value={intel ? 1 : 0}
      set={(i) => navigate('/industry?view=history' + (i ? '&source=intel' : ''))}
    />
  )
}
