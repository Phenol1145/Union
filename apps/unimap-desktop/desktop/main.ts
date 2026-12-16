import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { setDesktopStandalone } from '@/services/vscodeVol'
import DesktopShell from './DesktopShell.vue'
import '@/styles/index.css'
import 'katex/dist/katex.min.css'

// Desktop 独立前端显式关闭 VSCode Webview 宿主探测，直接走 Gateway → 本地 IndexedDB 链路
setDesktopStandalone(true)

const app = createApp(DesktopShell)
const pinia = createPinia()

app.use(pinia)
app.mount('#app')
