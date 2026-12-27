import express from 'express'
import { once } from 'node:events'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { prepareActionJson } from '../server/director/index.mjs'

it('首次桌面动作不在请求中同步读模块，并保留 JSON 和大小检查', async () => {
  const app = express()
  const parse = express.json({ limit: 256 })
  await prepareActionJson(parse)
  let reads = 0
  app.use((req, res, next) => {
    // Only count synchronous reads while parsing, not client or server setup.
    const files = vi.spyOn(fs, 'readFileSync')
    parse(req, res, error => {
      reads += files.mock.calls.length
      files.mockRestore()
      next(error)
    })
  })
  app.post(['/api/action', '/api/other'], (req, res) => res.json(req.body))
  const reject: express.ErrorRequestHandler = (error, _req, res, _next) => res.status(error.status ?? 400).end()
  app.use(reject)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const send = (body: BodyInit, headers = {}, path = '/api/action') =>
    fetch(origin + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } })
  const request = { action: 'matchup', payload: { revision: 3, approved: ['确认「素材」…！'] } }
  const body = JSON.stringify(request)
  try {
    expect(await (await send(body)).json()).toEqual(request)
    expect(reads).toBe(0)
    expect(await (await send('')).json()).toEqual({})
    expect(await (await send('\ufeff' + body)).json()).toEqual(request)
    expect(await (await send(new Uint8Array(gzipSync(body)), { 'Content-Encoding': 'gzip' })).json()).toEqual(request)
    expect(await (await send(body, {}, '/api/other')).json()).toEqual(request)
    const utf16 = new Uint8Array(Buffer.from(body, 'utf16le'))
    expect(await (await send(utf16, { 'Content-Type': 'application/json; charset=utf-16le' })).json()).toEqual(request)
    for (const bad of ['null', 'true', '"matchup"', '{', ' ']) expect((await send(bad)).status).toBe(400)
    expect((await send(' '.repeat(256) + body)).status).toBe(413)
  } finally {
    vi.restoreAllMocks()
    server.close()
    await once(server, 'close')
  }
})
