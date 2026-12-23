/**
 * Taobao Merchant Adapter (Qianniu + SYCM).
 * Reuses the verified Alibaba workbench protocol with Taobao seller title matching.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const tmallEntry = path.resolve(here, '../tmall/collect.mjs')
const cfg = JSON.parse(process.env.SHOP_CONFIG_JSON || '{}')
cfg.platform = 'taobao'

// Delegate to shared Alibaba Qianniu/SYCM adapter with TAOBO_MODE=1 so seller center title accepts both 淘宝/千牛/天猫
const stdinData = !process.stdin.isTTY ? fs.readFileSync(0, 'utf8') : ''
const proc = spawnSync(process.execPath, [tmallEntry], {
  input: stdinData,
  stdio: ['pipe', 'inherit', 'inherit'],
  env: {
    ...process.env,
    SHOP_CONFIG_JSON: JSON.stringify(cfg),
    ALIBABA_ACCEPT_TAOBAO: '1',
  },
})
process.exit(proc.status ?? 2)
