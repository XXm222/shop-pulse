import React from 'react'
import ReactDOM from 'react-dom/client'
import { App as AntdApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { CollectorApp } from './CollectorApp'
import './collector.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#00777a',
          colorInfo: '#00777a',
          colorSuccess: '#137a45',
          colorWarning: '#b45309',
          colorError: '#b91c1c',
          borderRadius: 8,
          colorBgLayout: '#f5f7f9',
          colorBorderSecondary: '#e6eaef',
          fontFamily:
            "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', 'Microsoft YaHei', sans-serif",
        },
        components: {
          Menu: {
            itemSelectedBg: '#ffffff',
            itemSelectedColor: '#00777a',
            itemBorderRadius: 8,
          },
          Card: {
            borderRadiusLG: 10,
          },
          Table: {
            headerBg: '#f8fafb',
            headerColor: '#52606d',
            rowHoverBg: '#f7fbfb',
          },
        },
      }}
    >
      <AntdApp>
        <CollectorApp />
      </AntdApp>
    </ConfigProvider>
  </React.StrictMode>,
)
