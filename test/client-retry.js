import Client from '../index.js'
import fixtures from 'webtorrent-fixtures'
import net from 'net'
import test from 'tape'

const peerId = Buffer.from('01234567890123456789')
const { infoHash } = fixtures.leaves.parsedTorrent

function createClient (t, announce) {
  const client = new Client({ infoHash, announce, peerId, port: 6881, wrtc: {} })
  client.on('error', err => { t.error(err) })
  return client
}

test('http: the tracker closes the connection before the end of the response', t => {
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
      t.equal(client._trackers[0].cleanupFns.length, 0, 'the request is cleaned up')
      client.destroy()
      server.close(() => t.end())
    })
    client.start()
  })
})
