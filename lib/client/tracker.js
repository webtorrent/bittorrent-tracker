import EventEmitter from 'events'

// Same delays as libtorrent: 17.5s, 55s, 117.5s, ...
const RETRY_MINIMUM = 5 * 1000
const RETRY_MAXIMUM = 60 * 60 * 1000
const RETRY_BACKOFF = 12.5 * 1000

class Tracker extends EventEmitter {
  constructor (client, announceUrl) {
    super()

    this.client = client
    this.announceUrl = announceUrl

    this.interval = null
    this.failures = 0 // announces that failed since the last one that worked
    this.retryTimeout = null
    this.destroyed = false
  }

  setInterval (intervalMs) {
    if (intervalMs == null) intervalMs = this.DEFAULT_ANNOUNCE_INTERVAL

    clearInterval(this.interval)
    this.interval = null
    this.failures = 0

    if (intervalMs) {
      this.interval = setInterval(() => {
        if (this.failures) return // the retry announces earlier
        this.announce(this.client._defaultAnnounceOpts())
      }, intervalMs)
      if (this.interval.unref) this.interval.unref()
    }
  }

  /**
   * Repeat an announce that failed, with the same event. Thus the tracker gets "started" when it is online again.
   * @param {Object} opts options of the announce that failed
   * @param {number=} intervalMs shortest delay that the tracker allows
   */
  _retryAnnounce ({ event }, intervalMs = 0) {
    if (this.destroyed || event === 'stopped') return

    this.failures += 1
    const delay = Math.min(Math.max(RETRY_MINIMUM + RETRY_BACKOFF * this.failures ** 2, intervalMs), RETRY_MAXIMUM)

    clearTimeout(this.retryTimeout)
    this.retryTimeout = setTimeout(() => {
      if (!this.interval) return // the user disabled the regular announces
      const opts = this.client._defaultAnnounceOpts()
      if (event) opts.event = event
      this.announce(opts)
    }, delay)
    if (this.retryTimeout.unref) this.retryTimeout.unref()
  }
}

export default Tracker
