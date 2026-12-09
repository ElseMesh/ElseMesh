const ROUTE_KEYS = Object.freeze( [ 'worldId', 'ztNodeId', 'ztGateway', 'ztNodeRecord', 'nodeId', 'gateway', 'directory', 'identityRequired', 'ownerNodeId' ] );
const ROUTE_KEY_SET = new Set( ROUTE_KEYS );
const MAX_ROUTE_PAYLOAD_CHARS = 3072;
const MAX_ROUTE_CODE_CHARS = 4096;
export const WORLD_INVITE_TICKET_SECRET_BYTES = 16;
export const WORLD_INVITE_TICKET_OWNER_HASH_BYTES = 16;
export const WORLD_INVITE_TICKET_CODE_CHARS = 59;

function encodeBase64URL( value ) {
	const bytes = new TextEncoder().encode( value );
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return globalThis.btoa( binary ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/g, '' );
}

function decodeBase64URL( value ) {
	if ( typeof value !== 'string' || value.length === 0 || value.length > MAX_ROUTE_CODE_CHARS || ! /^[A-Za-z0-9_-]+$/.test( value ) ) throw new Error( 'Invite route code is invalid or too long' );
	const base64 = value.replace( /-/g, '+' ).replace( /_/g, '/' );
	const binary = globalThis.atob( base64 + '='.repeat( ( 4 - base64.length % 4 ) % 4 ) );
	const bytes = Uint8Array.from( binary, character => character.charCodeAt( 0 ) );
	const decoded = new TextDecoder( 'utf-8', { fatal: true } ).decode( bytes );
	if ( encodeBase64URL( decoded ) !== value ) throw new Error( 'Invite route code is not canonical base64url' );
	return decoded;
}

function encodeBase64URLBytes( bytes ) {
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return globalThis.btoa( binary ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/g, '' );
}

function decodeBase64URLBytes( value, expectedLength ) {
	if ( typeof value !== 'string' || ! /^[A-Za-z0-9_-]+$/.test( value ) ) throw new Error( 'Invite ticket is invalid' );
	const base64 = value.replace( /-/g, '+' ).replace( /_/g, '/' );
	let binary;
	try { binary = globalThis.atob( base64 + '='.repeat( ( 4 - base64.length % 4 ) % 4 ) ); }
	catch { throw new Error( 'Invite ticket is invalid' ); }
	const bytes = Uint8Array.from( binary, character => character.charCodeAt( 0 ) );
	if ( bytes.length !== expectedLength || encodeBase64URLBytes( bytes ) !== value ) throw new Error( 'Invite ticket has an invalid length or encoding' );
	return bytes;
}

export function isWorldInviteTicketCode( value ) {
	return typeof value === 'string' && /^i2-[0-9a-f]{10}-[A-Za-z0-9_-]{22}-[A-Za-z0-9_-]{22}$/.test( value );
}

export function encodeWorldInviteTicket( { zeroTierNodeId, ownerPeerIdHash, secret } = {} ) {
	if ( ! /^[0-9a-f]{10}$/i.test( zeroTierNodeId || '' ) ) throw new Error( 'Invite ticket fields are invalid' );
	decodeBase64URLBytes( ownerPeerIdHash, WORLD_INVITE_TICKET_OWNER_HASH_BYTES );
	decodeBase64URLBytes( secret, WORLD_INVITE_TICKET_SECRET_BYTES );
	return `i2-${ zeroTierNodeId.toLowerCase() }-${ ownerPeerIdHash }-${ secret }`;
}

export function decodeWorldInviteTicket( code ) {
	const match = typeof code === 'string' && /^i2-([0-9a-f]{10})-([A-Za-z0-9_-]{22})-([A-Za-z0-9_-]{22})$/.exec( code );
	if ( ! match || code.length !== WORLD_INVITE_TICKET_CODE_CHARS ) throw new Error( 'Invite ticket has an invalid format' );
	decodeBase64URLBytes( match[ 2 ], WORLD_INVITE_TICKET_OWNER_HASH_BYTES );
	decodeBase64URLBytes( match[ 3 ], WORLD_INVITE_TICKET_SECRET_BYTES );
	return { zeroTierNodeId: match[ 1 ], ownerPeerIdHash: match[ 2 ], secret: match[ 3 ], ticketCode: code };
}

export async function worldInviteOwnerMatches( ticket, peerId ) {
	if ( ! ticket?.ownerPeerIdHash || typeof peerId !== 'string' || ! /^[A-Za-z0-9]{20,256}$/.test( peerId ) || ! globalThis.crypto?.subtle ) return false;
	const digest = new Uint8Array( await globalThis.crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( `elsemesh.world-invite-owner.v1\n${peerId}` ) ) );
	return encodeBase64URLBytes( digest.slice( 0, WORLD_INVITE_TICKET_OWNER_HASH_BYTES ) ) === ticket.ownerPeerIdHash;
}

export function encodeWorldInviteRoute( params ) {
	const route = params instanceof URLSearchParams ? params : new URLSearchParams( params );
	for ( const key of route.keys() ) if ( ! ROUTE_KEY_SET.has( key ) ) throw new Error( `Invite route contains unsupported field: ${key}` );
	if ( route.toString().length > MAX_ROUTE_PAYLOAD_CHARS ) throw new Error( 'Invite route data is too large' );
	return encodeBase64URL( route.toString() );
}

export function decodeWorldInviteRoute( code ) {
	const route = new URLSearchParams( decodeBase64URL( code ) );
	for ( const key of route.keys() ) if ( ! ROUTE_KEY_SET.has( key ) ) throw new Error( `Invite route contains unsupported field: ${key}` );
	for ( const key of [ 'worldId', 'ztNodeId', 'ztGateway', 'ztNodeRecord', 'directory', 'identityRequired', 'ownerNodeId' ] ) {
		if ( route.getAll( key ).length > 1 ) throw new Error( `Invite route contains duplicate ${key}` );
	}
	if ( route.has( 'identityRequired' ) && route.get( 'identityRequired' ) !== '1' ) throw new Error( 'Invite identity requirement is invalid' );
	if ( route.has( 'ownerNodeId' ) && ! /^[A-Za-z0-9]{20,256}$/.test( route.get( 'ownerNodeId' ) ) ) throw new Error( 'Invite route contains an invalid owner PeerID' );
	const nodeIds = route.getAll( 'nodeId' );
	const gateways = route.getAll( 'gateway' );
	if ( nodeIds.length !== gateways.length && ! ( nodeIds.length === 0 && gateways.length === 1 ) ) throw new Error( 'Invite provider IDs and gateways must be paired' );
	if ( ! route.has( 'worldId' ) && ! route.has( 'ztNodeId' ) ) throw new Error( 'Invite route does not identify a world or ZeroTier node' );
	if ( route.has( 'ztGateway' ) !== route.has( 'ztNodeRecord' ) || route.has( 'ztGateway' ) && ! route.has( 'ztNodeId' ) ) throw new Error( 'A direct ZeroTier gateway requires its HostID and signed node record' );
	return route;
}

export const WORLD_INVITE_ROUTE_KEYS = ROUTE_KEYS;
