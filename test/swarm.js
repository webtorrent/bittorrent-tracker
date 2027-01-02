import test from 'tape'
import Swarm from '../lib/server/swarm.js'

test('seeder offers are limited to leechers, including BEP 21 partial seeds', t => {
  const swarm = new Swarm('infohash', {})
  const announce = (peerId, event, left) => {
    let result
    swarm.announce({
      type: 'ws',
      socket: {},
      peer_id: peerId,
      event,
      left,
      numwant: 10
    }, (err, data) => {
      t.error(err)
      result = data
    })
    return result
  }

  announce('seed-a', 'started', 0)
  announce('leecher', 'started', 100)
  announce('partial', 'started', 100)
  announce('seed-b', 'started', 0)

  // Paused partial seeds remain in the leecher pool.
  announce('partial', 'paused', 0)
  const pausedSeeder = announce('seed-a', 'paused', 0)
  t.equal(pausedSeeder.complete, 2)
  t.equal(pausedSeeder.incomplete, 2)
  const seedOffers = announce('seed-b', 'update', 0).peers.map(peer => peer.peerId)
  t.same(seedOffers.sort(), ['leecher', 'partial'])

  // A leecher's offers can still reach both seeders and the partial seed.
  const leecherOffers = announce('leecher', 'update', 100).peers.map(peer => peer.peerId)
  t.same(leecherOffers.sort(), ['partial', 'seed-a', 'seed-b'])

  // A completed event identifies a seeder even if left is non-zero.
  announce('completed', 'completed', 100)
  const afterCompleted = announce('seed-a', 'update', 0).peers.map(peer => peer.peerId)
  t.notOk(afterCompleted.includes('completed'))

  t.end()
})
