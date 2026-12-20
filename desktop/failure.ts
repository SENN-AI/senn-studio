import { app, BrowserWindow } from 'electron'
import { randomBytes } from 'node:crypto'

export function showFailure(
  current: BrowserWindow | undefined,
  title: string,
  message: string,
  icon: string,
  quiet: boolean,
) {
  const win =
    current && !current.isDestroyed()
      ? current
      : new BrowserWindow({
          title: 'SENN Studio',
          width: 720,
          height: 460,
          backgroundColor: '#080808',
          autoHideMenuBar: true,
          show: false,
          icon,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        })
  win.webContents.setAudioMuted(true)
  const text = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const nonce = randomBytes(16).toString('base64')
  const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <title>SENN Studio</title>
    <style nonce="${nonce}">
      body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080808;color:#f2f2f0;font:14px/1.7 "Microsoft YaHei",sans-serif}
      main{width:min(440px,80vw);padding:26px;background:#171717;border:1px solid #383838;border-radius:12px}
      strong{color:#ff7227}h1{font-size:21px;margin:12px 0 6px}p{color:#ccc;overflow-wrap:anywhere;margin:0;max-height:44vh;overflow:auto}
      button{display:block;margin:24px 0 0 auto;background:#f2f2f0;border:0;border-radius:6px;padding:7px 16px;color:#121212;font:inherit;cursor:pointer}
    </style>
    <main role="alert"><strong>SENN Studio</strong><h1>${text(title)}</h1><p>${text(message)}</p>
    <button autofocus>关闭导播台</button></main>
    <script nonce="${nonce}">document.querySelector('button').onclick = () => window.close()</script></html>`
  win.once('closed', () => app.exit(1))
  if (win.isMinimized()) win.restore()
  void win
    .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
    .then(() => {
      if (!quiet && !win.isDestroyed()) win.show()
    })
    .catch(() => app.exit(1))
}
