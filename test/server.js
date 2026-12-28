import { once } from 'events'
import bencode from 'bencode'
import Client, { Server } from '../index.js'
import common from './common.js'
import commonLib from '../lib/common.js'
import fetch from 'cross-fetch-ponyfill'
import test from 'tape'
import { equal, hex2bin } from 'uint8-util'
import wrtc from 'webrtc-polyfill'

const infoHash = '4cb67059ed6bd08362da625b3ae77f6f4a075705'
const peerId = Buffer.from('01234567890123456789')
const peerId2 = Buffer.from('12345678901234567890')
const peerId3 = Buffer.from('23456789012345678901')

function serverTest (t, serverType, serverFamily) {
  t.plan(40)

  const hostname = serverFamily === 'inet6'
    ? '[::1]'
    : '127.0.0.1'
  const clientIp = serverFamily === 'inet6'
    ? '::1'
    : '127.0.0.1'

  const opts = {
    serverType
  }

  common.createServer(t, opts, server => {
    // Not using announceUrl param from `common.createServer()` since we
    // want to control IPv4 vs IPv6.
    const port = server[serverType].address().port
    const announceUrl = `${serverType}://${hostname}:${port}/announce`

    const client1 = new Client({
      infoHash,
      announce: [announceUrl],
      peerId,
      port: 6881,
      wrtc
    })
    if (serverType === 'ws') common.mockWebsocketTracker(client1)

    client1.start()

    server.once('start', () => {
      t.pass('got start message from client1')
    })

    client1.once('update', data => {
      t.equal(data.announce, announceUrl)
      t.equal(data.complete, 0)
      t.equal(data.incomplete, 1)

      server.getSwarm(infoHash, (err, swarm) => {
        t.error(err)

        t.equal(Object.keys(server.torrents).length, 1)
        t.equal(swarm.complete, 0)
        t.equal(swarm.incomplete, 1)
        t.equal(swarm.peers.length, 1)

        const id = serverType === 'ws'
          ? peerId.toString('hex')
          : `${hostname}:6881`

        const peer = swarm.peers.peek(id)
        t.equal(peer.type, serverType)
        t.equal(peer.ip, clientIp)
        t.equal(peer.peerId, peerId.toString('hex'))
        t.equal(peer.complete, false)
        if (serverType === 'ws') {
          t.equal(typeof peer.port, 'number')
          t.ok(peer.socket)
        } else {
          t.equal(peer.port, 6881)
          t.notOk(peer.socket)
        }

        client1.complete()

        client1.once('update', data => {
          t.equal(data.announce, announceUrl)
          t.equal(data.complete, 1)
          t.equal(data.incomplete, 0)

          client1.scrape()

          client1.once('scrape', data => {
            t.equal(data.announce, announceUrl)
            t.equal(data.complete, 1)
            t.equal(data.incomplete, 0)
            t.equal(typeof data.downloaded, 'number')

            const client2 = new Client({
              infoHash,
              announce: [announceUrl],
              peerId: peerId2,
              port: 6882,
              wrtc
            })
            if (serverType === 'ws') common.mockWebsocketTracker(client2)

            client2.start()

            server.once('start', () => {
              t.pass('got start message from client2')
            })

            client2.once('update', data => {
              t.equal(data.announce, announceUrl)
              t.equal(data.complete, 1)
              t.equal(data.incomplete, 1)

              const client3 = new Client({
                infoHash,
                announce: [announceUrl],
                peerId: peerId3,
                port: 6880,
                wrtc
              })
              if (serverType === 'ws') common.mockWebsocketTracker(client3)

              client3.start()

              server.once('start', () => {
                t.pass('got start message from client3')
              })

              client3.once('update', data => {
                t.equal(data.announce, announceUrl)
                t.equal(data.complete, 1)
                t.equal(data.incomplete, 2)

                client2.stop()
                client2.once('update', data => {
                  t.equal(data.announce, announceUrl)
                  t.equal(data.complete, 1)
                  t.equal(data.incomplete, 1)

                  client2.destroy(() => {
                    t.pass('client2 destroyed')
                    client3.stop()
                    client3.once('update', data => {
                      t.equal(data.announce, announceUrl)
                      t.equal(data.complete, 1)
                      t.equal(data.incomplete, 0)

                      client1.destroy(() => {
                        t.pass('client1 destroyed')
                      })

                      client3.destroy(() => {
                        t.pass('client3 destroyed')
                      })

                      server.close(() => {
                        t.pass('server destroyed')
                      })
                    })
                  })
                })
              })
            })
          })
        })
      })
    })
  })
}

test('http ipv4 server', t => {
  serverTest(t, 'http', 'inet')
})

test('http: non-compact announces preserve binary peer IDs', async t => {
  const server = new Server({ udp: false, ws: false })
  const binaryId = new Uint8Array(peerId).fill(0xff, 8)

  async function announce (id, port, compact) {
    const query = commonLib.querystringStringify({
      info_hash: hex2bin(infoHash),
      peer_id: String.fromCharCode(...id),
      port,
      compact
    })
    const res = await fetch(`http://127.0.0.1:${server.http.address().port}/announce?${query}`)
    return bencode.decode(new Uint8Array(await res.arrayBuffer())).peers
  }

  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    await announce(binaryId, 6881, 0)
    const peers = await announce(peerId, 6882, 0)
    const idAt = port => peers.find(peer => peer.port === port)['peer id']
    t.equal(idAt(6881).length, 20, 'peer ID is still 20 bytes')
    t.deepEqual(idAt(6881), binaryId, 'non-UTF-8 bytes are unchanged')
    t.ok(equal(idAt(6882), peerId), 'ASCII peer ID is unchanged')

    const compact = await announce(peerId, 6882, 1)
    const endpoint = port => new Uint8Array([127, 0, 0, 1, port >> 8, port & 0xff])
    t.deepEqual([compact.slice(0, 6), compact.slice(6)].sort(), [endpoint(6881), endpoint(6882)], 'compact peers are unchanged')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('http ipv6 server', t => {
  serverTest(t, 'http', 'inet6')
})

test('udp server', t => {
  serverTest(t, 'udp', 'inet')
})

test('ws server', t => {
  serverTest(t, 'ws', 'inet')
})
