const ROUTE_KEYS = Object.freeze( [ 'worldId', 'nodeId', 'gateway', 'privateGateway', 'directory', 'identityRequired', 'ownerNodeId' ] );
const ROUTE_KEY_SET = new Set( ROUTE_KEYS );
const MAX_ROUTE_PAYLOAD_CHARS = 3072;
const MAX_ROUTE_CODE_CHARS = 4096;
export const WORLD_INVITE_TICKET_SECRET_BYTES = 16;
export const WORLD_INVITE_TICKET_OWNER_HASH_BYTES = 16;
export const WORLD_INVITE_WORLD_ID_BYTES = 8;
export const WORLD_INVITE_PRIVATE_LOCATOR_BYTES = 4;
export const WORLD_INVITE_TICKET_PAYLOAD_BYTES = 47;
export const WORLD_INVITE_TICKET_CODE_CHARS = 66;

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

function isPrivateGateway( value ) {
	try {
		const url = new URL( value );
		if ( url.protocol !== 'http:' || url.username || url.password || ! [ '', '/' ].includes( url.pathname ) || url.search || url.hash ) return false;
		const match = /^172\.22\.(\d{1,3})\.(\d{1,3})$/.exec( url.hostname );
		const port = url.port ? Number( url.port ) : 80;
		if ( ! match || ! Number.isInteger( port ) || port < 1 || port > 65535 ) return false;
		const octets = match.slice( 1 ).map( Number );
		return octets.every( ( part, index ) => part <= 255 && String( part ) === match[ index + 1 ] ) && ! ( octets[ 0 ] === 0 && octets[ 1 ] === 0 ) && ! ( octets[ 0 ] === 255 && octets[ 1 ] === 255 );
	} catch {
		return false;
	}
}

export function isWorldInviteTicketCode( value ) {
	return typeof value === 'string' && /^i3-[A-Za-z0-9_-]{63}$/.test( value );
}

export function worldInviteCodesFromLocation( location ) {
	const queryCodes = new URLSearchParams( location?.search || '' ).getAll( 'invite' );
	const fragmentParams = new URLSearchParams( String( location?.hash || '' ).replace( /^#/, '' ) );
	const fragmentCodes = fragmentParams.getAll( 'invite' );
	if ( queryCodes.some( isWorldInviteTicketCode ) ) throw new Error( 'Bearer invite tickets must be placed in the URL fragment' );
	if ( queryCodes.length && fragmentCodes.length ) throw new Error( 'Invite cannot be supplied in both the query and fragment' );
	if ( fragmentCodes.length > 1 || fragmentCodes.length === 1 && ! isWorldInviteTicketCode( fragmentCodes[ 0 ] ) ) throw new Error( 'URL fragment must contain one valid bearer invite ticket' );
	return fragmentCodes.length ? fragmentCodes : queryCodes;
}

export function isCompactWorldID( value ) {
	return typeof value === 'string' && /^elsemesh:[0-9a-f]{16}$/.test( value ) && value !== 'elsemesh:0000000000000000';
}

function worldIDBytes( worldId ) {
	if ( ! isCompactWorldID( worldId ) ) throw new Error( 'Invite ticket requires an 8-byte persistent WorldID' );
	return Uint8Array.from( worldId.slice( 'elsemesh:'.length ).match( /.{2}/g ), value => Number.parseInt( value, 16 ) );
}

function privateLocatorBytes( privateIPv4 = '', port = 0 ) {
	const bytes = new Uint8Array( WORLD_INVITE_PRIVATE_LOCATOR_BYTES );
	if ( privateIPv4 === '' && port === 0 ) return bytes;
	if ( typeof privateIPv4 !== 'string' || ! Number.isInteger( port ) || port < 1 || port > 65535 ) throw new Error( 'Invite private IPv4 and port must be provided together' );
	const match = /^172\.22\.(\d{1,3})\.(\d{1,3})$/.exec( privateIPv4 );
	if ( ! match ) throw new Error( 'Invite private IPv4 must be in 172.22.0.0/16' );
	const octets = match.slice( 1 ).map( Number );
	if ( octets.some( ( value, index ) => value < 0 || value > 255 || String( value ) !== match[ index + 1 ] ) || octets[ 0 ] === 0 && octets[ 1 ] === 0 || octets[ 0 ] === 255 && octets[ 1 ] === 255 ) throw new Error( 'Invite private IPv4 is not a canonical usable host address' );
	bytes[ 0 ] = octets[ 0 ];
	bytes[ 1 ] = octets[ 1 ];
	bytes[ 2 ] = port >>> 8;
	bytes[ 3 ] = port & 0xff;
	return bytes;
}

export function encodeWorldInviteTicket( { worldId, privateIPv4 = '', port = 0, playerNumber, ownerPeerIdHash, secret } = {} ) {
	const id = worldIDBytes( worldId );
	const locator = privateLocatorBytes( privateIPv4, port );
	if ( ! Number.isInteger( playerNumber ) || playerNumber < 1 || playerNumber > 65535 ) throw new Error( 'Invite ticket player number is invalid' );
	const ownerHash = decodeBase64URLBytes( ownerPeerIdHash, WORLD_INVITE_TICKET_OWNER_HASH_BYTES );
	const secretBytes = decodeBase64URLBytes( secret, WORLD_INVITE_TICKET_SECRET_BYTES );
	const payload = new Uint8Array( WORLD_INVITE_TICKET_PAYLOAD_BYTES );
	payload[ 0 ] = 1; // bearer invite mode
	payload.set( id, 1 );
	payload.set( locator, 9 );
	payload[ 13 ] = playerNumber >>> 8;
	payload[ 14 ] = playerNumber & 0xff;
	payload.set( ownerHash, 15 );
	payload.set( secretBytes, 31 );
	return `i3-${ encodeBase64URLBytes( payload ) }`;
}

export function decodeWorldInviteTicket( code ) {
	if ( ! isWorldInviteTicketCode( code ) || code.length !== WORLD_INVITE_TICKET_CODE_CHARS ) throw new Error( 'Invite ticket has an invalid format' );
	const payload = decodeBase64URLBytes( code.slice( 3 ), WORLD_INVITE_TICKET_PAYLOAD_BYTES );
	if ( payload[ 0 ] !== 1 ) throw new Error( 'Invite ticket mode is invalid' );
	const playerNumber = payload[ 13 ] * 256 + payload[ 14 ];
	if ( playerNumber === 0 ) throw new Error( 'Invite ticket player number is invalid' );
	const locator = payload.slice( 9, 13 );
	const hasLocator = locator.some( byte => byte !== 0 );
	const privateIPv4 = hasLocator ? `172.22.${ locator[ 0 ] }.${ locator[ 1 ] }` : '';
	const port = hasLocator ? locator[ 2 ] * 256 + locator[ 3 ] : 0;
	if ( hasLocator && ( locator[ 0 ] === 0 && locator[ 1 ] === 0 || locator[ 0 ] === 255 && locator[ 1 ] === 255 || port === 0 ) ) throw new Error( 'Invite private locator is invalid' );
	const ticket = {
		worldId: `elsemesh:${ [ ...payload.slice( 1, 9 ) ].map( byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' ) }`,
		privateIPv4, port, playerNumber,
		ownerPeerIdHash: encodeBase64URLBytes( payload.slice( 15, 31 ) ),
		secret: encodeBase64URLBytes( payload.slice( 31, 47 ) ),
		ticketCode: code,
	};
	if ( encodeWorldInviteTicket( ticket ) !== code ) throw new Error( 'Invite ticket is not canonical' );
	return ticket;
}

export async function worldInviteOwnerMatches( ticket, peerId ) {
	if ( ! ticket?.ownerPeerIdHash || typeof peerId !== 'string' || ! /^[A-Za-z0-9]{20,256}$/.test( peerId ) || ! globalThis.crypto?.subtle ) return false;
	const digest = new Uint8Array( await globalThis.crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( `elsemesh.world-invite-owner.v1\n${peerId}` ) ) );
	return encodeBase64URLBytes( digest.slice( 0, WORLD_INVITE_TICKET_OWNER_HASH_BYTES ) ) === ticket.ownerPeerIdHash;
}

export function encodeWorldInviteRoute( params ) {
	const route = params instanceof URLSearchParams ? params : new URLSearchParams( params );
	for ( const key of route.keys() ) if ( ! ROUTE_KEY_SET.has( key ) ) throw new Error( `Invite route contains unsupported field: ${key}` );
	const privateGateways = route.getAll( 'privateGateway' );
	if ( privateGateways.length > 1 || privateGateways.length === 1 && ! isPrivateGateway( privateGateways[ 0 ] ) ) throw new Error( 'Invite route contains an invalid private ZeroTier gateway' );
	if ( privateGateways.length === 0 && route.getAll( 'gateway' ).length === 0 && ! route.has( 'directory' ) ) throw new Error( 'Invite route needs a private locator, public gateway, or resolver' );
	if ( route.toString().length > MAX_ROUTE_PAYLOAD_CHARS ) throw new Error( 'Invite route data is too large' );
	return encodeBase64URL( route.toString() );
}

export function decodeWorldInviteRoute( code ) {
	const route = new URLSearchParams( decodeBase64URL( code ) );
	for ( const key of route.keys() ) if ( ! ROUTE_KEY_SET.has( key ) ) throw new Error( `Invite route contains unsupported field: ${key}` );
	const privateGateways = route.getAll( 'privateGateway' );
	if ( privateGateways.length > 1 || privateGateways.length === 1 && ! isPrivateGateway( privateGateways[ 0 ] ) ) throw new Error( 'Invite route contains an invalid private ZeroTier gateway' );
	for ( const key of [ 'worldId', 'directory', 'identityRequired', 'ownerNodeId' ] ) {
		if ( route.getAll( key ).length > 1 ) throw new Error( `Invite route contains duplicate ${key}` );
	}
	if ( route.has( 'identityRequired' ) && route.get( 'identityRequired' ) !== '1' ) throw new Error( 'Invite identity requirement is invalid' );
	if ( route.has( 'ownerNodeId' ) && ! /^[A-Za-z0-9]{20,256}$/.test( route.get( 'ownerNodeId' ) ) ) throw new Error( 'Invite route contains an invalid owner PeerID' );
	const nodeIds = route.getAll( 'nodeId' );
	const gateways = route.getAll( 'gateway' );
	if ( nodeIds.length !== gateways.length && ! ( nodeIds.length === 0 && gateways.length === 1 ) ) throw new Error( 'Invite provider IDs and gateways must be paired' );
	if ( ! route.has( 'worldId' ) ) throw new Error( 'Invite route does not identify a world' );
	if ( privateGateways.length === 0 && gateways.length === 0 && ! route.has( 'directory' ) ) throw new Error( 'Invite route needs a private locator, public gateway, or resolver' );
	return route;
}

export const WORLD_INVITE_ROUTE_KEYS = ROUTE_KEYS;
