import Client from '../index.js'
import common from './common.js'
import bencode from 'bencode'
import fixtures from 'webtorrent-fixtures'
import http from 'http'
import net from 'net'
import test from 'tape'

const peerId = Buffer.from('01234567890123456789')
const { infoHash } = fixtures.leaves.parsedTorrent

// A tracker that is offline
function getOfflineUrl (onUrl) {
  const server = net.createServer()
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => onUrl(`http://127.0.0.1:${port}/announce`))
  })
}

// Run the retries after 20ms, and record the delays that the tracker wanted
function fakeRetryDelays (t, retryDelays = [17500, 55000, 117500, 205000, 317500]) {
  const { setTimeout } = globalThis
  const delays = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (retryDelays.includes(ms)) {
      delays.push(ms)
      ms = 20
    }
    return setTimeout(fn, ms, ...args)
  }
  const keepAlive = setInterval(() => {}, 1000) // the timers of the client do not keep the process alive
  t.teardown(() => {
    globalThis.setTimeout = setTimeout
    clearInterval(keepAlive)
  })
  return delays
}

function createClient (t, announce) {
  const client = new Client({ infoHash, announce, peerId, port: 6881, wrtc: {} })
  client.on('error', err => { t.error(err) })
  return client
}

test('udp: repeat `started` until the tracker accepts it', t => {
  const delays = fakeRetryDelays(t)

  common.createServer(t, 'udp', (server, announceUrl) => {
    server.removeAllListeners('warning')
    server.on('warning', () => {})
    let refuse = true
    const events = []
    server._filter = (infoHash, params, cb) => {
      events.push(params.event)
      cb(refuse ? new Error('not now') : null)
    }

    const client = createClient(t, announceUrl)
    client.on('warning', err => {
      t.ok(err.message.includes('not now'), 'got a warning')
      if (delays.length === 3) refuse = false
    })
    client.once('update', () => {
      t.deepEqual(events, ['started', 'started', 'started', 'started'])
      t.deepEqual(delays, [17500, 55000, 117500], 'the delay increases')
      t.equal(client._trackers[0].failures, 0)
      refuse = true

      // The next failure starts again with the shortest delay
      client.once('warning', () => {
        t.deepEqual(delays.slice(3), [17500])
        client.destroy()
        server.close(() => t.end())
      })
      client.update()
    })
    client.start()
  })
})

// Answer each announce with the next response
function createHttpTracker (t, responses, onUrl) {
  const events = []
  const server = http.createServer((req, res) => {
    events.push(new URL(req.url, 'http://localhost').searchParams.get('event'))
    const { status = 200, ...body } = responses.shift()
    res.writeHead(status, { connection: 'close' })
    res.end(bencode.encode(body))
  })
  t.teardown(() => server.close())
  server.listen(0, '127.0.0.1', () => onUrl(`http://127.0.0.1:${server.address().port}/announce`, events))
}

test('http: repeat `started` until the tracker works', t => {
  const delays = fakeRetryDelays(t)
  createHttpTracker(t, [{ status: 502 }, { status: 502 }, { interval: 1800, peers: '' }], (url, events) => {
    const client = createClient(t, url)
    client.on('warning', err => t.ok(err.message.includes('Non-200')))
    client.once('update', () => {
      t.deepEqual(events, ['started', 'started', 'started'])
      t.deepEqual(delays, [17500, 55000])
      client.destroy()
      t.end()
    })
    client.start()
  })
})

test('http: wait for the regular interval when the tracker refuses the announce', t => {
  const delays = fakeRetryDelays(t, [1800000, 900000, 3600000])
  const refuse = { 'failure reason': 'torrent not registered' }
  createHttpTracker(t, [refuse, { ...refuse, interval: 900 }, { ...refuse, interval: 1e12 }, refuse], (url, events) => {
    const client = createClient(t, url)
    let warnings = 0
    client.on('warning', err => {
      t.equal(err.message, 'torrent not registered')
      if (++warnings < 4) return
      t.deepEqual(delays, [1800000, 900000, 3600000, 1800000], '30 minutes, or the interval of the tracker up to 1 hour')
      client.destroy()
      t.end()
    })
    client.start()
  })
})

test('http: retry when nothing listens on the port of the tracker', t => {
  const delays = fakeRetryDelays(t)
  getOfflineUrl(url => {
    const client = createClient(t, url)
    let warnings = 0
    client.on('warning', () => {
      if (++warnings < 3) return
      t.deepEqual(delays, [17500, 55000, 117500])
      t.equal(client._trackers[0].cleanupFns.length, 0, 'the failed requests are cleaned up')
      client.destroy(() => t.end())
    })
    client.start()
  })
})

test('http: do not repeat an announce after stop() or setInterval(0)', t => {
  const delays = fakeRetryDelays(t)
  getOfflineUrl(url => {
    const warnings = { stop: 0, setInterval: 0 }
    const clients = Object.keys(warnings).map(method => {
      const client = createClient(t, url)
      client.on('warning', () => {
        if (++warnings[method] === 1) client[method](method === 'setInterval' ? 0 : undefined)
      })
      client.start()
      return client
    })

    setTimeout(() => {
      t.equal(delays.length, 2)
      t.deepEqual(warnings, { stop: 2, setInterval: 1 }, 'only stop() sends another announce')
      clients.forEach(client => client.destroy())
      t.end()
    }, 500)
  })
})

test('http: setInterval() starts the announces again after a failure', t => {
  fakeRetryDelays(t)
  getOfflineUrl(url => {
    const client = createClient(t, url)
    client.once('warning', () => {
      client.setInterval(0)
      setTimeout(() => {
        client.once('warning', () => {
          t.pass('announced again')
          client.destroy()
          t.end()
        })
        client.setInterval(50)
      }, 100)
    })
    client.start()
  })
})

test('http: the tracker closes the connection before the end of the response', t => {
  const delays = fakeRetryDelays(t)
  const server = net.createServer(socket => {
    socket.on('error', () => {})
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nd8:inter')
      setTimeout(() => socket.destroy(), 50)
    })
  })
  server.listen(0, '127.0.0.1', () => {
    const client = createClient(t, `http://127.0.0.1:${server.address().port}/announce`)
    client.once('warning', err => {
      t.ok(err)
      t.deepEqual(delays, [17500])
      client.destroy()
      server.close(() => t.end())
    })
    client.start()
  })
})
