import assert from 'node:assert/strict';
import { fork, spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { goBuildEnvironment } from './go-build-env.mjs';
import { validZeroTierGateway } from '../src/network/WorldConnector.js';
import { worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';

const projectRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const daemonDir = path.join( projectRoot, 'server', 'worldd' );
const tempDirectory = process.env.PREFIX ? path.join( process.env.PREFIX, 'tmp' ) : '/var/tmp';
const tempRoot = await mkdtemp( path.join( tempDirectory, 'elsemesh-world-gateway-' ) );
const processes = [];
globalThis.crypto ||= webcrypto;
let workerGateway;
let secureGateway;
let cdnServer;
let vite;
const liveDirectoryURL = process.env.ELSEMESH_TEST_DIRECTORY_URL || '';
const livePublicGateway = process.env.ELSEMESH_TEST_PUBLIC_GATEWAY || '';
const liveHTTPPort = Number( process.env.ELSEMESH_TEST_HTTP_PORT || 0 );
const configuredCacheP2PPort = Number( process.env.ELSEMESH_TEST_CACHE_P2P_PORT || 0 );
const configuredOwnerP2PPort = Number( process.env.ELSEMESH_TEST_OWNER_P2P_PORT || 0 );
const zeroTierRemoteHost = process.env.ELSEMESH_TEST_ZEROTIER_REMOTE_HOST || '';
const ownerZeroTierUDPPort = Number( process.env.ELSEMESH_TEST_OWNER_ZEROTIER_UDP_PORT || 0 );
const zeroTierUDPPort = Number( process.env.ELSEMESH_TEST_ZEROTIER_UDP_PORT || 0 );
assert.equal( Boolean( liveDirectoryURL ), Boolean( livePublicGateway ), 'live Worker checks require both a directory URL and public gateway' );
assert.equal( Boolean( liveDirectoryURL ), liveHTTPPort > 0 && liveHTTPPort <= 65535, 'live Worker checks require a valid fixed local HTTP port for the gateway tunnel' );

try {
	vite = await createViteServer( {
		configFile: false, root: projectRoot, appType: 'mpa',
		server: { host: '127.0.0.1', port: 0, strictPort: true },
	} );
	await vite.listen();
	const viteAddress = vite.httpServer.address();
	assert.ok( viteAddress && typeof viteAddress === 'object' && viteAddress.port > 0, 'Vite test page listens on an ephemeral localhost port' );
	const browserOrigin = `http://127.0.0.1:${viteAddress.port}`;

	const configuredBinary = process.env.ELSEMESH_TEST_WORLDD_BINARY;
	const binary = configuredBinary ? path.resolve( configuredBinary ) : path.join( tempRoot, 'worldd' );
	if ( configuredBinary ) {
		const version = spawnSync( binary, [ '--version' ], { encoding: 'utf8', timeout: 30000 } );
		assert.equal( version.status, 0, `configured worldd binary is not executable:\n${version.stdout}\n${version.stderr}` );
	} else {
		const build = spawnSync( 'go', [ 'build', '-o', binary, '.' ], { cwd: daemonDir, encoding: 'utf8', timeout: 180000, env: goBuildEnvironment() } );
		assert.equal( build.status, 0, `worldd build failed:\n${build.stdout}\n${build.stderr}` );
	}

	const ownerData = path.join( tempRoot, 'owner' );
	const cacheData = path.join( tempRoot, 'cache' );
	const ownerZeroTierData = path.join( tempRoot, 'owner-zerotier' );
	const cacheZeroTierData = path.join( tempRoot, 'cache-zerotier' );
	await Promise.all( [ mkdir( ownerData, { recursive: true, mode: 0o700 } ), mkdir( cacheData, { recursive: true, mode: 0o700 } ), mkdir( ownerZeroTierData, { recursive: true, mode: 0o700 } ), mkdir( cacheZeroTierData, { recursive: true, mode: 0o700 } ) ] );
	const ownerPeerID = runCli( binary, [ '--data', ownerData, '--print-node-id' ] );
	const cachePeerID = runCli( binary, [ '--data', cacheData, '--print-node-id' ] );
	const assetSource = path.join( tempRoot, 'fixture.glb' );
	const assetBytes = Buffer.from( 'ElseMesh live browser-gateway fixture\n'.repeat( 5000 ) );
	await writeFile( assetSource, assetBytes, { mode: 0o600 } );
	const assetID = runCli( binary, [ '--data', ownerData, '--import-asset', assetSource ] );
	const assetHex = assetID.slice( 'sha256:'.length );
	const cdnAssetSource = path.join( tempRoot, 'fixture-cdn.glb' );
	const cdnAssetBytes = Buffer.from( 'ElseMesh operator-controlled CDN fixture\n'.repeat( 3500 ) );
	await writeFile( cdnAssetSource, cdnAssetBytes, { mode: 0o600 } );
	const cdnAssetID = runCli( binary, [ '--data', ownerData, '--import-asset', cdnAssetSource ] );
	const cdnAssetHex = cdnAssetID.slice( 'sha256:'.length );
	const worldID = `elsemesh:${Date.now().toString( 16 ).padStart( 16, '0' )}`;
	const manifestInput = path.join( tempRoot, 'world-unsigned.json' );
	const manifestPath = path.join( tempRoot, 'world-signed.json' );
	const expiresAt = Math.floor( Date.now() / 1000 ) + 3600;

	if ( configuredCacheP2PPort ) assert.ok( Number.isInteger( configuredCacheP2PPort ) && configuredCacheP2PPort > 0 && configuredCacheP2PPort <= 65535, 'test cache peer port must be an integer from 1 to 65535' );
	if ( configuredOwnerP2PPort ) assert.ok( Number.isInteger( configuredOwnerP2PPort ) && configuredOwnerP2PPort > 0 && configuredOwnerP2PPort <= 65535, 'test owner P2P port must be an integer from 1 to 65535' );
	if ( ownerZeroTierUDPPort ) assert.ok( Number.isInteger( ownerZeroTierUDPPort ) && ownerZeroTierUDPPort > 0 && ownerZeroTierUDPPort <= 65535, 'test owner ZeroTier UDP port must be an integer from 1 to 65535' );
	assert.ok( ! ownerZeroTierUDPPort || zeroTierRemoteHost, 'a fixed owner ZeroTier UDP port is only useful with a remote ZeroTier probe host' );
	const reservedPorts = new Set( [ liveHTTPPort, configuredCacheP2PPort, configuredOwnerP2PPort, ownerZeroTierUDPPort ].filter( Boolean ) );
	const ownerP2PPort = configuredOwnerP2PPort || await unusedPort( reservedPorts );
	reservedPorts.add( ownerP2PPort );
	const cacheP2PPort = configuredCacheP2PPort || await unusedPort( reservedPorts );
	reservedPorts.add( cacheP2PPort );
	const ownerHTTPPort = liveHTTPPort || await unusedPort( reservedPorts );
	reservedPorts.add( ownerHTTPPort );
	const cacheHTTPPort = await unusedPort( reservedPorts );
	const certPath = path.join( tempRoot, 'gateway-cert.pem' );
	const keyPath = path.join( tempRoot, 'gateway-key.pem' );
	const certificate = spawnSync( 'openssl', [ 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', keyPath, '-out', certPath, '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:TRUE' ], { encoding: 'utf8', timeout: 30000 } );
	assert.equal( certificate.status, 0, `local gateway test certificate generation failed:\n${certificate.stdout}\n${certificate.stderr}` );
	cdnServer = await createCDNAssetServer( keyPath, certPath, [ [ assetHex, assetBytes ], [ cdnAssetHex, cdnAssetBytes ] ] );
	const cdnBaseURL = cdnServer.url;
	await writeFile( manifestInput, JSON.stringify( {
		protocol: 'elsemesh.world/1',
		worldId: worldID,
		ownerPeerId: ownerPeerID,
		authorityPeerId: ownerPeerID,
		authorityEpoch: 1,
		discoverable: true,
		version: 1,
		title: 'Live gateway fixture',
		contentDelivery: 'hybrid',
		cdnBaseURL,
		rules: { gravity: 1, maxVisitors: 2, spawnRadius: 8, avatarComplexity: 20000, physicsProfile: 'elsemesh-default' },
		assets: [
			{ id: assetID, bytes: assetBytes.byteLength, kind: 'glb', priority: 'visible' },
			{ id: cdnAssetID, bytes: cdnAssetBytes.byteLength, kind: 'glb', priority: 'visible', cdnURL: worldAssetCDNURL( cdnBaseURL, cdnAssetID ) },
		],
		objects: [],
		components: [],
		portals: [],
		hosts: [ { peerId: cachePeerID, scopes: [ 'content-cache' ], expiresAt, epoch: 1 } ],
		updatedAt: Math.floor( Date.now() / 1000 ),
	} ), { mode: 0o600 } );
	runCli( binary, [ '--data', ownerData, '--sign-manifest', manifestInput, '--manifest-out', manifestPath ] );
	workerGateway = await createSecureGatewayProxy( cacheHTTPPort, keyPath, certPath );
	secureGateway = liveDirectoryURL
		? { url: livePublicGateway, upgrades: 0, lookups: 0, server: null }
		: await createSecureGatewayProxy( ownerHTTPPort, keyPath, certPath );
	const ownerArgs = [
		'--data', ownerData, '--zerotier-data', ownerZeroTierData, '--manifest', manifestPath, '--p2p-port', String( ownerP2PPort ),
		'--webrtc-udp-port-min', '0', '--webrtc-udp-port-max', '0',
		'--http', `127.0.0.1:${ownerHTTPPort}`, '--dht-mode', 'server', '--public-gateway', secureGateway.url,
		'--public-gateway-data-policy', 'world-data', '--allow-visitor-cache-uploads', '--allow-browser-origin', 'https://elsemesh.org', '--allow-browser-origin', browserOrigin,
	];
	if ( ownerZeroTierUDPPort ) ownerArgs.push( '--zerotier-udp-port', String( ownerZeroTierUDPPort ) );
	if ( liveDirectoryURL ) ownerArgs.push( '--directory-url', liveDirectoryURL );
	if ( zeroTierRemoteHost ) ownerArgs.push( '--zerotier-path-diagnostics' );
	const owner = startDaemon( binary, ownerArgs );
	const daemonReadinessTimeout = zeroTierRemoteHost ? 90000 : 30000;
	await waitForHTTP( `http://127.0.0.1:${ownerHTTPPort}/healthz`, owner, daemonReadinessTimeout );
	const ownerNodeResponse = await fetch( `http://127.0.0.1:${ownerHTTPPort}/.well-known/elsemesh/node` );
	assert.equal( ownerNodeResponse.status, 200, 'temporary owner exposes its signed provider record before invite creation' );
	const ownerNode = await ownerNodeResponse.json();
	assert.equal( ownerNode.payload.nodeId, ownerPeerID );
	assert.equal( ownerNode.payload.gateway, secureGateway.url );
	let defaultInvitePrivateIPv4 = '';
	if ( ownerNode.payload.zeroTierNodeId ) {
		assert.match( ownerNode.payload.zeroTierNodeId, /^[0-9a-f]{10}$/ );
		assert.equal( ownerNode.payload.zeroTierNetworkId, 'e3918db4832a3056' );
		assert.ok( validZeroTierGateway( ownerNode.payload.zeroTierGateway ), 'ZeroTier-enabled invite fixture advertises a signed direct gateway' );
		const privateGateway = new URL( ownerNode.payload.zeroTierGateway );
		assert.equal( net.isIP( privateGateway.hostname ), 4, 'ZeroTier-enabled invite fixture advertises a managed IPv4 locator' );
		assert.equal( Number( privateGateway.port ), ownerP2PPort, 'ticket locator uses the temporary owner worldd P2P port' );
		defaultInvitePrivateIPv4 = privateGateway.hostname;
	} else {
		assert.equal( ownerNode.payload.zeroTierNetworkId || '', '', 'plain worldd advertises no ZeroTier network' );
		assert.equal( ownerNode.payload.zeroTierGateway || '', '', 'plain worldd advertises no ZeroTier gateway' );
	}
	const makeInvite = ( playerNumber, { gateway = secureGateway.url, privateIPv4 = defaultInvitePrivateIPv4 } = {} ) => {
		const args = [ '--data', ownerData, '--manifest', manifestPath, '--p2p-port', String( ownerP2PPort ), '--create-invite', String( playerNumber ) ];
		if ( privateIPv4 ) args.push( '--invite-private-ipv4', privateIPv4 );
		if ( gateway ) args.push( '--invite-gateway', gateway );
		const created = spawnSync( binary, args, { encoding: 'utf8', timeout: 30000 } );
		assert.equal( created.status, 0, `worldd invite creation failed: ${created.stderr}` );
		return created.stdout.trim();
	};
	const historyInviteURL = new URL( makeInvite( 65535, { gateway: secureGateway.url } ) );
	const historyBrowserURL = new URL( '/test/world-invite-history-browser-client.html', browserOrigin );
	historyBrowserURL.search = historyInviteURL.search;
	historyBrowserURL.hash = historyInviteURL.hash;
	const historyReloadResult = await runPeerAssetBrowserClient( historyBrowserURL.href, tempRoot );
	assert.equal( historyReloadResult.status, 'passed', `browser invite ticket did not survive a sanitized page reload: ${historyReloadResult.text}` );
	assert.equal( historyReloadResult.sameTicket, true, 'browser reload restores the exact original ticket' );
	assert.equal( historyReloadResult.samePrivateLocator, true, 'browser reload preserves the ticket locator, including its deliberate absence in a no-ZeroTier build' );
	assert.equal( historyReloadResult.ticketAbsentFromURL, true, 'the bearer ticket remains out of the visible URL after reload' );
	assert.equal( historyReloadResult.clearedAfterPortalState, true, 'clearing history state removes the prior invite route' );
	console.log( 'ok   Chromium restored the invite ticket after reload without putting it back in the URL' );
	if ( liveDirectoryURL ) {
		const nodeResponse = await fetch( `http://127.0.0.1:${ownerHTTPPort}/.well-known/elsemesh/node` );
		assert.equal( nodeResponse.status, 200, 'live owner worldd exposes its signed provider record' );
		const ownerNode = await nodeResponse.json();
		assert.equal( ownerNode.payload.nodeId, ownerPeerID );
		assert.equal( ownerNode.payload.gateway, livePublicGateway );
		const liveInvite = ownerNode.payload.zeroTierNodeId
			? makeInvite( 4, { privateIPv4: new URL( ownerNode.payload.zeroTierGateway ).hostname } )
			: makeInvite( 4 );
		if ( ownerNode.payload.zeroTierNodeId ) {
			assert.match( ownerNode.payload.zeroTierNodeId, /^[0-9a-f]{10}$/ );
			assert.equal( ownerNode.payload.zeroTierNetworkId, 'e3918db4832a3056' );
		} else assert.equal( ownerNode.payload.zeroTierNetworkId || '', '', 'no-ZeroTier worldd advertises no overlay network' );
		const liveResult = await runWorkerDiscoveryClient( {
			worldID, ownerPeerID, cachePeerID: ownerPeerID, zeroTierNodeID: ownerNode.payload.zeroTierNodeId,
			zeroTierGateway: ownerNode.payload.zeroTierGateway || '', zeroTierNodeRecord: ownerNode,
			zeroTierNetworkID: ownerNode.payload.zeroTierNetworkId, directory: liveDirectoryURL,
			inviteURL: liveInvite, assetID, assetSource, certPath,
		} );
		assert.ok( liveResult.ok, `deployed Worker lookup to the public worldd gateway failed: ${liveResult.error || 'unknown error'}\nworldd log:\n${owner.output}` );
		assert.equal( liveResult.nodeId, ownerPeerID, 'deployed Worker lookup selects the live worldd owner' );
		assert.equal( liveResult.gateway, livePublicGateway, 'the client uses the signed public gateway, not the resolver, for world traffic' );
		console.log( 'ok   deployed Worker HostID lookup connects directly to the temporary public worldd gateway' );
	}
	const bootstrap = `/ip4/127.0.0.1/tcp/${ownerP2PPort}/p2p/${ownerPeerID}`;
	const cacheArgs = [
		'--data', cacheData, '--zerotier-data', cacheZeroTierData, '--manifest', manifestPath, '--p2p-port', String( cacheP2PPort ),
		'--webrtc-udp-port-min', '0', '--webrtc-udp-port-max', '0',
		'--http', `127.0.0.1:${cacheHTTPPort}`, '--public-gateway', workerGateway.url, '--dht-mode', 'server', '--bootstrap', bootstrap,
		'--cache-from', ownerPeerID, '--cache-sync-interval', '1s',
	];
	if ( zeroTierUDPPort ) {
		assert.ok( Number.isInteger( zeroTierUDPPort ) && zeroTierUDPPort > 0 && zeroTierUDPPort <= 65535, 'test ZeroTier UDP port must be an integer from 1 to 65535' );
		cacheArgs.push( '--zerotier-udp-port', String( zeroTierUDPPort ) );
	}
	const cache = startDaemon( binary, cacheArgs );
	await waitForHTTP( `http://127.0.0.1:${cacheHTTPPort}/healthz`, cache, daemonReadinessTimeout );
	await waitFor( async () => {
		const pathOnCache = path.join( cacheData, 'assets', assetHex );
		try {
			const cached = await readFile( pathOnCache );
			return cached.equals( assetBytes );
		} catch {
			return false;
		}
	}, 'authorized cache to sync and verify the signed asset', [ owner, cache ] );

	const inviteURLs = [ 1, 2, 3 ].map( playerNumber => makeInvite( playerNumber, { gateway: secureGateway.url } ) );
	const result = await runConnectorClient( {
		worldID, ownerPeerID, cachePeerID, gateway: secureGateway.url, inviteURLs, assetID,
		assetSource, certPath,
	} );
	assert.ok( result.ok, `secure connector client failed: ${result.error || 'unknown error'}` );
	assert.ok( secureGateway.upgrades >= 3, `expected WSS sessions for three distinct invite tickets, saw ${secureGateway.upgrades} upgrades` );

	const peerInvite = makeInvite( 4, { gateway: secureGateway.url } );
	const inviteURL = new URL( peerInvite );
	const browserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	browserURL.search = inviteURL.search;
	browserURL.hash = inviteURL.hash;
	browserURL.searchParams.set( 'assetId', assetID );
	browserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	browserURL.searchParams.set( 'cachePeerId', cachePeerID );
	const peerResult = await runPeerAssetBrowserClient( browserURL.href, tempRoot );
	assert.equal( peerResult.status, 'passed', `browser peer-cache transfer failed: ${peerResult.text}\nowner worldd:\n${owner.output.slice( -6000 )}\ncache worldd:\n${cache.output.slice( -6000 )}` );
	assert.equal( peerResult.peerBytes, assetBytes.byteLength, `headless browser retrieved the full asset from the authorized cache peer; report=${JSON.stringify( peerResult )}` );
	assert.equal( peerResult.worlddBytes, 0, `headless browser did not fall back to owner worldd for asset bytes; report=${JSON.stringify( peerResult )}` );
	console.log( 'ok   headless Chromium proved browser-key-authorized WebRTC asset delivery from a cache worldd' );

	const tamperedInvite = makeInvite( 6, { gateway: secureGateway.url } );
	const tamperedInviteURL = new URL( tamperedInvite );
	const tamperedBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	tamperedBrowserURL.search = tamperedInviteURL.search;
	tamperedBrowserURL.hash = tamperedInviteURL.hash;
	tamperedBrowserURL.searchParams.set( 'assetId', assetID );
	tamperedBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	tamperedBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	tamperedBrowserURL.searchParams.set( 'tamperPeerAsset', '1' );
	const tamperedResult = await runPeerAssetBrowserClient( tamperedBrowserURL.href, tempRoot );
	assert.equal( tamperedResult.status, 'passed', `tampered peer asset was not safely recovered: ${tamperedResult.text}` );
	assert.equal( tamperedResult.tamperedPeerChunks, 1, 'the browser integration altered one cache-peer asset chunk' );
	assert.ok( tamperedResult.peerFailures > 0, `browser rejected the corrupt cache transfer; report=${JSON.stringify( tamperedResult )}` );
	assert.equal( tamperedResult.peerBytes, 0, `corrupt peer bytes were not accepted; report=${JSON.stringify( tamperedResult )}` );
	assert.equal( tamperedResult.worlddBytes, assetBytes.byteLength, `asset recovery used the authorized owner fallback; report=${JSON.stringify( tamperedResult )}` );
	console.log( 'ok   headless Chromium rejected a tampered peer chunk and recovered through the authorized worldd path' );

	const failedPeerInvite = makeInvite( 7, { gateway: secureGateway.url } );
	const failedPeerInviteURL = new URL( failedPeerInvite );
	const failedPeerBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	failedPeerBrowserURL.search = failedPeerInviteURL.search;
	failedPeerBrowserURL.hash = failedPeerInviteURL.hash;
	failedPeerBrowserURL.searchParams.set( 'assetId', assetID );
	failedPeerBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	failedPeerBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	failedPeerBrowserURL.searchParams.set( 'failPeerTransport', '1' );
	const failedPeerResult = await runPeerAssetBrowserClient( failedPeerBrowserURL.href, tempRoot );
	assert.equal( failedPeerResult.status, 'passed', `browser failed to recover after cache-peer WebRTC negotiation failed: ${failedPeerResult.text}` );
	assert.deepEqual( failedPeerResult.candidates, [ cachePeerID ], `the transport failure fixture should have an available cache candidate; report=${JSON.stringify( failedPeerResult )}` );
	assert.ok( failedPeerResult.peerFailures > 0, `the failed peer attempt was recorded; report=${JSON.stringify( failedPeerResult )}` );
	assert.equal( failedPeerResult.peerBytes, 0, `the failed peer setup delivered no asset bytes; report=${JSON.stringify( failedPeerResult )}` );
	assert.equal( failedPeerResult.worlddBytes, assetBytes.byteLength, `the authorized owner supplied the full asset after peer setup failed; report=${JSON.stringify( failedPeerResult )}` );
	console.log( 'ok   headless Chromium recovered through the owner after cache-peer WebRTC negotiation failed' );

	const failedICEPeerInvite = makeInvite( 13, { gateway: secureGateway.url } );
	const failedICEPeerInviteURL = new URL( failedICEPeerInvite );
	const failedICEPeerBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	failedICEPeerBrowserURL.search = failedICEPeerInviteURL.search;
	failedICEPeerBrowserURL.hash = failedICEPeerInviteURL.hash;
	failedICEPeerBrowserURL.searchParams.set( 'assetId', assetID );
	failedICEPeerBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	failedICEPeerBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	failedICEPeerBrowserURL.searchParams.set( 'failPeerICE', '1' );
	const failedICEPeerResult = await runPeerAssetBrowserClient( failedICEPeerBrowserURL.href, tempRoot );
	assert.equal( failedICEPeerResult.status, 'passed', `browser failed to recover after cache-peer ICE setup failed: ${failedICEPeerResult.text}` );
	assert.deepEqual( failedICEPeerResult.candidates, [ cachePeerID ], `the ICE failure fixture should have an available cache candidate; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.equal( failedICEPeerResult.peerICEFailureTriggered, true, `the cache-peer connection must enter the failed state after the answer; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.notEqual( failedICEPeerResult.peerConnectionStateBeforeForcedICEFailure, 'failed', `the ICE failure is injected after the peer connection has started; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.equal( failedICEPeerResult.peerConnectionStateAfterForcedICEFailure, 'failed', `the browser must observe the injected failed state; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.ok( failedICEPeerResult.webRTC.states.some( state => state.connectionState === 'failed' ), `the connection report preserves the failed WebRTC state; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.ok( failedICEPeerResult.peerFailures > 0, `the failed ICE setup was recorded; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.equal( failedICEPeerResult.peerBytes, 0, `the failed ICE attempt delivered no accepted asset bytes; report=${JSON.stringify( failedICEPeerResult )}` );
	assert.equal( failedICEPeerResult.worlddBytes, assetBytes.byteLength, `the authorized owner supplied the full asset after peer ICE failed; report=${JSON.stringify( failedICEPeerResult )}` );
	console.log( 'ok   headless Chromium recovered through the owner after cache-peer ICE failed' );

	const cdnInvite = makeInvite( 14, { gateway: secureGateway.url } );
	const cdnInviteURL = new URL( cdnInvite );
	const cdnBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	cdnBrowserURL.search = cdnInviteURL.search;
	cdnBrowserURL.hash = cdnInviteURL.hash;
	cdnBrowserURL.searchParams.set( 'assetId', cdnAssetID );
	cdnBrowserURL.searchParams.set( 'expectedBytes', String( cdnAssetBytes.byteLength ) );
	cdnBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	const cdnResult = await runPeerAssetBrowserClient( cdnBrowserURL.href, tempRoot );
	assert.equal( cdnResult.status, 'passed', `browser CDN asset delivery failed: ${cdnResult.text}` );
	assert.equal( cdnResult.cdnBytes, cdnAssetBytes.byteLength, `the signed hybrid asset was fetched from the configured CDN; report=${JSON.stringify( cdnResult )}` );
	assert.equal( cdnResult.peerBytes, 0, `successful CDN delivery did not transfer peer bytes; report=${JSON.stringify( cdnResult )}` );
	assert.equal( cdnResult.worlddBytes, 0, `successful CDN delivery did not transfer owner bytes; report=${JSON.stringify( cdnResult )}` );
	assert.equal( cdnServer.requests, 1, 'the local CDN served exactly one cold browser asset request' );
	console.log( 'ok   admitted browser fetched a hybrid asset from its signed CDN URL without worldd or peer bytes' );

	cdnServer.setUnavailable( true );
	const failedCDNPeerInvite = makeInvite( 15, { gateway: secureGateway.url } );
	const failedCDNPeerInviteURL = new URL( failedCDNPeerInvite );
	const failedCDNPeerBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	failedCDNPeerBrowserURL.search = failedCDNPeerInviteURL.search;
	failedCDNPeerBrowserURL.hash = failedCDNPeerInviteURL.hash;
	failedCDNPeerBrowserURL.searchParams.set( 'assetId', cdnAssetID );
	failedCDNPeerBrowserURL.searchParams.set( 'expectedBytes', String( cdnAssetBytes.byteLength ) );
	failedCDNPeerBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	failedCDNPeerBrowserURL.searchParams.set( 'failPeerICE', '1' );
	const failedCDNPeerResult = await runPeerAssetBrowserClient( failedCDNPeerBrowserURL.href, tempRoot );
	assert.equal( failedCDNPeerResult.status, 'passed', `browser failed to recover after CDN and peer ICE failed: ${failedCDNPeerResult.text}` );
	assert.equal( failedCDNPeerResult.cdnFailures, 1, `the signed CDN URL was tried and failed; report=${JSON.stringify( failedCDNPeerResult )}` );
	assert.equal( failedCDNPeerResult.peerICEFailureTriggered, true, `the cache peer then failed during ICE setup; report=${JSON.stringify( failedCDNPeerResult )}` );
	assert.equal( failedCDNPeerResult.peerBytes, 0, `no cache-peer bytes were accepted after ICE failure; report=${JSON.stringify( failedCDNPeerResult )}` );
	assert.equal( failedCDNPeerResult.worlddBytes, cdnAssetBytes.byteLength, `the configured authorized worldd fallback supplied the full asset; report=${JSON.stringify( failedCDNPeerResult )}` );
	assert.equal( cdnServer.requests, 2, 'the second cold browser attempted the unavailable CDN once before peer fallback' );
	console.log( 'ok   browser fell back to the authorized worldd after configured CDN and peer ICE failures' );

	const interruptedPeerInvite = makeInvite( 12, { gateway: secureGateway.url } );
	const interruptedPeerInviteURL = new URL( interruptedPeerInvite );
	const interruptedPeerBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	interruptedPeerBrowserURL.search = interruptedPeerInviteURL.search;
	interruptedPeerBrowserURL.hash = interruptedPeerInviteURL.hash;
	interruptedPeerBrowserURL.searchParams.set( 'assetId', assetID );
	interruptedPeerBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	interruptedPeerBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	interruptedPeerBrowserURL.searchParams.set( 'closePeerAfterConnected', '1' );
	const interruptedPeerResult = await runPeerAssetBrowserClient( interruptedPeerBrowserURL.href, tempRoot );
	assert.equal( interruptedPeerResult.status, 'passed', `browser failed to recover after an established cache-peer WebRTC connection closed: ${interruptedPeerResult.text}` );
	assert.deepEqual( interruptedPeerResult.candidates, [ cachePeerID ], `the post-connect failure fixture should have an available cache candidate; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.equal( interruptedPeerResult.peerCloseTriggered, true, `the fixture must close the peer connection after it reaches connected; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.equal( interruptedPeerResult.peerConnectionStateBeforeForcedClose, 'connected', `the cache peer must reach connected before the forced close; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.equal( interruptedPeerResult.peerConnectionStateAfterForcedClose, 'closed', `the browser's actual peer connection must close; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.ok( interruptedPeerResult.peerFailures > 0, `the post-connect peer failure was recorded; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.equal( interruptedPeerResult.peerBytes, 0, `the interrupted peer transfer must not be accepted as a completed asset; report=${JSON.stringify( interruptedPeerResult )}` );
	assert.equal( interruptedPeerResult.worlddBytes, assetBytes.byteLength, `the authorized owner supplied the full asset after the established peer connection closed; report=${JSON.stringify( interruptedPeerResult )}` );
	console.log( 'ok   headless Chromium recovered through the owner after closing an established cache-peer connection' );

	await stopDaemon( cache );
	const noPeerInvite = makeInvite( 8, { gateway: secureGateway.url } );
	const noPeerInviteURL = new URL( noPeerInvite );
	const noPeerBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	noPeerBrowserURL.search = noPeerInviteURL.search;
	noPeerBrowserURL.hash = noPeerInviteURL.hash;
	noPeerBrowserURL.searchParams.set( 'assetId', assetID );
	noPeerBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	noPeerBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	const noPeerResult = await runPeerAssetBrowserClient( noPeerBrowserURL.href, tempRoot );
	assert.equal( noPeerResult.status, 'passed', `browser failed to fall back when no cache peer was online: ${noPeerResult.text}` );
	assert.deepEqual( noPeerResult.candidates, [], `worldd returned a cache candidate after its only cache peer stopped; report=${JSON.stringify( noPeerResult )}` );
	assert.equal( noPeerResult.peerBytes, 0, `browser did not receive any asset bytes from an offline peer; report=${JSON.stringify( noPeerResult )}` );
	assert.equal( noPeerResult.worlddBytes, assetBytes.byteLength, `browser recovered the missing-peer asset through its authorized owner; report=${JSON.stringify( noPeerResult )}` );
	console.log( 'ok   headless Chromium fell back to the authorized owner when no cache peer was online' );

	const uploadCacheAssetPath = path.join( cacheData, 'assets', assetHex );
	await rm( uploadCacheAssetPath, { force: true } );
	const cacheFromIndex = cacheArgs.indexOf( '--cache-from' );
	const cacheSyncIndex = cacheArgs.indexOf( '--cache-sync-interval' );
	assert.ok( cacheFromIndex >= 0 && cacheSyncIndex > cacheFromIndex, 'visitor upload cache fixture can disable background owner sync' );
	const uploadCacheArgs = [ ...cacheArgs.slice( 0, cacheFromIndex ), ...cacheArgs.slice( cacheSyncIndex + 2 ) ];
	const uploadCache = startDaemon( binary, uploadCacheArgs );
	await waitForHTTP( `http://127.0.0.1:${cacheHTTPPort}/healthz`, uploadCache, daemonReadinessTimeout );
	assert.equal( existsSync( uploadCacheAssetPath ), false, 'visitor upload cache starts without the selected asset' );

	const optedOutInvite = makeInvite( 9, { gateway: secureGateway.url } );
	const optedOutURL = new URL( optedOutInvite );
	const optedOutBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	optedOutBrowserURL.search = optedOutURL.search;
	optedOutBrowserURL.hash = optedOutURL.hash;
	optedOutBrowserURL.searchParams.set( 'assetId', assetID );
	optedOutBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	optedOutBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	const optedOutResult = await runPeerAssetBrowserClient( optedOutBrowserURL.href, tempRoot );
	assert.equal( optedOutResult.status, 'passed', `browser opt-out fixture failed: ${optedOutResult.text}` );
	assert.equal( optedOutResult.visitorUploadStored, false, 'browser sharing defaults off and does not seed the cache' );
	assert.equal( optedOutResult.worlddBytes, assetBytes.byteLength, 'opted-out browser receives the asset through the authorized owner' );
	assert.equal( existsSync( uploadCacheAssetPath ), false, 'visitor opt-out leaves the cache empty' );
	console.log( 'ok   browser cache sharing defaults off and leaves the daemon cache unchanged' );

	const optedInInvite = makeInvite( 10, { gateway: secureGateway.url } );
	const optedInURL = new URL( optedInInvite );
	const optedInBrowserURL = new URL( '/test/world-gateway-browser-client.html', browserOrigin );
	optedInBrowserURL.search = optedInURL.search;
	optedInBrowserURL.hash = optedInURL.hash;
	optedInBrowserURL.searchParams.set( 'assetId', assetID );
	optedInBrowserURL.searchParams.set( 'expectedBytes', String( assetBytes.byteLength ) );
	optedInBrowserURL.searchParams.set( 'cachePeerId', cachePeerID );
	optedInBrowserURL.searchParams.set( 'visitorUpload', '1' );
	const optedInResult = await runPeerAssetBrowserClient( optedInBrowserURL.href, tempRoot );
	assert.equal( optedInResult.status, 'passed', `browser visitor cache upload failed: ${optedInResult.text}\nowner worldd:\n${owner.output.slice( -6000 )}\ncache worldd:\n${uploadCache.output.slice( -6000 )}` );
	assert.equal( optedInResult.visitorUploadStored, true, 'browser reports a verified visitor upload to the cache peer' );
	assert.equal( optedInResult.worlddBytes, assetBytes.byteLength, 'browser obtains the seed bytes from worldd before uploading to the cache' );
	assert.equal( ( await readFile( uploadCacheAssetPath ) ).equals( assetBytes ), true, 'cache daemon verifies and installs visitor-seeded bytes' );
	console.log( 'ok   opted-in browser seeded a selected verified asset into the authorized cache over WebRTC' );
	await stopDaemon( uploadCache );

	let resolverServer;
	try {
		const nodeResponse = await fetch( `http://127.0.0.1:${ownerHTTPPort}/.well-known/elsemesh/node` );
		if ( nodeResponse.status !== 200 ) throw new Error( `running worldd did not provide its signed node record: ${await nodeResponse.text()}` );
		const resolverNode = await nodeResponse.json();
		assert.equal( resolverNode.protocol, 'elsemesh.node/1' );
		assert.equal( resolverNode.payload.nodeId, ownerPeerID, 'the signed advertisement belongs to the invited world owner' );
		assert.equal( resolverNode.payload.gateway, secureGateway.url, 'worldd advertises its actual HTTPS/WSS gateway' );
		const zeroTierNodeID = resolverNode.payload.zeroTierNodeId || '';
		if ( zeroTierNodeID ) {
			assert.match( zeroTierNodeID, /^[0-9a-f]{10}$/, 'libzt-enabled worldd advertises a valid HostID' );
			assert.equal( resolverNode.payload.zeroTierNetworkId, 'e3918db4832a3056', 'libzt-enabled worldd advertises its joined network' );
		} else assert.equal( resolverNode.payload.zeroTierNetworkId || '', '', 'the plain worldd build advertises no ZeroTier network' );
		if ( zeroTierRemoteHost ) {
			assert.match( zeroTierRemoteHost, /^[A-Za-z0-9._@-]+$/, 'remote ZeroTier probe host must be a simple SSH host alias' );
			const privateGateway = resolverNode.payload.zeroTierGateway || '';
			assert.ok( validZeroTierGateway( privateGateway ), 'remote ZeroTier probe requires a signed private gateway' );
			const privateURL = new URL( privateGateway );
			assert.equal( net.isIP( privateURL.hostname ), 4, 'remote ZeroTier probe currently expects the advertised managed IPv4 route' );
			const remote = ( command, timeout = 15000 ) => spawnSync( 'ssh', [ '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', zeroTierRemoteHost, command ], { encoding: 'utf8', timeout } );
			const peerInfo = remote( 'sudo -n /usr/sbin/zerotier-cli info' );
			assert.equal( peerInfo.status, 0, `could not read ZeroTier identity on ${zeroTierRemoteHost}:\n${peerInfo.stderr}` );
			const remotePeerID = peerInfo.stdout.match(/^200 info ([0-9a-f]{10}) /)?.[ 1 ];
			assert.ok( remotePeerID, `could not parse the ZeroTier identity on ${zeroTierRemoteHost}: ${peerInfo.stdout}` );
			const pathResponse = await fetch( `http://127.0.0.1:${ownerHTTPPort}/debug/zerotier/paths?peerId=${remotePeerID}` );
			const pathDiagnostics = await pathResponse.text();
			const nodeRecordURL = new URL( '/.well-known/elsemesh/node', privateGateway ).href;
			const remoteProbe = remote( `curl --noproxy '*' --fail --silent --show-error --max-time 8 ${nodeRecordURL}` );
			const overlayPeers = remoteProbe.status === 0 ? '' : remote( 'sudo -n /usr/sbin/zerotier-cli listpeers' ).stdout;
			const remoteRoute = remoteProbe.status === 0 ? '' : remote( `ip route get ${privateURL.hostname}` ).stdout;
			assert.equal( remoteProbe.status, 0, `remote ZeroTier browser gateway request failed from ${zeroTierRemoteHost} at ${privateGateway}:\n${remoteProbe.stdout}\n${remoteProbe.stderr}\npi3 route:\n${remoteRoute}\npi3 ZeroTier peers:\n${overlayPeers}\nworldd libzt path diagnostics for ${remotePeerID} (HTTP ${pathResponse.status}):\n${pathDiagnostics}\nworldd log:\n${owner.output}` );
			const remoteNode = JSON.parse( remoteProbe.stdout );
			assert.equal( remoteNode.payload?.nodeId, ownerPeerID, 'remote ZeroTier route returns the signed provider record' );
			assert.ok( remoteNode.payload?.worldIds?.includes( worldID ), 'remote ZeroTier provider record advertises the expected world without exposing its manifest' );
			console.log( `ok   remote ZeroTier host ${zeroTierRemoteHost} fetched signed route metadata from ${privateGateway}` );
		}
		resolverServer = await createResolverServer( resolverNode, worldID, keyPath, certPath );
		const workerOptions = zeroTierNodeID
			? {
				worldID, ownerPeerID, cachePeerID: ownerPeerID, zeroTierNodeID,
				zeroTierNetworkID: resolverNode.payload.zeroTierNetworkId, directory: resolverServer.url, assetID, assetSource, certPath,
			}
			: { worldID, ownerPeerID, cachePeerID: ownerPeerID, directory: resolverServer.url, assetID, assetSource, certPath };
		const resolverInvite = new URL( makeInvite( liveDirectoryURL ? 5 : 4 ) );
		resolverInvite.searchParams.delete( 'gateway' );
		workerOptions.inviteURL = resolverInvite.href;
		const result = await runWorkerDiscoveryClient( workerOptions );
		assert.ok( result.ok, `resolver-discovered WSS connector failed: ${result.error || 'unknown error'}\nworldd owner log:\n${owner.output}` );
		assert.equal( result.nodeId, ownerPeerID, 'resolver lookup connects directly to the invited world owner' );
		const privateGateway = resolverNode.payload.zeroTierGateway || '';
		assert.ok( result.gateway === secureGateway.url || privateGateway && result.gateway === privateGateway, 'after resolver lookup, the client connects directly to the signed worldd gateway' );
		assert.equal( resolverServer.lookups, 1, 'the resolver handles exactly one provider lookup' );
		if ( result.gateway === secureGateway.url && secureGateway.server ) assert.ok( secureGateway.upgrades >= 4, 'the client opens a direct WSS session to worldd after provider lookup' );
		console.log( `ok   live WorldID lookup selected worldd gateway ${result.gateway}` );
	} finally {
		await Promise.all( [
			resolverServer && new Promise( ( resolve, reject ) => resolverServer.server.close( ( error ) => error ? reject( error ) : resolve() ) ),
		].filter( Boolean ) );
	}

	console.log( 'ok   live WSS invite admission, signed resolver lookup, and asset delivery' );
} finally {
	for ( const child of processes.reverse() ) await stopDaemon( child );
	if ( secureGateway?.server?.listening ) await new Promise( resolve => secureGateway.server.close( resolve ) );
	if ( workerGateway?.server.listening ) await new Promise( resolve => workerGateway.server.close( resolve ) );
	if ( cdnServer?.server?.listening ) await new Promise( resolve => cdnServer.server.close( resolve ) );
	if ( vite ) await vite.close();
	await rm( tempRoot, { recursive: true, force: true } );
}

function chromiumPath() {
	if ( process.env.ELSEMESH_TEST_CHROMIUM ) return process.env.ELSEMESH_TEST_CHROMIUM;
	for ( const executable of [ 'chromium', 'chromium-browser', 'google-chrome' ] ) {
		for ( const directory of ( process.env.PATH || '' ).split( ':' ) ) {
			const candidate = path.join( directory, executable );
			try { accessSync( candidate, constants.X_OK ); return candidate; } catch {}
		}
	}
	throw new Error( 'Chromium is required; set ELSEMESH_TEST_CHROMIUM to its executable path' );
}

async function runPeerAssetBrowserClient( url, profileRoot ) {
	const profile = await mkdtemp( path.join( profileRoot, 'peer-browser-profile-' ) );
	const browserProcess = spawn( chromiumPath(), [
		'--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions',
		'--disable-background-networking', '--disable-sync', '--no-proxy-server', '--ignore-certificate-errors',
		'--no-first-run', '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
		'--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, 'about:blank',
	], { detached: true, stdio: 'ignore' } );
	let socket;
	try {
		const activePort = path.join( profile, 'DevToolsActivePort' );
		const launchDeadline = Date.now() + 10000;
		while ( ! existsSync( activePort ) && Date.now() < launchDeadline ) {
			if ( browserProcess.exitCode !== null ) throw new Error( `Chromium exited before DevTools started (${browserProcess.exitCode})` );
			await new Promise( resolve => setTimeout( resolve, 50 ) );
		}
		assert.ok( existsSync( activePort ), 'isolated Chromium starts with its dedicated profile' );
		const [ port ] = readFileSync( activePort, 'utf8' ).trim().split( /\r?\n/ );
		const targets = await fetch( `http://127.0.0.1:${port}/json/list` );
		assert.equal( targets.ok, true, 'isolated Chromium exposes a DevTools page target' );
		const page = ( await targets.json() ).find( target => target.type === 'page' && target.webSocketDebuggerUrl );
		assert.ok( page, 'isolated Chromium exposes its page WebSocket' );
		socket = new WebSocket( page.webSocketDebuggerUrl );
		await new Promise( ( resolve, reject ) => {
			socket.addEventListener( 'open', resolve, { once: true } );
			socket.addEventListener( 'error', reject, { once: true } );
		} );
		let nextID = 0;
		const pending = new Map();
		const browserLogs = [];
		socket.addEventListener( 'message', ( { data } ) => {
			const message = JSON.parse( data );
			if ( message.method === 'Runtime.exceptionThrown' ) browserLogs.push( `exception: ${message.params.exceptionDetails.text} ${message.params.exceptionDetails.exception?.description || ''}` );
			if ( message.method === 'Runtime.consoleAPICalled' ) browserLogs.push( `console.${message.params.type}: ${message.params.args.map( value => value.value || value.description || '' ).join( ' ' )}` );
			if ( message.method === 'Log.entryAdded' ) browserLogs.push( `browser log: ${message.params.entry.text}` );
			if ( message.id === undefined ) return;
			const request = pending.get( message.id );
			if ( ! request ) return;
			pending.delete( message.id );
			if ( message.error ) request.reject( new Error( message.error.message ) );
			else request.resolve( message.result );
		} );
		const command = ( method, params = {} ) => new Promise( ( resolve, reject ) => {
			const id = ++nextID;
			pending.set( id, { resolve, reject } );
			socket.send( JSON.stringify( { id, method, params } ) );
		} );
		await command( 'Page.enable' );
		await command( 'Runtime.enable' );
		await command( 'Log.enable' );
		await command( 'Page.navigate', { url } );
		const deadline = Date.now() + 90000;
		while ( Date.now() < deadline ) {
			const state = await command( 'Runtime.evaluate', {
				expression: '({status: document.querySelector("#result")?.dataset.status, text: document.querySelector("#result")?.textContent})',
				returnByValue: true,
			} );
			const value = state.result?.value;
			if ( value?.status === 'passed' || value?.status === 'failed' ) return { status: value.status, text: value.text, ...JSON.parse( value.text ) };
			await new Promise( resolve => setTimeout( resolve, 100 ) );
		}
		const finalState = await command( 'Runtime.evaluate', {
			expression: '({url: location.href, ready: document.readyState, body: document.body?.innerText})',
			returnByValue: true,
		} );
		throw new Error( `browser peer-asset transfer did not complete within 90 seconds: ${JSON.stringify( finalState.result?.value )}\n${browserLogs.join( '\n' )}` );
	} finally {
		socket?.close();
		await stopBrowser( browserProcess );
		await rm( profile, { recursive: true, force: true } );
	}
}

async function stopBrowser( child ) {
	if ( child.exitCode !== null || child.signalCode !== null ) return;
	try { process.kill( -child.pid, 'SIGTERM' ); } catch {}
	if ( await waitForChildExit( child, 1500 ) ) return;
	try { process.kill( -child.pid, 'SIGKILL' ); } catch {}
	try { child.kill( 'SIGKILL' ); } catch {}
	if ( ! await waitForChildExit( child, 3000 ) ) throw new Error( 'isolated Chromium did not stop after SIGKILL' );
}

async function waitForChildExit( child, timeoutMs ) {
	if ( child.exitCode !== null || child.signalCode !== null ) return true;
	return new Promise( resolve => {
		const onClose = () => { clearTimeout( timer ); resolve( true ); };
		const timer = setTimeout( () => {
			child.removeListener( 'close', onClose );
			resolve( false );
		}, timeoutMs );
		child.once( 'close', onClose );
	} );
}

async function runConnectorClient( { worldID, ownerPeerID, cachePeerID, gateway, inviteURLs, assetID, assetSource, certPath } ) {
	const child = fork( fileURLToPath( new URL( './world-gateway-client.mjs', import.meta.url ) ), [ worldID, ownerPeerID, cachePeerID, gateway, assetID, assetSource, ...inviteURLs ], {
		env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath },
		stdio: [ 'ignore', 'pipe', 'pipe', 'ipc' ],
	} );
	child.output = '';
	child.stdout.setEncoding( 'utf8' ).on( 'data', ( value ) => { child.output += value; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', ( value ) => { child.output += value; } );
	let result = null;
	child.on( 'message', ( message ) => { if ( message?.type === 'result' ) result = message; } );
	const exitCode = await new Promise( ( resolve, reject ) => {
		const timer = setTimeout( () => { child.kill( 'SIGKILL' ); reject( new Error( `WSS connector client timed out:\n${child.output}` ) ); }, 45000 );
		child.once( 'exit', ( code ) => { clearTimeout( timer ); resolve( code ); } );
		child.once( 'error', ( error ) => { clearTimeout( timer ); reject( error ); } );
	} );
	assert.equal( exitCode, 0, `WSS connector client exited ${exitCode}:\n${child.output}\n${JSON.stringify( result )}` );
	assert.ok( result, `WSS connector client returned no result:\n${child.output}` );
	return result;
}

async function createSecureGatewayProxy( upstreamPort, keyPath, certPath ) {
	let upgrades = 0;
	let lookups = 0;
	const server = https.createServer( { key: await readFile( keyPath ), cert: await readFile( certPath ) }, ( request, response ) => {
		if ( request.url?.startsWith( '/api/lookup' ) ) lookups ++;
		const upstream = http.request( { hostname: '127.0.0.1', port: upstreamPort, method: request.method, path: request.url, headers: request.headers }, ( upstreamResponse ) => {
			response.writeHead( upstreamResponse.statusCode || 502, upstreamResponse.headers );
			upstreamResponse.pipe( response );
		} );
		upstream.on( 'error', () => { if ( ! response.headersSent ) response.writeHead( 502 ); response.end(); } );
		request.pipe( upstream );
	} );
	server.on( 'upgrade', ( request, clientSocket, head ) => {
		upgrades ++;
		const upstream = http.request( { hostname: '127.0.0.1', port: upstreamPort, method: request.method, path: request.url, headers: request.headers } );
		upstream.on( 'upgrade', ( upstreamResponse, upstreamSocket, responseHead ) => {
			clientSocket.write( `HTTP/1.1 ${upstreamResponse.statusCode} ${upstreamResponse.statusMessage}\r\n` );
			for ( let index = 0; index < upstreamResponse.rawHeaders.length; index += 2 ) clientSocket.write( `${upstreamResponse.rawHeaders[ index ]}: ${upstreamResponse.rawHeaders[ index + 1 ]}\r\n` );
			clientSocket.write( '\r\n' );
			if ( head.length ) upstreamSocket.write( head );
			if ( responseHead.length ) clientSocket.write( responseHead );
			upstreamSocket.pipe( clientSocket );
			clientSocket.pipe( upstreamSocket );
			clientSocket.on( 'error', () => upstreamSocket.destroy() );
			upstreamSocket.on( 'error', () => clientSocket.destroy() );
		} );
		upstream.on( 'response', ( response ) => {
			clientSocket.write( `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n` );
			for ( let index = 0; index < response.rawHeaders.length; index += 2 ) clientSocket.write( `${response.rawHeaders[ index ]}: ${response.rawHeaders[ index + 1 ]}\r\n` );
			clientSocket.write( '\r\n' );
			response.pipe( clientSocket );
		} );
		upstream.on( 'error', () => clientSocket.destroy() );
		upstream.end();
	} );
	await new Promise( ( resolve, reject ) => server.listen( 0, '127.0.0.1', resolve ).once( 'error', reject ) );
	const { port } = server.address();
	return { server, url: `https://127.0.0.1:${port}`, get upgrades() { return upgrades; }, get lookups() { return lookups; } };
}

async function createCDNAssetServer( keyPath, certPath, assets ) {
	const payloads = new Map( assets.map( ( [ digest, bytes ] ) => [ digest, bytes ] ) );
	let requests = 0;
	let unavailable = false;
	const server = https.createServer( { key: await readFile( keyPath ), cert: await readFile( certPath ) }, ( request, response ) => {
		const url = new URL( request.url || '/', 'https://127.0.0.1' );
		const digest = url.pathname.match( /^\/shared\/sha256\/([0-9a-f]{64})$/ )?.[ 1 ];
		const bytes = digest ? payloads.get( digest ) : null;
		if ( request.method !== 'GET' || ! bytes ) {
			response.writeHead( 404, { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } );
			response.end();
			return;
		}
		requests ++;
		if ( unavailable ) {
			response.writeHead( 503, { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } );
			response.end( 'test CDN unavailable' );
			return;
		}
		response.writeHead( 200, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': bytes.byteLength,
			'Cache-Control': 'public, max-age=31536000, immutable',
			'Access-Control-Allow-Origin': '*',
		} );
		response.end( bytes );
	} );
	await new Promise( ( resolve, reject ) => server.listen( 0, '127.0.0.1', resolve ).once( 'error', reject ) );
	return {
		server,
		url: `https://127.0.0.1:${server.address().port}/shared`,
		get requests() { return requests; },
		setUnavailable( value ) { unavailable = value === true; },
	};
}

async function createResolverServer( providerRecord, worldID, keyPath, certPath ) {
	let lookups = 0;
	const server = https.createServer( { key: await readFile( keyPath ), cert: await readFile( certPath ) }, async ( incoming, outgoing ) => {
		try {
			const requestURL = new URL( incoming.url || '/', `https://${incoming.headers.host || 'resolver.local'}` );
			const zeroTierMatch = requestURL.pathname.match( /^\/v1\/zerotier\/([0-9a-f]{16})\/([0-9a-f]{10})$/ );
			const worldMatch = requestURL.pathname.match( /^\/v1\/worlds\/(.+)$/ );
			if ( incoming.method !== 'GET' || ! zeroTierMatch && ! worldMatch ) { outgoing.writeHead( 404 ); outgoing.end(); return; }
			if ( zeroTierMatch && ( zeroTierMatch[ 1 ] !== providerRecord.payload.zeroTierNetworkId || zeroTierMatch[ 2 ] !== providerRecord.payload.zeroTierNodeId ) ) { outgoing.writeHead( 404 ); outgoing.end(); return; }
			if ( worldMatch && decodeURIComponent( worldMatch[ 1 ] ) !== worldID ) { outgoing.writeHead( 404 ); outgoing.end(); return; }
			lookups ++;
			outgoing.writeHead( 200, { 'content-type': 'application/json', 'cache-control': 'no-store' } );
			outgoing.end( JSON.stringify( zeroTierMatch
				? { networkId: providerRecord.payload.zeroTierNetworkId, nodeId: providerRecord.payload.zeroTierNodeId, worldIds: providerRecord.payload.worldIds, providers: [ providerRecord ] }
				: { worldId: worldID, providers: [ providerRecord ] } ) );
		} catch ( error ) {
			if ( outgoing.headersSent ) { console.error( 'resolver fixture failed after sending headers:', error ); outgoing.destroy(); return; }
			outgoing.writeHead( 500 );
			outgoing.end( error instanceof Error ? error.message : 'resolver test failure' );
		}
	} );
	await new Promise( ( resolve, reject ) => server.listen( 0, '127.0.0.1', resolve ).once( 'error', reject ) );
	return { server, url: `https://127.0.0.1:${server.address().port}`, get lookups() { return lookups; } };
}

async function runWorkerDiscoveryClient( options ) {
	const child = spawn( process.execPath, [ fileURLToPath( new URL( './world-gateway-worker-client.mjs', import.meta.url ) ), JSON.stringify( options ) ], {
		env: { ...process.env, ...( options.certPath ? { NODE_EXTRA_CA_CERTS: options.certPath } : {} ) },
		stdio: [ 'ignore', 'pipe', 'pipe' ],
	} );
	child.output = '';
	child.stdout.setEncoding( 'utf8' ).on( 'data', value => { child.output += value; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', value => { child.output += value; } );
	const exitCode = await new Promise( ( resolve, reject ) => {
		const timer = setTimeout( () => { child.kill( 'SIGKILL' ); reject( new Error( `Worker-discovery connector timed out:\n${child.output}` ) ); }, 45000 );
		child.once( 'exit', code => { clearTimeout( timer ); resolve( code ); } );
		child.once( 'error', error => { clearTimeout( timer ); reject( error ); } );
	} );
	assert.equal( exitCode, 0, `Worker-discovery connector exited ${exitCode}:\n${child.output}` );
	return JSON.parse( child.output.trim().split( '\n' ).at( -1 ) );
}

function runCli( binary, args ) {
	const result = spawnSync( binary, args, { encoding: 'utf8', timeout: 30000 } );
	assert.equal( result.status, 0, `${path.basename( binary )} ${args.join( ' ' )} failed:\n${result.stdout}\n${result.stderr}` );
	return result.stdout.trim();
}

function startDaemon( binary, args ) {
	const child = spawn( binary, args, { cwd: daemonDir, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	child.output = '';
	child.stdout.setEncoding( 'utf8' ).on( 'data', ( value ) => { child.output += value; } );
	child.stderr.setEncoding( 'utf8' ).on( 'data', ( value ) => { child.output += value; } );
	processes.push( child );
	return child;
}

async function waitForHTTP( url, child, timeoutMs = 30000 ) {
	await waitFor( async () => {
		try { return ( await fetch( url, { signal: AbortSignal.timeout( 1000 ) } ) ).ok; }
		catch { return false; }
	}, `${url} readiness`, [ child ], timeoutMs );
}

async function waitFor( condition, label, children = [], timeoutMs = 30000 ) {
	const deadline = Date.now() + timeoutMs;
	while ( Date.now() < deadline ) {
		for ( const child of children ) assert.equal( child.exitCode, null, `worldd exited while waiting for ${label}:\n${child.output}` );
		if ( await condition() ) return;
		await new Promise( ( resolve ) => setTimeout( resolve, 150 ) );
	}
	assert.fail( `timed out waiting for ${label}${children.length ? `:\n${children.map( ( child ) => child.output ).join( '\n' )}` : ''}` );
}

async function unusedPort( excluded = new Set() ) {
	for ( let attempt = 0; attempt < 10; attempt++ ) {
		const server = net.createServer();
		await new Promise( ( resolve, reject ) => server.listen( 0, '127.0.0.1', resolve ).once( 'error', reject ) );
		const { port } = server.address();
		await new Promise( ( resolve, reject ) => server.close( ( error ) => error ? reject( error ) : resolve() ) );
		if ( ! excluded.has( port ) ) return port;
	}
	throw new Error( 'could not allocate a unique test port' );
}

async function stopDaemon( child ) {
	if ( ! child || child.exitCode !== null ) return;
	await new Promise( ( resolve ) => {
		const timer = setTimeout( resolve, 5000 );
		child.once( 'exit', () => { clearTimeout( timer ); resolve(); } );
		child.kill( 'SIGTERM' );
	} );
	if ( child.exitCode === null ) {
		child.kill( 'SIGKILL' );
		await new Promise( ( resolve ) => child.once( 'exit', resolve ) );
	}
}
