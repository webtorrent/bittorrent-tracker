import test from 'tape'
import WebSocketTracker from '../lib/client/websocket-tracker.js'

// A peer that never answers: its offer timer fires after the tracker was
// destroyed, which sets peers to null. The timer must not throw. (#355)
test('an offer that times out after the tracker is destroyed does not throw', t => {
  t.plan(3)

  let destroyCalls = 0
  const tracker = new WebSocketTracker({ emit () {} }, 'ws://127.0.0.1:0')
  tracker._createPeer = () => ({
    once () {},
    destroy () { destroyCalls++ },
    trackerTimeout: null
  })

  tracker._generateOffers(1, () => {})
  const peer = Object.values(tracker.peers)[0]
  const timer = peer.trackerTimeout

  tracker.destroy()
  t.equal(tracker.peers, null)
  t.equal(destroyCalls, 1)

  timer._onTimeout()
  t.equal(destroyCalls, 1, 'timeout after destroy must not destroy the peer again')
})
