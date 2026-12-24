import assert from 'node:assert/strict';
import { manifestDiscoverabilityArguments, parseArguments } from '../tools/serve-world-profile.mjs';

const options = parseArguments( [
	'--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'forest-2',
	'--bootstrap', '/ip4/127.0.0.1/tcp/42901/p2p/peer', '--announce-address', '/ip4/203.0.113.4/tcp/42902',
	'--announce-address', '/ip4/203.0.113.4/udp/42902/quic-v1', '--allow-browser-origin', 'https://elsemesh.org', '--allow-browser-origin', 'http://127.0.0.1:5189', '--source', 'world.json', '--assets', 'assets', '--asset-source', 'repository/assets', '--discoverable', 'true', '--dht-mode', 'server',
] );
assert.deepEqual( options.bootstrap, [ '/ip4/127.0.0.1/tcp/42901/p2p/peer' ] );
assert.deepEqual( options[ 'announce-address' ], [ '/ip4/203.0.113.4/tcp/42902', '/ip4/203.0.113.4/udp/42902/quic-v1' ] );
assert.deepEqual( options[ 'allow-browser-origin' ], [ 'https://elsemesh.org', 'http://127.0.0.1:5189' ] );
assert.equal( options[ '--discoverable' ], 'true' );
assert.equal( options[ '--dht-mode' ], 'server' );
assert.equal( options[ '--asset-source' ], 'repository/assets' );
assert.equal( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--p2p-port', '0' ] )[ '--p2p-port' ], '0' );
assert.equal( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--autoport', '--zerotier-network', '' ] )[ '--zerotier-network' ], '' );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', '../escape' ] ), /profile must be/ );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--source', 'world.json' ] ), /supplied together/ );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--directory-url', 'https://thruhold.org' ] ), /requires --public-gateway or --rendezvous/ );
assert.equal( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--directory-url', 'https://thruhold.org', '--rendezvous' ] )[ '--rendezvous' ], true, 'a signaling-only provider can be announced without a public data gateway' );
assert.equal( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--directory-url', 'https://thruhold.org', '--public-gateway', 'https://world.example', '--discoverable', 'false' ] )[ '--discoverable' ], 'false', 'resolver route publishing does not require public discovery' );
assert.deepEqual( manifestDiscoverabilityArguments( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--directory-url', 'https://thruhold.org', '--public-gateway', 'https://world.example' ] ) ), [], 'resolver configuration does not silently opt a new world into public discovery' );
assert.deepEqual( manifestDiscoverabilityArguments( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--discoverable', 'false' ] ) ), [ '--discoverable', 'false' ] );
assert.deepEqual( manifestDiscoverabilityArguments( parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--discoverable', 'true' ] ) ), [ '--discoverable', 'true' ] );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--rendezvous' ] ), /requires --directory-url/ );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--discoverable', 'yes' ] ), /discoverable must/ );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--dht-mode', 'peer' ] ), /dht-mode must/ );
assert.throws( () => parseArguments( [ '--worldd', '/bin/worldd', '--worlds-dir', '/tmp/worlds', '--profile', 'ok', '--p2p-port', '65536' ] ), /p2p-port/ );

console.log( 'world profile hosting options passed' );
