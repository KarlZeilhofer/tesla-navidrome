import assert from "node:assert/strict"
import test from "node:test"
import { createPlaybackController } from "../src/playback.js"

class AudioStub extends EventTarget {
  currentTime = 0
  duration = 200
  paused = true
  ended = false
  error = null
  loads = []
  plays = 0
  load() { this.loads.push(this.src); this.currentTime = 0; this.ended = false; this.error = null }
  play() { this.plays++; this.paused = false; return Promise.resolve() }
  pause() { this.paused = true }
}

function fixture(options = {}) {
  const audio = new AudioStub()
  let time = 0, tick, cancelled = false
  const player = createPlaybackController(audio, {
    ...options, now: () => time,
    schedule: (callback) => { tick = callback; return 1 },
    cancel: () => { cancelled = true },
  })
  return { audio, player, step(ms = 1000) { time += ms; if (!cancelled) tick() } }
}

test("hung starts retry twice with fresh URLs, then fail once", () => {
  let failures = 0
  const { audio, player, step } = fixture({ onFailure: () => failures++ })
  player.load("/rest/stream.view?id=one")
  step(9999)
  assert.equal(audio.loads.length, 1)
  step(1)
  assert.match(audio.src, /_teslaRetry=/)
  step(10_000)
  assert.equal(audio.loads.length, 3)
  assert.notEqual(audio.loads[1], audio.loads[2])
  step(10_000)
  step(10_000)
  assert.equal(failures, 1)
  assert.equal(audio.paused, true)
})

test("a stalled song preserves its position; progressing playback never reloads", () => {
  const { audio, player, step } = fixture()
  player.load("/rest/stream.view?id=one", { startAt: 15 })
  audio.dispatchEvent(new Event("loadedmetadata"))
  assert.equal(audio.currentTime, 15)
  for (let i = 0; i < 30; i++) { audio.currentTime++; step() }
  assert.equal(audio.loads.length, 1)
  step(10_000)
  audio.dispatchEvent(new Event("loadedmetadata"))
  assert.equal(audio.currentTime, 45)
})

test("media errors recover even when the browser marks the element paused", () => {
  const { audio, player, step } = fixture()
  player.load("/rest/stream.view?id=one")
  audio.paused = true
  audio.dispatchEvent(new Event("error"))
  step()
  assert.equal(audio.loads.length, 2)
  assert.equal(audio.paused, false)
})

test("pause, remote handover, ended and disposal cannot restart playback", () => {
  for (const stop of ["pause", "ended", "destroy"]) {
    const { audio, player, step } = fixture()
    player.load("/rest/stream.view?id=one")
    if (stop === "ended") audio.dispatchEvent(new Event("ended"))
    else player[stop]()
    step(60_000)
    assert.equal(audio.loads.length, 1, stop)
  }
  const { audio, player, step } = fixture()
  player.load("/rest/stream.view?id=local", { autoplay: false, startAt: 7 })
  step(60_000)
  assert.equal(audio.plays, 0)
  audio.dispatchEvent(new Event("loadedmetadata"))
  player.play()
  assert.equal(audio.currentTime, 7)
  assert.equal(audio.plays, 1)
})

test("late play rejection from a replaced song cannot interfere with Next", async () => {
  let rejectOld, blocked = 0
  const { audio, player, step } = fixture({ onBlocked: () => blocked++ })
  audio.play = () => new Promise((_, reject) => { rejectOld = reject })
  player.load("/rest/stream.view?id=old")
  audio.play = AudioStub.prototype.play
  player.load("/rest/stream.view?id=new")
  rejectOld(Object.assign(new Error("old"), { name: "NotAllowedError" }))
  await Promise.resolve()
  step(10_000)
  assert.equal(blocked, 0)
  assert.match(audio.src, /id=new/)
  assert.equal(audio.loads.length, 3)
})

test("autoplay denial prompts the listener and does not retry or skip songs", async () => {
  let blocked = 0, failures = 0
  const { audio, player, step } = fixture({ onBlocked: () => blocked++, onFailure: () => failures++ })
  audio.play = () => Promise.reject(Object.assign(new Error("gesture required"), { name: "NotAllowedError" }))
  player.load("/rest/stream.view?id=one")
  await Promise.resolve()
  step(60_000)
  assert.equal(blocked, 1)
  assert.equal(failures, 0)
  assert.equal(audio.loads.length, 1)
})
