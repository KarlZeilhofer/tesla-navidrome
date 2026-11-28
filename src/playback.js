// Own playback intent independently of HTMLMediaElement.paused: a failed load
// can pause the element even though the listener still wants to hear the song.
export function createPlaybackController(audio, {
  onBlocked = () => {}, onFailure = () => {},
  stallMs = 10_000, maxRetries = 2, now = () => Date.now(),
  schedule = (callback) => setInterval(callback, 1000), cancel = clearInterval,
} = {}) {
  let source = ""
  let wanted = false
  let generation = 0
  let retries = 0
  let position = 0
  let lastPosition = 0
  let lastProgress = now()
  let failed = false
  let disposed = false

  function attemptPlay() {
    const attempt = generation
    // Old play() promises often reject when Next replaces their source.
    if (disposed || !wanted) return
    Promise.resolve(audio.play()).catch((error) => {
      if (disposed || !wanted || attempt !== generation) return
      if (error.name === "NotAllowedError") {
        wanted = false
        onBlocked()
      } else if (error.name !== "AbortError") {
        failed = true
      }
    })
  }

  function loadAttempt(recover = false) {
    generation += 1
    failed = false
    lastPosition = position
    lastProgress = now()
    const url = new URL(source, globalThis.location?.href || "http://localhost/")
    if (recover) url.searchParams.set("_teslaRetry", `${now()}-${generation}`)
    audio.src = url.href
    audio.load()
    if (wanted) attemptPlay()
  }

  function loaded() {
    if (position > 0 && Number.isFinite(audio.duration)) {
      audio.currentTime = Math.min(position, Math.max(0, audio.duration - 0.1))
    }
    position = 0
  }

  function progress() {
    if (Math.abs(audio.currentTime - lastPosition) > 0.05) {
      lastPosition = audio.currentTime
      lastProgress = now()
    }
  }
  function ended() { wanted = false }
  function error() { failed = true }
  audio.addEventListener("loadedmetadata", loaded)
  audio.addEventListener("timeupdate", progress)
  audio.addEventListener("ended", ended)
  audio.addEventListener("error", error)

  const timer = schedule(() => {
    if (disposed || !wanted || !source || audio.ended) return
    // Poll too: some browsers do not emit stalled/error for a hung request.
    progress()
    if (!failed && now() - lastProgress < stallMs) return
    if (retries >= maxRetries) {
      wanted = false
      generation += 1
      audio.pause()
      onFailure()
      return
    }
    retries += 1
    position = Math.max(position, audio.currentTime || 0)
    loadAttempt(true)
  })

  return {
    load(url, { autoplay = true, startAt = 0 } = {}) {
      source = url
      wanted = autoplay
      position = startAt
      retries = 0
      loadAttempt()
    },
    play() {
      if (!source || disposed) return
      wanted = true
      lastProgress = now()
      retries = 0
      if (failed || audio.error) {
        position = Math.max(position, audio.currentTime || 0)
        loadAttempt(true)
      } else attemptPlay()
    },
    pause() {
      wanted = false
      generation += 1
      audio.pause()
    },
    get wantsPlayback() { return wanted },
    destroy() {
      disposed = true
      wanted = false
      generation += 1
      cancel(timer)
      audio.pause()
      audio.removeEventListener("loadedmetadata", loaded)
      audio.removeEventListener("timeupdate", progress)
      audio.removeEventListener("ended", ended)
      audio.removeEventListener("error", error)
    },
  }
}
