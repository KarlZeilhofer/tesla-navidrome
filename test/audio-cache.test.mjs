import assert from "node:assert/strict"
import test from "node:test"
import vm from "node:vm"
import { readFile } from "node:fs/promises"

const script = await readFile(new URL("../public/sw.js", import.meta.url), "utf8")
const origin = "https://music.example"
class RelativeRequest extends Request {
  constructor(input, options) { super(typeof input === "string" ? new URL(input, origin) : input, options) }
}

function worker(network) {
  const stores = new Map()
  const caches = { async open(name) {
    if (!stores.has(name)) stores.set(name, new Map())
    const items = stores.get(name)
    const key = (request) => typeof request === "string" ? new URL(request, origin).href : request.url
    return {
      async match(request) { return items.get(key(request))?.clone() },
      async put(request, response) { items.set(key(request), new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers })) },
      async delete(request) { return items.delete(key(request)) },
    }
  } }
  const context = vm.createContext({ caches, fetch: network, Request: RelativeRequest, Response, Headers, URL, Date,
    self: { location: { origin }, addEventListener() {} } })
  vm.runInContext(script, context)
  return {
    async seed(response) {
      const cache = await caches.open("tesla-navidrome-audio-v1")
      await cache.put(`${origin}/tesla/__offline_audio__/one`, response)
    },
    async get(query = "", headers = {}) {
      const pending = []
      context.event = { request: new Request(`${origin}/rest/stream.view?id=one${query}`, { headers }), waitUntil: (promise) => pending.push(promise) }
      const response = await vm.runInContext("handleAudioRequest(event)", context)
      await Promise.all(pending)
      return response
    },
    async cached() { return (await caches.open("tesla-navidrome-audio-v1")).match(`${origin}/tesla/__offline_audio__/one`) },
    context,
  }
}
const audio = () => new Response("0123456789", { headers: { "content-type": "audio/ogg", "content-length": "10" } })

test("Subsonic HTTP-200 error documents are never cached and old errors are discarded", async () => {
  let requests = 0
  const w = worker(async () => { requests++; return new Response('{"status":"failed"}', { headers: { "content-type": "application/json" } }) })
  await w.get()
  assert.equal(await w.cached(), undefined)
  await w.seed(new Response("<error/>", { headers: { "content-type": "text/xml" } }))
  await w.get()
  assert.equal(await w.cached(), undefined)
  assert.equal(requests, 2)
})

test("cached songs support byte ranges without a network connection", async () => {
  const w = worker(() => { throw new Error("offline") })
  await w.seed(audio())
  const response = await w.get("", { Range: "bytes=2-5" })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get("content-range"), "bytes 2-5/10")
  assert.equal(await response.text(), "2345")
})

test("recovery bypasses a broken cached song and refreshes it from the server", async () => {
  let request
  const w = worker(async (value) => { request = value; return audio() })
  await w.seed(new Response("bad", { headers: { "content-type": "audio/ogg" } }))
  const response = await w.get("&_teslaRetry=1")
  assert.equal(request.cache, "no-store")
  assert.equal(await response.text(), "0123456789")
  assert.equal(await (await w.cached()).text(), "0123456789")
})

test("recovery preserves offline playback when the server is unavailable", async () => {
  const w = worker(() => { throw new Error("offline") })
  await w.seed(audio())
  const response = await w.get("&_teslaRetry=1", { Range: "bytes=5-" })
  assert.equal(await response.text(), "56789")
})

test("parallel range requests share the background full-song download", async () => {
  let requests = 0, resolve
  const w = worker(() => { requests++; return new Promise((done) => { resolve = done }) })
  w.context.request = new Request(`${origin}/rest/stream.view?id=one`)
  const first = vm.runInContext("fetchAndStoreFullAudio(request, audioCacheKey(new URL(request.url)))", w.context)
  const second = vm.runInContext("fetchAndStoreFullAudio(request, audioCacheKey(new URL(request.url)))", w.context)
  assert.equal(requests, 1)
  resolve(audio())
  await Promise.all([first, second])
  assert.ok(await w.cached())
})
