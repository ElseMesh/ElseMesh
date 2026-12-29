import { isWorldID } from './WorldIdentity.js';
import { decodeWorldInviteRoute, decodeWorldInviteTicket, isWorldInviteTicketCode, worldInviteCodesFromLocation, WORLD_INVITE_ROUTE_KEYS } from './WorldInvite.js';

const STORAGE_KEY = 'elsemesh.visited-worlds.v1';
const HOME_STORAGE_KEY = 'elsemesh.home-world.v1';
const MAX_VISITED_WORLDS = 12;
const MAX_INVITE_URL_CHARS = 4096;

function appPageURL( value ) {
	const url = new URL( value );
	if ( ! [ 'http:', 'https:' ].includes( url.protocol ) ) throw new Error( 'World links must use HTTP or HTTPS' );
	url.search = '';
	url.hash = '';
	return url;
}

function configuredWorldResolver() {
	const value = globalThis.ELSEMESH_CONFIG?.worldResolver || '';
	if ( ! value ) return '';
	const resolver = new URL( value );
	if ( resolver.protocol !== 'https:' || resolver.username || resolver.password || ! [ '', '/' ].includes( resolver.pathname ) || resolver.search || resolver.hash ) throw new Error( 'Configured world resolver must be an HTTPS origin' );
	return resolver.origin;
}

function isLoopback( hostname ) {
	return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

function validGateway( value, page ) {
	try {
		const gateway = new URL( value );
		if ( gateway.username || gateway.password || ! [ '', '/' ].includes( gateway.pathname ) || gateway.search || gateway.hash ) return false;
		if ( [ 'https:', 'wss:' ].includes( gateway.protocol ) ) return true;
		return page.protocol === 'http:' && isLoopback( page.hostname ) && [ 'http:', 'ws:' ].includes( gateway.protocol ) && isLoopback( gateway.hostname );
	} catch {
		return false;
	}
}

function validPrivateGateway( value ) {
	try {
		const gateway = new URL( value );
		if ( gateway.protocol !== 'http:' || gateway.username || gateway.password || ! [ '', '/' ].includes( gateway.pathname ) || gateway.search || gateway.hash ) return false;
		const match = /^172\.22\.(\d{1,3})\.(\d{1,3})$/.exec( gateway.hostname );
		const port = gateway.port ? Number( gateway.port ) : 80;
		if ( ! match || ! Number.isInteger( port ) || port < 1 || port > 65535 ) return false;
		const octets = match.slice( 1 ).map( Number );
		return octets.every( ( value, index ) => value <= 255 && String( value ) === match[ index + 1 ] ) && ! ( octets[ 0 ] === 0 && octets[ 1 ] === 0 ) && ! ( octets[ 0 ] === 255 && octets[ 1 ] === 255 );
	} catch {
		return false;
	}
}

function normalizedWorldURL( { pageURL, worldId, nodeId = '', gateway = '', providers = [], privateGateway = '', directory = '', identityRequired = false, ownerNodeId = '' } ) {
	const page = appPageURL( pageURL );
	if ( ! isWorldID( worldId ) ) throw new Error( 'Invite does not contain a valid WorldID' );
	const candidates = providers.length ? providers : nodeId && gateway ? [ { nodeId, gateway } ] : [];
	if ( candidates.length > 8 ) throw new Error( 'Invite contains too many gateway candidates' );
	for ( const candidate of candidates ) {
		if ( ! /^[A-Za-z0-9]{20,256}$/.test( candidate.nodeId || '' ) ) throw new Error( 'Invite contains an invalid provider ID' );
		if ( ! validGateway( candidate.gateway, page ) ) throw new Error( 'Invite contains an invalid or insecure gateway' );
	}
	if ( ! candidates.length && nodeId ) throw new Error( 'Invite provider ID and gateway must be supplied together' );
	if ( ! candidates.length && gateway && ! validGateway( gateway, page ) ) throw new Error( 'Invite contains an invalid or insecure gateway' );
	if ( privateGateway && ! validPrivateGateway( privateGateway ) ) throw new Error( 'Invite contains an invalid private ZeroTier gateway' );
	if ( identityRequired && ! privateGateway && ! candidates.length && ! gateway && ! directory ) throw new Error( 'Identity-bound invites need a private locator, public gateway, or configured resolver' );
	if ( directory ) {
		const directoryURL = new URL( directory );
		if ( directoryURL.protocol !== 'https:' || directoryURL.username || directoryURL.password || ! [ '', '/' ].includes( directoryURL.pathname ) || directoryURL.search || directoryURL.hash ) throw new Error( 'Invite contains an invalid directory URL' );
	}
	page.searchParams.set( 'worldId', worldId );
	if ( privateGateway ) page.searchParams.set( 'privateGateway', new URL( privateGateway ).origin );
	if ( identityRequired ) page.searchParams.set( 'identityRequired', '1' );
	if ( ownerNodeId ) page.searchParams.set( 'ownerNodeId', ownerNodeId );
	for ( const key of [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ] ) page.searchParams.delete( key );
	page.searchParams.delete( 'nodeId' );
	page.searchParams.delete( 'gateway' );
	for ( const candidate of candidates ) {
		page.searchParams.append( 'nodeId', candidate.nodeId );
		page.searchParams.append( 'gateway', candidate.gateway );
	}
	if ( ! candidates.length && gateway ) page.searchParams.set( 'gateway', gateway );
	if ( directory ) page.searchParams.set( 'directory', directory );
	return page;
}

export function builtInWorldURL( pageURL = globalThis.location?.href ) {
	return appPageURL( pageURL ).href;
}

export function parseWorldInviteURL( value, pageURL = globalThis.location?.href ) {
	const page = appPageURL( pageURL );
	const input = String( value ).trim();
	if ( input.length > MAX_INVITE_URL_CHARS ) throw new Error( 'Invite URL is too long' );
	const resolver = configuredWorldResolver();
	if ( isWorldID( input ) ) {
		if ( ! resolver ) throw new Error( 'No ThruHold resolver is configured; paste a full invite URL or configure worldResolver in elsemesh-config.js' );
		return normalizedWorldURL( { pageURL: page.href, worldId: input, directory: resolver } ).href;
	}
	if ( /^[0-9a-f]{10}$/i.test( input ) ) throw new Error( 'A ZeroTier NodeID is not a WorldID; use the persistent WorldID from the world owner' );
	let invite;
	try {
		invite = new URL( input, page );
	} catch {
		throw new Error( 'Enter a valid ElseMesh world invite URL' );
	}
	if ( ! [ 'http:', 'https:' ].includes( invite.protocol ) || invite.username || invite.password ) throw new Error( 'Enter a valid ElseMesh world invite URL' );
	const outerParams = invite.searchParams;
	const inviteCodes = worldInviteCodesFromLocation( invite );
	let params = outerParams;
	if ( inviteCodes.length ) {
		if ( inviteCodes.length !== 1 || [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ].some( key => outerParams.has( key ) ) || outerParams.has( 'localProvider' ) || outerParams.has( 'localMap' ) ) throw new Error( 'Compact invites cannot be combined with separate world or local-provider route parameters' );
		if ( isWorldInviteTicketCode( inviteCodes[ 0 ] ) ) {
			if ( [ ...WORLD_INVITE_ROUTE_KEYS ].some( key => key !== 'gateway' && outerParams.has( key ) ) || outerParams.getAll( 'gateway' ).length > 1 ) throw new Error( 'Compact invite contains conflicting route parameters' );
			decodeWorldInviteTicket( inviteCodes[ 0 ] );
			const directGateway = outerParams.get( 'gateway' ) || '';
			if ( directGateway && ! validGateway( directGateway, page ) ) throw new Error( 'Compact invite gateway must be a secure HTTPS/WSS origin' );
			if ( ! directGateway && ! resolver ) throw new Error( 'Compact invite tickets require a public gateway or the configured HTTPS Worker resolver' );
			const ticketURL = appPageURL( page.href );
			if ( directGateway ) ticketURL.searchParams.set( 'gateway', directGateway );
			ticketURL.hash = new URLSearchParams( [ [ 'invite', inviteCodes[ 0 ] ] ] ).toString();
			return ticketURL.href;
		}
		params = decodeWorldInviteRoute( inviteCodes[ 0 ] );
	}
	const nodeIds = params.getAll( 'nodeId' );
	const gateways = params.getAll( 'gateway' );
	if ( nodeIds.length !== gateways.length && ! ( nodeIds.length === 0 && gateways.length === 1 ) ) throw new Error( 'Invite provider IDs and gateways must be paired' );
	if ( [ 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord' ].some( key => params.has( key ) ) ) throw new Error( 'Invite routes must not contain ZeroTier IDs or private node records' );
	return normalizedWorldURL( {
		pageURL: page.href,
		worldId: params.get( 'worldId' ),
		providers: nodeIds.map( ( nodeId, index ) => ( { nodeId, gateway: gateways[ index ] } ) ),
		gateway: nodeIds.length ? '' : gateways[ 0 ] || '',
		directory: params.get( 'directory' ) || resolver,
		identityRequired: params.get( 'identityRequired' ) === '1',
		privateGateway: params.get( 'privateGateway' ) || '',
		ownerNodeId: params.get( 'ownerNodeId' ) || '',
	} ).href;
}

function getStorage( storage ) {
	if ( storage !== undefined ) return storage;
	try { return globalThis.localStorage; } catch { return null; }
}

function readVisitedWorlds( pageURL, storage ) {
	if ( ! storage ) return [];
	let raw;
	try { raw = JSON.parse( storage.getItem( STORAGE_KEY ) || '[]' ); } catch { return []; }
	if ( ! Array.isArray( raw ) ) return [];
	const visited = [];
	for ( const item of raw ) {
		if ( ! item || typeof item.url !== 'string' ) continue;
		try {
			const page = appPageURL( pageURL );
			const storedURL = new URL( item.url );
			if ( storedURL.origin !== page.origin || storedURL.pathname !== page.pathname || storedURL.username || storedURL.password ) continue;
			const url = parseWorldInviteURL( item.url, pageURL );
			const worldId = new URL( url ).searchParams.get( 'worldId' );
			const title = typeof item.title === 'string' ? item.title.trim().slice( 0, 80 ) : '';
			visited.push( { worldId, title: title || worldId, url, updatedAt: Number.isFinite( item.updatedAt ) ? item.updatedAt : 0 } );
		} catch {}
	}
	const byWorld = new Map();
	for ( const item of visited.sort( ( a, b ) => b.updatedAt - a.updatedAt ) ) if ( ! byWorld.has( item.worldId ) ) byWorld.set( item.worldId, item );
	return [ ...byWorld.values() ].slice( 0, MAX_VISITED_WORLDS );
}

export function listVisitedWorlds( { pageURL = globalThis.location?.href, storage } = {} ) {
	return readVisitedWorlds( pageURL, getStorage( storage ) );
}

export function getHomeWorld( { pageURL = globalThis.location?.href, storage } = {} ) {
	const targetStorage = getStorage( storage );
	if ( ! targetStorage ) return null;
	try {
		const saved = JSON.parse( targetStorage.getItem( HOME_STORAGE_KEY ) || 'null' );
		if ( ! saved || typeof saved.url !== 'string' || typeof saved.worldId !== 'string' ) return null;
		const page = appPageURL( pageURL ), stored = new URL( saved.url );
		if ( stored.origin !== page.origin || stored.pathname !== page.pathname || stored.username || stored.password ) return null;
		const url = parseWorldInviteURL( saved.url, pageURL );
		if ( new URL( url ).searchParams.get( 'worldId' ) !== saved.worldId ) return null;
		return { worldId: saved.worldId, title: String( saved.title || saved.worldId ).slice( 0, 80 ), url };
	} catch {
		return null;
	}
}

export function setHomeWorld( { pageURL = globalThis.location?.href, worldId, nodeId = '', gateway = '', providers = [], directory = '', title = '', url: worldURL = '', storage } = {} ) {
	const targetStorage = getStorage( storage );
	if ( ! targetStorage ) return false;
	const url = worldURL ? parseWorldInviteURL( worldURL, pageURL ) : normalizedWorldURL( { pageURL, worldId, nodeId, gateway, providers, directory } ).href;
	const actualWorldId = new URL( url ).searchParams.get( 'worldId' );
	if ( worldId && worldId !== actualWorldId ) throw new Error( 'Home world ID does not match its invite URL' );
	try {
		targetStorage.setItem( HOME_STORAGE_KEY, JSON.stringify( { worldId: actualWorldId, title: String( title || actualWorldId ).trim().slice( 0, 80 ), url } ) );
		return true;
	} catch {
		return false;
	}
}

export function clearHomeWorld( { storage } = {} ) {
	const targetStorage = getStorage( storage );
	if ( ! targetStorage ) return false;
	try { targetStorage.removeItem( HOME_STORAGE_KEY ); return true; } catch { return false; }
}

export function defaultHomeWorldURL( { pageURL = globalThis.location?.href, storage } = {} ) {
	const current = new URL( pageURL );
	if ( current.searchParams.has( 'localProvider' ) || current.searchParams.has( 'localMap' ) ) return null;
	if ( current.searchParams.has( 'worldId' ) || current.searchParams.has( 'ztNodeId' ) || worldInviteCodesFromLocation( current ).length || current.searchParams.get( 'example' ) === '1' ) return null;
	const home = getHomeWorld( { pageURL, storage } );
	if ( ! home ) return null;
	const url = new URL( home.url );
	for ( const [ key, value ] of current.searchParams ) {
		if ( ! [ 'worldId', 'ztNodeId', 'ztNetworkId', 'ztGateway', 'ztNodeRecord', 'nodeId', 'gateway', 'directory', 'example' ].includes( key ) ) url.searchParams.append( key, value );
	}
	return url.href;
}

export function rememberWorldVisit( { pageURL = globalThis.location?.href, worldId, nodeId = '', gateway = '', providers = [], directory = '', title = '', storage, now = Date.now() } = {} ) {
	const url = normalizedWorldURL( { pageURL, worldId, nodeId, gateway, providers, directory } ).href;
	const targetStorage = getStorage( storage );
	if ( ! targetStorage ) return false;
	const visited = readVisitedWorlds( pageURL, targetStorage ).filter( item => item.worldId !== worldId );
	visited.unshift( { worldId, title: String( title || worldId ).trim().slice( 0, 80 ), url, updatedAt: now } );
	try {
		targetStorage.setItem( STORAGE_KEY, JSON.stringify( visited.slice( 0, MAX_VISITED_WORLDS ) ) );
		return true;
	} catch {
		return false;
	}
}

export function worldLauncherStorageKey() {
	return STORAGE_KEY;
}

export function homeWorldStorageKey() {
	return HOME_STORAGE_KEY;
}
