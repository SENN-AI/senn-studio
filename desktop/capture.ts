import { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'

const width = 1920
const height = 1080

export async function exportPng(origin: string, root: string, mode: string) {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    enableLargerThanScreen: true,
    frame: false,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true },
  })
  try {
    win.webContents.setAudioMuted(true)
    // Only the final DevTools screenshot is consumed. Streaming every offscreen
    // frame to the main process would also allocate full-size native bitmaps.
    win.webContents.stopPainting()
    await win.loadURL(origin + '/studio?capture=' + encodeURIComponent(mode))
    // The OS can clamp a hidden window. Override only its rendering surface, without
    // changing the origin's shared zoom or resizing a cropped native screenshot.
    const zoom = win.webContents.getZoomFactor()
    const protocol = win.webContents.debugger
    protocol.attach()
    await protocol.sendCommand('Emulation.setDeviceMetricsOverride', {
      mobile: false,
      width: Math.round(width * zoom),
      height: Math.round(height * zoom),
      deviceScaleFactor: 1 / zoom,
    })
    await win.webContents.executeJavaScript('window.imageReady')
    const [vw, vh, ratio] = await win.webContents.executeJavaScript('[innerWidth, innerHeight, devicePixelRatio]')
    if (vw !== width || vh !== height || Math.round(vw * ratio) !== width)
      throw Error(`导出 PNG 失败：画面尺寸校验异常（${vw}×${vh}，像素比 ${ratio}，缩放 ${zoom}），请重试`)
    const { data } = await protocol.sendCommand('Page.captureScreenshot', { format: 'png' })
    const png = Buffer.from(data, 'base64')
    if (png.length < 24) throw Error('导出 PNG 失败：未获取到画面内容，请重试')
    const w = png.readUInt32BE(16)
    const h = png.readUInt32BE(20)
    if (w !== width || h !== height) throw Error(`导出 PNG 失败：生成图片尺寸不是 1920×1080（实际 ${w}×${h}，缩放 ${zoom}），请重试`)
    const filename = 'CSPL-' + mode + '-' + Date.now() + '.png'
    await fs.writeFile(path.join(root, 'exports', filename), png, { flag: 'wx' })
    return filename
  } finally {
    win.destroy()
  }
}
