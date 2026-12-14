import assert from 'node:assert/strict';
import { builtInWorldURL, clearHomeWorld, defaultHomeWorldURL, discoverLocalWorldURL, getHomeWorld, homeWorldStorageKey, listVisitedWorlds, parseWorldInviteURL, rememberWorldVisit, setHomeWorld, worldLauncherStorageKey } from '../src/network/WorldLauncher.js';
import { createWorldInviteURL, worldLinkFromLocation } from '../src/network/WorldConnector.js';
import { decodeWorldInviteRoute, decodeWorldInviteTicket, encodeWorldInviteRoute, encodeWorldInviteTicket, isWorldInviteTicketCode, worldInviteOwnerMatches, WORLD_INVITE_TICKET_CODE_CHARS } from '../src/network/WorldInvite.js';

class MemoryStorage {
	items = new Map();
	getItem( key ) { return this.items.get( key ) ?? null; }
	setItem( key, value ) { this.items.set( key, value ); }
	removeItem( key ) { this.items.delete( key ); }
}

const pageURL = 'https://app.example/tidewater/?worldId=elsemesh:old&nodeId=old';
const peerId = '12D3KooW9fPds2JtYVx5aY6kWqRg9m9M1P2Q3R4S5T6U7V8W9XYZ';
const zeroTierNodeRecord = {
	protocol: 'elsemesh.node/1', signer: peerId, publicKey: 'public-key', signature: 'signature',
	payload: { protocol: 'elsemesh.node/1', nodeId: peerId, gateway: 'https://world-host.example', worldIds: [ 'elsemesh:cave' ], zeroTierNodeId: '3af4fd5d50', zeroTierNetworkId: 'e3918db4832a3056', zeroTierGateway: 'http://10.147.20.4:43127', issuedAt: 1900000000, expiresAt: 1900000600 },
};
const invite = `https://app.example/tidewater/?worldId=elsemesh%3Acave&nodeId=${peerId}&gateway=https%3A%2F%2Fworld.example&directory=https%3A%2F%2Fthruhold.org`;
const priorConfig = globalThis.ELSEMESH_CONFIG;
globalThis.ELSEMESH_CONFIG = { worldResolver: 'https://resolver.example' };

assert.equal( builtInWorldURL( pageURL ), 'https://app.example/tidewater/' );
assert.equal( parseWorldInviteURL( invite, pageURL ), invite );
const ticketFields = { worldId: 'elsemesh:0123456789abcdef', privateIPv4: '172.22.18.42', port: 43127, playerNumber: 42, ownerPeerIdHash: 'AAAAAAAAAAAAAAAAAAAAAA', secret: 'AAAAAAAAAAAAAAAAAAAAAA' };
const ticketCode = encodeWorldInviteTicket( ticketFields );
assert.equal( WORLD_INVITE_TICKET_CODE_CHARS, 66, 'version, WorldID, private locator, player, owner pin, and random secret form the opaque ticket' );
assert.equal( ticketCode.length, WORLD_INVITE_TICKET_CODE_CHARS );
assert.deepEqual( decodeWorldInviteTicket( ticketCode ), { ...ticketFields, ticketCode }, 'versioned tickets round-trip their route locator and random secret' );
assert.throws( () => encodeWorldInviteTicket( { ...ticketFields, secret: 'short' } ), /invalid/ );
assert.throws( () => encodeWorldInviteTicket( { ...ticketFields, privateIPv4: '172.22.018.42' } ), /canonical/ );
assert.throws( () => decodeWorldInviteTicket( `${ticketCode}=` ), /invalid format/ );
const ownerDigest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( `elsemesh.world-invite-owner.v1\n${peerId}` ) ) );
const ownerHash = btoa( String.fromCharCode( ...ownerDigest.slice( 0, 16 ) ) ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/g, '' );
assert.equal( await worldInviteOwnerMatches( { ownerPeerIdHash: ownerHash }, peerId ), true, 'compact bearer ticket pins the advertised signing PeerID' );
assert.equal( await worldInviteOwnerMatches( { ownerPeerIdHash: ownerHash }, `${peerId}x` ), false, 'directory poisoning cannot redirect the ticket to another signing PeerID' );
const compactInvite = createWorldInviteURL( { pageURL, worldId: ticketFields.worldId, inviteTicket: ticketFields } );
const compactInviteURL = new URL( compactInvite );
assert.equal( compactInviteURL.searchParams.has( 'invite' ), false, 'bearer tickets are never sent in the website request query' );
assert.equal( new URLSearchParams( compactInviteURL.hash.slice( 1 ) ).get( 'invite' ), ticketCode, 'Share links place bearer tickets in the URL fragment' );
assert.equal( compactInviteURL.searchParams.has( 'worldId' ), false, 'compact route claims are carried inside the invite code' );
const expandedCompactInvite = new URL( parseWorldInviteURL( compactInvite, pageURL ) );
assert.equal( expandedCompactInvite.searchParams.has( 'worldId' ), false, 'ticket carries its persistent WorldID without duplicating it in the URL' );
assert.equal( expandedCompactInvite.searchParams.has( 'ztNodeId' ), false );
assert.equal( expandedCompactInvite.searchParams.has( 'ztNetworkId' ), false );
assert.equal( expandedCompactInvite.searchParams.has( 'ztGateway' ), false, 'invites resolve private gateway details instead of carrying a direct address' );
assert.equal( expandedCompactInvite.searchParams.has( 'ztNodeRecord' ), false, 'invites never embed a signed node record containing ZeroTier network metadata' );
assert.equal( expandedCompactInvite.searchParams.has( 'directory' ), false, 'compact invite URLs rely on the client-configured resolver instead of exposing a separate resolver locator' );
const compactBrowserLink = worldLinkFromLocation( { search: compactInviteURL.search, hash: compactInviteURL.hash, origin: compactInviteURL.origin } );
assert.equal( compactBrowserLink.worldId, ticketFields.worldId );
assert.equal( compactBrowserLink.zeroTierNodeId, '' );
assert.equal( compactBrowserLink.zeroTierNetworkId, 'e3918db4832a3056', 'the application supplies its shared ZeroTier network configuration' );
assert.equal( compactBrowserLink.zeroTierGateway, 'http://172.22.18.42:43127', 'the optional private locator is reconstructed from four ticket bytes' );
assert.equal( compactBrowserLink.zeroTierNodeRecord, null, 'the resolver supplies signed node metadata outside the invite' );
assert.throws( () => encodeWorldInviteRoute( new URLSearchParams( 'worldId=elsemesh%3Acave&ztNetworkId=e3918db4832a3056' ) ), /unsupported field: ztNetworkId/, 'route tickets reject explicit network IDs' );
const binaryTicketURL = new URL( createWorldInviteURL( { pageURL, inviteTicket: ticketFields, directory: 'https://resolver.example' } ) );
assert.equal( new URLSearchParams( binaryTicketURL.hash.slice( 1 ) ).get( 'invite' ), ticketCode, 'ticket shares use the versioned opaque code without route text' );
assert.equal( binaryTicketURL.searchParams.has( 'invite' ), false, 'the HTTP request cannot carry the bearer ticket to the static host' );
assert.equal( binaryTicketURL.searchParams.has( 'worldId' ), false );
assert.equal( binaryTicketURL.searchParams.has( 'ztNodeId' ), false );
assert.equal( binaryTicketURL.searchParams.has( 'directory' ), false );
assert.equal( parseWorldInviteURL( binaryTicketURL.href, pageURL ), binaryTicketURL.href, 'ticket paste preserves the opaque invite code on the current app path' );
assert.deepEqual( worldLinkFromLocation( { search: binaryTicketURL.search, hash: binaryTicketURL.hash, origin: binaryTicketURL.origin } ).inviteTicket, { ...ticketFields, ticketCode } );
assert.equal( worldLinkFromLocation( { search: binaryTicketURL.search, hash: binaryTicketURL.hash, origin: binaryTicketURL.origin } ).zeroTierNodeId, '' );
assert.equal( binaryTicketURL.href.includes( 'e3918db4832a3056' ), false, 'bearer ticket text never serializes a ZeroTier network ID' );
const accountInviteURL = new URL( createWorldInviteURL( {
	pageURL, worldId: 'elsemesh:cave', zeroTierNodeId: '3af4fd5d50', directory: 'https://resolver.example', identityRequired: true, ownerNodeId: peerId,
} ) );
const accountInviteCode = accountInviteURL.searchParams.get( 'invite' );
assert.ok( accountInviteCode && ! isWorldInviteTicketCode( accountInviteCode ), 'identity-bound invites use route data, not a bearer ticket' );
const accountInviteRoute = decodeWorldInviteRoute( accountInviteCode );
assert.equal( accountInviteRoute.get( 'identityRequired' ), '1', 'pre-registered-identity invites explicitly require identity admission' );
assert.equal( accountInviteRoute.has( 'playerNumber' ), false, 'identity-bound invites do not include a player number' );
assert.equal( accountInviteRoute.get( 'ownerNodeId' ), peerId, 'identity-bound invites pin the intended world provider' );
const accountInviteLink = worldLinkFromLocation( { search: accountInviteURL.search, origin: accountInviteURL.origin } );
assert.equal( accountInviteLink.identityRequired, true );
assert.equal( accountInviteLink.inviteTicket, null );
const pastedAccountInvite = new URL( parseWorldInviteURL( accountInviteURL.href, pageURL ) );
assert.equal( pastedAccountInvite.searchParams.get( 'identityRequired' ), '1', 'pasting an identity-bound invite preserves its authentication requirement' );
assert.equal( pastedAccountInvite.searchParams.get( 'ownerNodeId' ), peerId, 'pasting an identity-bound invite preserves its owner pin' );
assert.throws( () => createWorldInviteURL( { pageURL, inviteTicket: ticketFields, identityRequired: true } ), /separate invite methods/ );
assert.throws( () => createWorldInviteURL( { pageURL, worldId: 'elsemesh:cave', identityRequired: true } ), /pin the intended owner PeerID/ );
assert.throws( () => parseWorldInviteURL( 'https://app.example/tidewater/?invite=bad!', pageURL ), /route code is invalid/ );
const conflictingTicketURL = new URL( pageURL );
conflictingTicketURL.searchParams.set( 'worldId', 'elsemesh:cave' );
conflictingTicketURL.hash = compactInviteURL.hash;
assert.throws( () => parseWorldInviteURL( conflictingTicketURL.href, pageURL ), /conflicting route parameters/ );
const queryTicketURL = new URL( pageURL );
queryTicketURL.searchParams.set( 'invite', ticketCode );
assert.throws( () => parseWorldInviteURL( queryTicketURL.href, pageURL ), /URL fragment/ );
assert.equal( parseWorldInviteURL( 'elsemesh:0123456789abcdef', pageURL ), 'https://app.example/tidewater/?worldId=elsemesh%3A0123456789abcdef&directory=https%3A%2F%2Fresolver.example', 'a bare canonical WorldID becomes a resolver-backed world link' );
assert.throws( () => parseWorldInviteURL( '3AF4FD5D50', pageURL ), /ZeroTier NodeID is not a WorldID/, 'a ZeroTier NodeID is not accepted as a world identifier' );
assert.throws( () => worldLinkFromLocation( { search: '?worldId=elsemesh%3A0123456789abcdef&ztNodeId=3af4fd5d50', origin: 'https://app.example' } ), /must not contain ZeroTier IDs/, 'browser invite routes reject an outer ZeroTier NodeID' );
assert.throws( () => parseWorldInviteURL( `https://app.example/tidewater/?worldId=elsemesh%3Acave&ztNodeId=3af4fd5d50&ztNetworkId=e3918db4832a3056&ztGateway=http%3A%2F%2F10.147.20.4%3A43127&ztNodeRecord=${encodeURIComponent( JSON.stringify( zeroTierNodeRecord ) )}&nodeId=${peerId}&gateway=https%3A%2F%2Fworld-host.example`, pageURL ), /must not contain ZeroTier IDs or private node records/ );
assert.equal( parseWorldInviteURL( 'https://elsemesh.example/another-app/?worldId=elsemesh:cave&gateway=https%3A%2F%2Fworld.example', pageURL ), 'https://app.example/tidewater/?worldId=elsemesh%3Acave&gateway=https%3A%2F%2Fworld.example&directory=https%3A%2F%2Fresolver.example' );
const backupPeerId = '12D3KooWBackupPeerIdentifier12345678901234567890';
const multiGateway = new URL( pageURL );
multiGateway.search = new URLSearchParams( [ [ 'worldId', 'elsemesh:cave' ], [ 'nodeId', peerId ], [ 'gateway', 'https://desktop.example' ], [ 'nodeId', backupPeerId ], [ 'gateway', 'wss://flip.example' ] ] ).toString();
assert.equal( parseWorldInviteURL( multiGateway.href, pageURL ), `${multiGateway.href}&directory=https%3A%2F%2Fresolver.example`, 'validated invites retain ordered candidates and add the configured discovery resolver' );
assert.throws( () => parseWorldInviteURL( `${pageURL}&nodeId=${peerId}`, pageURL ), /must be paired/ );
assert.throws( () => parseWorldInviteURL( 'https://app.example/tidewater/?worldId=bad', pageURL ), /valid WorldID/ );
assert.throws( () => parseWorldInviteURL( 'https://app.example/tidewater/?worldId=elsemesh:cave&gateway=http%3A%2F%2Fworld.example', pageURL ), /invalid or insecure gateway/ );
assert.throws( () => parseWorldInviteURL( `https://app.example/tidewater/?worldId=elsemesh:cave&padding=${'x'.repeat(4096)}`, pageURL ), /too long/ );

const localInvite = parseWorldInviteURL( 'http://127.0.0.1:5189/?worldId=elsemesh:local&gateway=http%3A%2F%2F127.0.0.1%3A5222', 'http://127.0.0.1:5189/' );
assert.equal( new URL( localInvite ).searchParams.get( 'gateway' ), 'http://127.0.0.1:5222' );
assert.throws( () => parseWorldInviteURL( 'http://127.0.0.1:5189/?worldId=elsemesh:local&gateway=http%3A%2F%2Fexample.com', 'http://127.0.0.1:5189/' ), /invalid or insecure gateway/ );

const daemonWorldURL = await discoverLocalWorldURL( {
	pageURL: 'http://127.0.0.1:5189/?renderer=webgl',
	fetchImpl: async ( url, options ) => {
		assert.equal( url.href, 'http://127.0.0.1:5189/api/world/manifest' );
		assert.deepEqual( options, { credentials: 'omit', cache: 'no-store' } );
		return { ok: true, json: async () => ( { document: { payload: { worldId: 'elsemesh:local-demo', ownerPeerId: peerId } } } ) };
	},
} );
assert.equal( new URL( daemonWorldURL ).searchParams.get( 'worldId' ), 'elsemesh:local-demo', 'a bare localhost client opens the world selected by its local daemon' );
assert.equal( new URL( daemonWorldURL ).searchParams.get( 'nodeId' ), peerId );
assert.equal( new URL( daemonWorldURL ).searchParams.get( 'gateway' ), 'http://127.0.0.1:5189' );
assert.equal( new URL( daemonWorldURL ).searchParams.get( 'renderer' ), 'webgl', 'local world selection preserves renderer and debug options' );
assert.equal( await discoverLocalWorldURL( { pageURL: 'https://elsemesh.org/' } ), null, 'daemon world discovery is limited to loopback pages' );
assert.equal( await discoverLocalWorldURL( { pageURL: 'http://127.0.0.1:5189/?worldId=elsemesh:explicit' } ), null, 'an explicit world link is not replaced by local daemon discovery' );
assert.equal( await discoverLocalWorldURL( { pageURL: `http://127.0.0.1:5189/#invite=${ticketCode}` } ), null, 'a bearer invite fragment is not replaced by local daemon discovery' );
assert.equal( await discoverLocalWorldURL( { pageURL: 'http://127.0.0.1:5189/?example=1' } ), null, 'the explicit built-in example route bypasses local daemon discovery' );
globalThis.ELSEMESH_CONFIG = {
	localWorld: { provider: 'http://127.0.0.1:38941', map: 'region-one' },
	localWorldGatewayConfigured: true,
};
const localHostedWorldURL = await discoverLocalWorldURL( {
	pageURL: 'http://127.0.0.1:4179/',
	fetchImpl: async () => ( {
		ok: true,
		json: async () => ( { document: { payload: { worldId: 'elsemesh:legacy-local-test', ownerPeerId: peerId } } } ),
	} ),
} );
assert.equal( new URL( localHostedWorldURL ).searchParams.get( 'localMap' ), null, 'world selection uses the configured local map without putting a second map in the URL' );
assert.equal( new URL( localHostedWorldURL ).searchParams.get( 'worldId' ), 'elsemesh:legacy-local-test', 'a gateway-configured local world is selected from the root URL' );
assert.equal( new URL( localHostedWorldURL ).searchParams.get( 'gateway' ), 'http://127.0.0.1:4179' );
const localHostedRoute = worldLinkFromLocation( { search: new URL( localHostedWorldURL ).search, href: localHostedWorldURL } );
assert.equal( localHostedRoute.localProvider, 'http://127.0.0.1:38941', 'root-world routing retains the configured loopback bridge provider' );
assert.equal( localHostedRoute.localMap, 'region-one', 'root-world routing retains the configured region selector' );
assert.equal( localHostedRoute.worldId, 'elsemesh:legacy-local-test' );
assert.equal( localHostedRoute.gateway, 'http://127.0.0.1:4179' );
globalThis.ELSEMESH_CONFIG.localWorldGatewayConfigured = false;
assert.equal( await discoverLocalWorldURL( { pageURL: 'http://127.0.0.1:4179/', fetchImpl: () => { throw new Error( 'local-only preview must not probe worldd' ); } } ), null, 'local-only previews do not require or probe an owner gateway' );

const storage = new MemoryStorage();
assert.equal( rememberWorldVisit( { pageURL, worldId: 'elsemesh:cave', nodeId: peerId, gateway: 'https://world.example', directory: 'https://thruhold.org', title: 'Hosted World', storage, now: 10 } ), true );
assert.deepEqual( listVisitedWorlds( { pageURL, storage } ), [ { worldId: 'elsemesh:cave', title: 'Hosted World', url: invite, updatedAt: 10 } ] );
assert.equal( setHomeWorld( { ...listVisitedWorlds( { pageURL, storage } )[ 0 ], pageURL, storage } ), true, 'home selection preserves the full saved provider invite' );
assert.deepEqual( getHomeWorld( { pageURL, storage } ), { worldId: 'elsemesh:cave', title: 'Hosted World', url: invite } );
const barePageURL = 'https://app.example/tidewater/';
assert.equal( defaultHomeWorldURL( { pageURL: barePageURL, storage } ), invite, 'a bare app visit opens the explicitly selected home ThruHold' );
assert.equal( defaultHomeWorldURL( { pageURL: `${barePageURL}?view=beach`, storage } ), `${invite}&view=beach`, 'non-routing camera/debug query parameters survive home routing' );
assert.equal( defaultHomeWorldURL( { pageURL: `${barePageURL}?example=1`, storage } ), null, 'the explicit built-in example override bypasses the personal home' );
assert.equal( defaultHomeWorldURL( { pageURL: invite, storage } ), null, 'an explicit invite is never replaced by the personal home' );
assert.equal( defaultHomeWorldURL( { pageURL: `${barePageURL}#invite=${ticketCode}`, storage } ), null, 'a bearer invite fragment is never replaced by the personal home' );
storage.setItem( homeWorldStorageKey(), JSON.stringify( { worldId: 'elsemesh:other', title: 'Wrong world', url: invite } ) );
assert.equal( getHomeWorld( { pageURL, storage } ), null, 'a stored home ID must match its validated invite URL' );
storage.setItem( homeWorldStorageKey(), JSON.stringify( { worldId: 'elsemesh:cave', title: 'External', url: 'https://evil.example/?worldId=elsemesh:cave' } ) );
assert.equal( getHomeWorld( { pageURL, storage } ), null, 'a stored home must stay on this app origin and path' );
storage.setItem( homeWorldStorageKey(), JSON.stringify( { worldId: 'elsemesh:cave', title: 'Insecure', url: 'https://app.example/tidewater/?worldId=elsemesh:cave&gateway=http%3A%2F%2Fworld.example' } ) );
assert.equal( getHomeWorld( { pageURL, storage } ), null, 'a secure app must reject an insecure home gateway' );
assert.equal( setHomeWorld( { pageURL, worldId: 'elsemesh:cave', nodeId: peerId, gateway: 'https://world.example', directory: 'https://thruhold.org', title: 'Hosted World', storage } ), true );
assert.equal( clearHomeWorld( { storage } ), true );
assert.equal( getHomeWorld( { pageURL, storage } ), null, 'home selection can be cleared' );
rememberWorldVisit( { pageURL, worldId: 'elsemesh:cave', nodeId: peerId, gateway: 'https://backup.example', title: 'Hosted World Updated', storage, now: 20 } );
assert.equal( listVisitedWorlds( { pageURL, storage } )[ 0 ].title, 'Hosted World Updated' );
assert.equal( listVisitedWorlds( { pageURL, storage } )[ 0 ].url.includes( 'backup.example' ), true );
for ( let i = 0; i < 14; i ++ ) rememberWorldVisit( { pageURL, worldId: `elsemesh:test-${i}`, storage, now: 30 + i } );
assert.equal( listVisitedWorlds( { pageURL, storage } ).length, 12 );
storage.setItem( worldLauncherStorageKey(), JSON.stringify( [ { worldId: 'elsemesh:external', url: 'https://evil.example/?worldId=elsemesh:external' } ] ) );
assert.deepEqual( listVisitedWorlds( { pageURL, storage } ), [] );
if ( priorConfig === undefined ) delete globalThis.ELSEMESH_CONFIG;
else globalThis.ELSEMESH_CONFIG = priorConfig;

console.log( 'world launcher routing and local visit storage passed' );
