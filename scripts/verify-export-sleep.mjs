import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { until } from './desktop-harness.mjs'
import { reopenMain, waitForRenderers } from './verify-windows.mjs'

// Pause only the offscreen document. The real renderer, file write and live output remain active.
async function hiddenExport(a, mode) {
  const { app, w } = a
  const capture = await app.evaluateHandle(({ session }) => {
    const gate = { resume: null }
    session.defaultSession.webRequest.onBeforeRequest((request, next) => {
      if (request.webContents?.isOffscreen() && new URL(request.url).searchParams.get('capture') === 'live')
        gate.resume = next
      else next({})
    })
    return gate
  })
  try {
    await w.getByRole('button', { name: '导在播图', exact: true }).click()
    await until(() => capture.evaluate(gate => !!gate.resume), '导出窗口正在加载')
    await w.evaluate(() => window.director.command('background'))
    await sleep(1900)
    assert(!w.isClosed(), '导出期间不能释放主台')
    assert(await w.locator('.export-live[aria-busy=true]').isVisible())
    if (mode === 'reopen') assert.equal(await reopenMain(a), w)
  } finally {
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null))
    await capture.evaluate((gate, cancel) => gate.resume?.({ cancel }), mode === 'failure')
    await capture.dispose()
  }
  await w.locator('.inline-message').filter({ hasText: mode === 'failure' ? /Error|失败/ : '已导出' }).waitFor()
}

export async function verifyExportSleep(a) {
  const { w, action, ack, call, monitor, log } = a
  const info = await w.evaluate(() => window.director.command('info'))
  const exports = join(info.root, 'exports')
  const original = await readdir(exports)
  const draft = (await call('studio')).studio
  await action('matchup')
  await call('clock', { action: 'start', seconds: 120 })
  await action('pause')
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '导出前播放暂停曲')
  const before = await ack('export-start')
  await w.getByRole('button', { name: '设置', exact: true }).click()
  await hiddenExport(a, 'failure')
  await sleep(1900)
  assert(!w.isClosed(), '导出失败应保留原窗口')
  assert.equal(await reopenMain(a), w)
  await hiddenExport(a, 'reopen')
  await sleep(1900)
  assert(!w.isClosed(), '重开主台后不能按原定时器释放')
  await hiddenExport(a, 'release')
  await until(() => w.isClosed(), '长导出完成后释放隐藏主台')
  const released = await waitForRenderers(a, [])
  const added = (await readdir(exports)).filter(name => !original.includes(name) && /^CSPL-live-.*\.png$/.test(name))
  assert.equal(added.length, 2)
  for (const name of added) {
    const png = await readFile(join(exports, name))
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080])
    assert(png.length > 15000, '导出图内容不足')
  }
  await reopenMain(a)
  const after = await ack('export-reopen')
  assert.deepEqual(after.live, before.live)
  assert.deepEqual((await call('studio')).studio, draft)
  assert.equal(after.clock.endsAt, before.clock.endsAt)
  assert.equal(after.clock.status, 'running')
  assert.equal(after.media.channels.pause?.id, before.media.channels.pause.id)
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '导出休眠期间仍在播放')
  await action('emergency')
  await log('export-sleep', { released, exports: added.length, keptOnFailure: true, reopened: true,
    liveUnchanged: true, audio: true, timer: true })
}
