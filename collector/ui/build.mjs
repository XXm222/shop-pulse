import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../../frontend/node_modules/vite/dist/node/index.js'
import react from '../../frontend/node_modules/@vitejs/plugin-react/dist/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const frontendModules = path.resolve(__dirname, '../../frontend/node_modules')

await build({
  configFile: false,
  root: __dirname,
  plugins: [react()],
  resolve: {
    alias: {
      react: path.resolve(frontendModules, 'react'),
      'react-dom': path.resolve(frontendModules, 'react-dom'),
      antd: path.resolve(frontendModules, 'antd'),
      'lucide-react': path.resolve(frontendModules, 'lucide-react'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: false,
  },
})
