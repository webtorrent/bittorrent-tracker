import Client from '../index.js'
import WebSocketTracker from '../lib/client/websocket-tracker.js'
import common from './common.js'
import test from 'tape'

const peerId = Buffer.from('01234567890123456789')
const port = 6681

// One more client than Node's default maxListeners of 10, since every client
// sharing the pooled socket adds a listener for each of its events.
const CLIENT_COUNT = 12

test('no MaxListenersExceededWarning when many clients share one socket', t => {
  t.plan(2)

  const warnings = []
  const onWarning = warning => {
    if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning)
  }

  process.on('warning', onWarning)

  common.createServer(t, 'ws', (server, announceUrl) => {
    const clients = []
    let updated = 0

    const teardown = () => {
      process.removeListener('warning', onWarning)

      let remaining = clients.length
      clients.forEach(client => {
        client.destroy(() => {
          if (--remaining === 0) server.close()
        })
      })
    }

    for (let i = 0; i < CLIENT_COUNT; i++) {
      // A distinct info hash per client, so each one is a separate torrent
      // announcing to the same tracker — what seeding many torrents looks like.
      const client = new Client({
        infoHash: Buffer.alloc(20, i).toString('hex'),
        announce: announceUrl,
        peerId,
        port,
        wrtc: {}
      })

      common.mockWebsocketTracker(client)
      client.on('error', err => { t.error(err) })
      client.on('warning', err => { t.error(err) })

      clients.push(client)
      client.start()

      client.once('update', () => {
        if (++updated !== CLIENT_COUNT) return

        t.equal(
          Object.keys(WebSocketTracker._socketPool).length,
          1,
          'all clients shared a single pooled socket'
        )

        // The warning is emitted on the next turn of the event loop, so give
        // it one before concluding that none arrived.
        setImmediate(() => {
          t.deepEqual(warnings, [], 'no MaxListenersExceededWarning emitted')
          teardown()
        })
      })
    }
  })
})
