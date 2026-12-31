// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React from 'react'
import ReactDOM from 'react-dom/client'
import { initCompute } from './shared/lib/compute'
import './index.css'

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement)
async function start() {
  await initCompute()
  const { default: App } = await import('./App')
  root.render(<React.StrictMode><App /></React.StrictMode>)
}
void start().catch(() => root.render(
  <div className="p-6">无法确认算力工作区。<button onClick={() => location.reload()}>重新加载</button></div>
))
