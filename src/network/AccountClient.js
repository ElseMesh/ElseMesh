import { isWorldID } from './WorldIdentity.js';

const DB_NAME = 'elsemesh-account-v1';
const STORE_NAME = 'device-keys';
const KEY_ID = 'account-key';
const GIS_URL = 'https://accounts.google.com/gsi/client';
const FACEBOOK_SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';
const TELEGRAM_AUTH_ORIGIN = 'https://oauth.telegram.org';
const TELEGRAM_CALLBACK_ORIGIN = 'https://elsemesh.org';
const TELEGRAM_CALLBACK_URI = `${TELEGRAM_CALLBACK_ORIGIN}/api/auth/telegram/callback`;
const PROOF_DOMAIN = 'elsemesh.account-proof/1\n';
const WORLD_PROPOSAL_DOMAIN = 'elsemesh.world-proposal-submission/1\n';
const WORLD_PROPOSAL_PROTOCOL = 'elsemesh.world-proposal-submission/1';
const WORLD_PLAYER_IDENTITY_DOMAIN = 'elsemesh.world-player-identity-submission/1\n';
const WORLD_PLAYER_IDENTITY_PROTOCOL = 'elsemesh.world-player-identity-submission/1';

export function accountConfiguration( config = globalThis.ELSEMESH_CONFIG, worldAccountd = '' ) {
	if ( ! config || typeof config !== 'object' ) config = {};
	const accountd = String( worldAccountd || '' ).trim();
	const googleClientId = String( config.googleClientId || '' ).trim();
	const facebookAppId = String( config.facebookAppId || '' ).trim();
	const telegramClientId = String( config.telegramClientId || '' ).trim();
	if ( ! accountd ) return null;
	let endpoint;
	try { endpoint = new URL( accountd ); } catch { return null; }
	if ( endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ) return null;
	endpoint.pathname = endpoint.pathname.replace( /\/+$/, '' );
	return Object.freeze( { accountd: endpoint.href.replace( /\/$/, '' ), googleClientId, facebookAppId, telegramClientId } );
}

export function accountdEndpointForConnector( connector ) {
	// Account credentials go only to a secure gateway selected by the connected
	// world. Prefer its signed provider records over a private ZeroTier route.
	const candidates = [
		...( connector?.providers || [] ).map( provider => provider.gateway ),
		connector?.gateway,
	];
	for ( const value of candidates ) {
		try {
			const endpoint = new URL( value );
			if ( endpoint.protocol === 'wss:' ) endpoint.protocol = 'https:';
			if ( endpoint.protocol === 'https:' && ! endpoint.username && ! endpoint.password && [ '', '/' ].includes( endpoint.pathname ) && ! endpoint.search && ! endpoint.hash ) return endpoint.origin;
		} catch {}
	}
	return '';
}

export function createAccountProofMessage( challenge, origin ) {
	return new TextEncoder().encode( `${ PROOF_DOMAIN }${ challenge.challengeId}\n${ challenge.nonce}\n${ origin}` );
}

export function createWorldVisitorProofMessage( worldId, challenge ) {
	if ( ! isWorldID( worldId ) || ! /^[0-9a-f]{32}$/.test( challenge?.visitorChallengeId || '' ) || typeof challenge?.visitorNonce !== 'string' || ! /^[A-Za-z0-9_-]{40,64}$/.test( challenge.visitorNonce ) ) throw new Error( 'Invalid world visitor challenge' );
	return new TextEncoder().encode( `elsemesh.world-visitor-proof/1\n${ worldId }\n${ challenge.visitorChallengeId }\n${ challenge.visitorNonce }` );
}

export function createPeerAssetProofMessage( worldId, grant, challenge ) {
	if ( ! isWorldID( worldId ) || grant?.protocol !== 'elsemesh.peer-asset-grant/1' || grant.worldId !== worldId || ! /^sha256:[0-9a-f]{64}$/.test( grant.manifestDigest || '' ) || ! /^[A-Za-z0-9]{20,256}$/.test( grant.servingPeerId || '' ) || ! [ 'download', 'upload' ].includes( grant.direction ) || ! Number.isSafeInteger( grant.issuedAt ) || ! Number.isSafeInteger( grant.expiresAt ) || ! /^sha256:[0-9a-f]{64}$/.test( grant.requesterKeyFingerprint || '' ) || ! /^[0-9a-f]{32}$/.test( challenge?.peerAssetChallengeId || '' ) || typeof challenge?.peerAssetNonce !== 'string' || ! /^[A-Za-z0-9_-]{40,64}$/.test( challenge.peerAssetNonce ) ) throw new Error( 'Invalid peer asset proof inputs' );
	return new TextEncoder().encode( `elsemesh.peer-asset-proof/1\n${ worldId }\n${ grant.manifestDigest }\n${ grant.servingPeerId }\n${ grant.direction }\n${ grant.issuedAt }\n${ grant.expiresAt }\n${ grant.requesterKeyFingerprint }\n${ challenge.peerAssetChallengeId }\n${ challenge.peerAssetNonce }` );
}

export async function createWorldProposalSubmission( proposal, grant, keyPair ) {
	if ( ! keyPair?.privateKey || ! keyPair?.publicKey || proposal?.protocol !== 'elsemesh.world-proposal/1' || ! isWorldID( proposal.worldId ) || grant?.protocol !== 'elsemesh.world-role/1' ) throw new Error( 'Invalid world proposal submission inputs' );
	const accountPublicKey = encodeBase64URL( new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) ) );
	const unsigned = { protocol: WORLD_PROPOSAL_PROTOCOL, accountPublicKey, grant: JSON.parse( JSON.stringify( grant ) ), proposal: JSON.parse( JSON.stringify( proposal ) ) };
	const message = new TextEncoder().encode( WORLD_PROPOSAL_DOMAIN + canonicalJSONStringify( unsigned ) );
	const signature = encodeBase64URL( new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, message ) ) );
	return { ...unsigned, signature };
}

export async function createWorldPlayerIdentitySubmission( action, grant, keyPair ) {
	if ( ! keyPair?.privateKey || ! keyPair?.publicKey || action?.protocol !== WORLD_PLAYER_IDENTITY_PROTOCOL || ! isWorldID( action.worldId ) || ! [ 'register', 'revoke' ].includes( action.action ) || ! /^sha256:[a-f0-9]{64}$/.test( action.subject || '' ) || grant?.protocol !== 'elsemesh.world-role/1' ) throw new Error( 'Invalid world player identity submission inputs' );
	const accountPublicKey = encodeBase64URL( new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) ) );
	const unsigned = { protocol: WORLD_PLAYER_IDENTITY_PROTOCOL, accountPublicKey, grant: JSON.parse( JSON.stringify( grant ) ), action: JSON.parse( JSON.stringify( action ) ) };
	const message = new TextEncoder().encode( WORLD_PLAYER_IDENTITY_DOMAIN + canonicalJSONStringify( unsigned ) );
	const signature = encodeBase64URL( new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, message ) ) );
	return { ...unsigned, signature };
}

function canonicalJSONStringify( value ) {
	const normalized = JSON.parse( JSON.stringify( value ) );
	return canonicalJSONValue( normalized );
}

function canonicalJSONValue( value ) {
	if ( Array.isArray( value ) ) return `[${ value.map( canonicalJSONValue ).join( ',' ) }]`;
	if ( value && typeof value === 'object' ) return `{${ Object.keys( value ).sort().map( ( key ) => `${ quoteCanonicalString( key ) }:${ canonicalJSONValue( value[ key ] ) }` ).join( ',' ) }}`;
	if ( typeof value === 'string' ) return quoteCanonicalString( value );
	return JSON.stringify( value );
}

function quoteCanonicalString( value ) {
	return JSON.stringify( value ).replace( /[<>&\u2028\u2029]/g, ( character ) => `\\u${ character.charCodeAt( 0 ).toString( 16 ).padStart( 4, '0' )}` );
}

export class AccountClient {
	constructor( config, onChange = () => {} ) {
		this.config = config || {};
		this.onChange = onChange;
		this.sessionToken = null;
		this.expiresAt = 0;
		this.fingerprint = '';
		this.busy = false;
		this.error = '';
		this.sessionTimer = null;
		this.facebookSDKReady = this.config.facebookAppId ? loadFacebookSDK( this.config.facebookAppId ).catch( () => false ) : Promise.resolve( false );
		this.providersLoaded = false;
		this.providerConfigPromise = null;
		this.configurationRequest = 0;
	}

	get signedIn() { return !! this.sessionToken && this.expiresAt > Date.now(); }

	async configureForConnector( connector ) {
		const config = accountConfiguration( globalThis.ELSEMESH_CONFIG, accountdEndpointForConnector( connector ) );
		if ( ! config ) {
			if ( this.config.accountd ) {
				++this.configurationRequest;
				this.providerConfigPromise = null;
				clearTimeout( this.sessionTimer );
				this.sessionToken = null;
				this.expiresAt = 0;
				this.fingerprint = '';
				this.config = { accountd: '', googleClientId: '', facebookAppId: '', telegramClientId: '' };
				this.providersLoaded = true;
				this.hasProviders = false;
				this.error = 'This world has no secure account gateway';
				this.#changed();
			}
			return false;
		}
		if ( this.config.accountd === config.accountd && this.providersLoaded ) return this.hasProviders;
		if ( this.config.accountd === config.accountd && this.providerConfigPromise ) return this.providerConfigPromise;
		if ( this.config.accountd && this.config.accountd !== config.accountd ) {
			clearTimeout( this.sessionTimer );
			this.sessionToken = null;
			this.expiresAt = 0;
			this.fingerprint = '';
		}
		const requestID = ++this.configurationRequest;
		this.config = { accountd: config.accountd, googleClientId: '', facebookAppId: '', telegramClientId: '' };
		this.providersLoaded = false;
		this.hasProviders = false;
		this.error = '';
		this.#changed();
		const load = ( async () => {
			const controller = new AbortController();
			const timeout = setTimeout( () => controller.abort(), 4000 );
			try {
				const response = await this.#request( '/api/provider-config', { signal: controller.signal } );
				if ( response?.protocol !== 'elsemesh.account-provider-config/1' ) throw new Error( 'Account service returned an unsupported provider configuration' );
				const values = [ response.googleClientId, response.facebookAppId, response.telegramClientId ];
				if ( values.some( value => value !== undefined && ( typeof value !== 'string' || value.length > 512 || /[\u0000-\u0020\u007f]/.test( value ) ) ) ) throw new Error( 'Account service returned an invalid provider configuration' );
				if ( requestID !== this.configurationRequest || this.config.accountd !== config.accountd ) return false;
				this.config = {
					accountd: config.accountd,
					googleClientId: response.googleClientId || '',
					facebookAppId: response.facebookAppId || '',
					telegramClientId: response.telegramClientId || '',
				};
				this.facebookSDKReady = this.config.facebookAppId ? loadFacebookSDK( this.config.facebookAppId ).catch( () => false ) : Promise.resolve( false );
				this.hasProviders = values.some( value => typeof value === 'string' && value !== '' );
				if ( ! this.hasProviders ) this.error = 'No sign-in providers are configured for this world';
				return this.hasProviders;
			} catch ( error ) {
				if ( requestID === this.configurationRequest && this.config.accountd === config.accountd ) {
					this.error = 'The world account service could not provide its sign-in configuration';
				}
				return false;
			} finally {
				clearTimeout( timeout );
				if ( requestID === this.configurationRequest && this.config.accountd === config.accountd ) {
					this.providersLoaded = true;
					this.providerConfigPromise = null;
					this.#changed();
				}
			}
		} )();
		this.providerConfigPromise = load;
		return load;
	}

	async createWorldVisitorProof( worldId, challenge ) {
		if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
		const keyPair = await this.#keyPair();
		const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
		const signature = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createWorldVisitorProofMessage( worldId, challenge ) ) );
		return { visitorChallengeId: challenge.visitorChallengeId, visitorPublicKey: encodeBase64URL( publicKey ), visitorProof: encodeBase64URL( signature ) };
	}

	async getWorldVisitorKeyFingerprint() {
		if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
		const keyPair = await this.#keyPair();
		const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
		const digest = new Uint8Array( await crypto.subtle.digest( 'SHA-256', publicKey ) );
		return `sha256:${[ ...digest ].map( byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' )}`;
	}

	async createPeerAssetProof( worldId, grant, challenge ) {
		if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
		const keyPair = await this.#keyPair();
		const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
		const signature = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createPeerAssetProofMessage( worldId, grant, challenge ) ) );
		return { peerAssetChallengeId: challenge.peerAssetChallengeId, visitorPublicKey: encodeBase64URL( publicKey ), visitorProof: encodeBase64URL( signature ) };
	}

	async getWorldIdentity( worldId ) {
		if ( ! isWorldID( worldId ) ) throw new Error( 'A valid world ID is required' );
		const identity = await this.#request( `/api/world-identity?worldId=${ encodeURIComponent( worldId ) }`, { authenticated: true } );
		if ( identity?.worldId !== worldId || typeof identity.subject !== 'string' || ! /^sha256:[a-f0-9]{64}$/.test( identity.subject ) ) throw new Error( 'Account service returned an invalid world identity' );
		return identity;
	}
	get status() {
		if ( this.busy ) return 'Signing in…';
		if ( this.signedIn ) return `Signed in · ${ this.fingerprint}`;
		if ( ! this.providersLoaded ) return 'Loading sign-in methods…';
		if ( this.error ) return `Sign-in unavailable · ${ this.error}`;
		return 'Signed out';
	}

	async signIn() {
		if ( this.busy ) return;
		this.busy = true;
		this.error = '';
		this.#changed();
		try {
			if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
			const keyPair = await this.#keyPair();
			if ( ! this.config.googleClientId ) throw new Error( 'Google sign-in is not configured' );
			await loadGoogleIdentity();
			const challenge = await this.#request( '/api/challenge' );
			const credential = await requestGoogleCredential( this.config.googleClientId, challenge.nonce );
			if ( ! credential ) throw new Error( 'Google did not return an ID token' );
			const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
			const message = createAccountProofMessage( challenge, location.origin );
			const proof = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, message ) );
			const session = await this.#request( '/api/session', {
				method: 'POST',
				body: {
					credential,
					challengeId: challenge.challengeId,
					publicKey: encodeBase64URL( publicKey ),
					proof: encodeBase64URL( proof ),
				},
			} );
			this.sessionToken = session.sessionToken;
			this.expiresAt = Number( session.expiresAt ) * 1000;
			this.fingerprint = session.accountKeyFingerprint;
			clearTimeout( this.sessionTimer );
			this.sessionTimer = setTimeout( () => {
				this.#clearSession();
				this.#changed();
			}, Math.max( 0, this.expiresAt - Date.now() ) );
		} catch ( error ) {
			this.error = error?.message || String( error );
			throw error;
		} finally {
			this.busy = false;
			this.#changed();
		}
	}

	signInWithFacebook() {
		if ( this.busy ) return Promise.resolve();
		if ( ! this.config.facebookAppId || ! globalThis.FB?.login ) {
			this.error = 'Facebook sign-in is not ready';
			this.#changed();
			return Promise.reject( new Error( this.error ) );
		}
		// Start FB.login synchronously in the button gesture so browsers allow its popup.
		const credentialPromise = requestFacebookCredential();
		this.busy = true;
		this.error = '';
		this.#changed();
		return ( async () => {
			try {
				const accessToken = await credentialPromise;
				if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
				const keyPair = await this.#keyPair();
				const challenge = await this.#request( '/api/challenge' );
				const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
				const proof = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createAccountProofMessage( challenge, location.origin ) ) );
				const session = await this.#request( '/api/session/facebook', {
					method: 'POST',
					body: { accessToken, challengeId: challenge.challengeId, publicKey: encodeBase64URL( publicKey ), proof: encodeBase64URL( proof ) },
				} );
				this.#acceptSession( session );
			} catch ( error ) {
				this.error = error?.message || String( error );
				throw error;
			} finally {
				this.busy = false;
				this.#changed();
			}
		} )();
	}

	signInWithTelegram() {
		if ( this.busy ) return Promise.resolve();
		if ( ! this.config.telegramClientId ) {
			this.error = 'Telegram sign-in is not configured';
			this.#changed();
			return Promise.reject( new Error( this.error ) );
		}
		if ( ! globalThis.isSecureContext || ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) {
			this.error = 'Secure context, WebCrypto, and IndexedDB are required';
			this.#changed();
			return Promise.reject( new Error( this.error ) );
		}
		// Open synchronously from the button gesture so popup blockers allow the OIDC flow.
		const popup = globalThis.open( 'about:blank', 'elsemesh-telegram-login', 'popup,width=520,height=720' );
		if ( ! popup ) {
			this.error = 'Allow popups to sign in with Telegram';
			this.#changed();
			return Promise.reject( new Error( this.error ) );
		}
		this.busy = true;
		this.error = '';
		this.#changed();
		return ( async () => {
			let popupReply;
			try {
				const keyPair = await this.#keyPair();
				const challenge = await this.#request( '/api/challenge' );
				const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
				const proof = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createAccountProofMessage( challenge, location.origin ) ) );
				const flow = await this.#request( '/api/auth/telegram/start', {
					method: 'POST',
					body: { challengeId: challenge.challengeId, publicKey: encodeBase64URL( publicKey ), proof: encodeBase64URL( proof ) },
				} );
				const authorizationURL = new URL( flow.authorizationURL );
				if ( authorizationURL.origin !== TELEGRAM_AUTH_ORIGIN || authorizationURL.searchParams.get( 'client_id' ) !== this.config.telegramClientId
					|| authorizationURL.searchParams.get( 'redirect_uri' ) !== TELEGRAM_CALLBACK_URI || authorizationURL.searchParams.get( 'response_type' ) !== 'code'
					|| authorizationURL.searchParams.get( 'state' ) !== flow.state || authorizationURL.searchParams.get( 'code_challenge_method' ) !== 'S256'
					|| ! authorizationURL.searchParams.get( 'code_challenge' ) || ! authorizationURL.searchParams.get( 'scope' )?.split( /\s+/ ).includes( 'openid' ) ) {
					throw new Error( 'Account service returned an invalid Telegram authorization route' );
				}
				popupReply = waitForTelegramPopup( popup, flow.state );
				popup.location.replace( authorizationURL.href );
				const result = await popupReply.promise;
				if ( result.error ) throw new DOMException( 'Telegram sign-in was cancelled', 'AbortError' );
				if ( typeof result.code !== 'string' || result.code.length < 1 || result.code.length > 4096 ) throw new Error( 'Telegram did not return an authorization code' );
				const session = await this.#request( '/api/auth/telegram/callback', { method: 'POST', body: { state: result.state, code: result.code } } );
				this.#acceptSession( session );
			} catch ( error ) {
				this.error = error?.message || String( error );
				throw error;
			} finally {
				popupReply?.cancel();
				try { popup.close(); } catch {}
				this.busy = false;
				this.#changed();
			}
		} )();
	}

	#acceptSession( session ) {
		this.sessionToken = session.sessionToken;
		this.expiresAt = Number( session.expiresAt ) * 1000;
		this.fingerprint = session.accountKeyFingerprint;
		clearTimeout( this.sessionTimer );
		this.sessionTimer = setTimeout( () => {
			this.#clearSession();
			this.#changed();
		}, Math.max( 0, this.expiresAt - Date.now() ) );
	}

	async logout() {
		if ( this.sessionToken ) await this.#request( '/api/logout', { method: 'POST', authenticated: true } );
		this.#clearSession();
		this.#changed();
	}

	async unlinkKey() {
		await this.#request( '/api/me/key', { method: 'DELETE', authenticated: true } );
		await this.#deleteKeyPair();
		this.#clearSession();
		this.#changed();
	}

	async deleteAccount() {
		await this.#request( '/api/account', { method: 'DELETE', authenticated: true } );
		await this.#deleteKeyPair();
		this.#clearSession();
		this.#changed();
	}

	async submitWorldProposal( gateway, proposal, grant ) {
		if ( ! this.signedIn ) throw new Error( 'Sign in before submitting a world proposal' );
		if ( ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
		const keyPair = await this.#keyPair();
		const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
		const fingerprintBytes = new Uint8Array( await crypto.subtle.digest( 'SHA-256', publicKey ) );
		const fingerprint = `sha256:${ Array.from( fingerprintBytes, ( byte ) => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' )}`;
		if ( fingerprint !== this.fingerprint ) throw new Error( 'Signed-in account key no longer matches this browser key' );
		const endpoint = new URL( gateway );
		const localGateway = endpoint.protocol === 'http:' && [ 'localhost', '127.0.0.1', '[::1]' ].includes( endpoint.hostname );
		if ( ( endpoint.protocol !== 'https:' && ! localGateway ) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ) throw new Error( 'World proposal gateway must use HTTPS (or loopback HTTP for development)' );
		const submission = await createWorldProposalSubmission( proposal, grant, keyPair );
		const response = await fetch( new URL( '/api/world/proposals', endpoint.origin ), {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( submission ),
			credentials: 'omit', cache: 'no-store', redirect: 'error',
		} );
		if ( ! response.ok ) {
			const detail = ( await response.text() ).trim().slice( 0, 240 );
			throw new Error( detail || `World proposal gateway returned HTTP ${ response.status}` );
		}
		return response.json();
	}

	async manageWorldPlayerIdentity( gateway, action, grant ) {
		if ( ! this.signedIn ) throw new Error( 'Sign in before managing registered world identities' );
		if ( ! globalThis.crypto?.subtle || ! globalThis.indexedDB ) throw new Error( 'Secure context, WebCrypto, and IndexedDB are required' );
		const keyPair = await this.#keyPair();
		const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
		const fingerprintBytes = new Uint8Array( await crypto.subtle.digest( 'SHA-256', publicKey ) );
		const fingerprint = `sha256:${ Array.from( fingerprintBytes, ( byte ) => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' ) }`;
		if ( fingerprint !== this.fingerprint ) throw new Error( 'Signed-in account key no longer matches this browser key' );
		const endpoint = new URL( gateway );
		if ( endpoint.protocol === 'wss:' ) endpoint.protocol = 'https:';
		if ( endpoint.protocol === 'ws:' ) endpoint.protocol = 'http:';
		const localGateway = endpoint.protocol === 'http:' && [ 'localhost', '127.0.0.1', '[::1]' ].includes( endpoint.hostname );
		if ( ( endpoint.protocol !== 'https:' && ! localGateway ) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ) throw new Error( 'World identity gateway must use HTTPS (or loopback HTTP for development)' );
		const submission = await createWorldPlayerIdentitySubmission( action, grant, keyPair );
		const response = await fetch( new URL( '/api/world/player-identities', endpoint.origin ), {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify( submission ),
			credentials: 'omit', cache: 'no-store', redirect: 'error',
		} );
		if ( ! response.ok ) {
			const detail = ( await response.text() ).trim().slice( 0, 240 );
			throw new Error( detail || `World identity gateway returned HTTP ${ response.status}` );
		}
		const result = await response.json();
		if ( result?.protocol !== WORLD_PLAYER_IDENTITY_PROTOCOL || result.action !== action.action || result.subject !== action.subject ) throw new Error( 'World identity gateway returned an invalid response' );
		return result;
	}

	async #request( path, { method = 'GET', body, authenticated = false, signal } = {} ) {
		const headers = new Headers();
		if ( body !== undefined ) headers.set( 'Content-Type', 'application/json' );
		if ( authenticated ) {
			if ( ! this.signedIn ) throw new Error( 'Account session expired; sign in again' );
			headers.set( 'Authorization', `Bearer ${ this.sessionToken}` );
		}
		const response = await fetch( `${ this.config.accountd }${ path}`, {
			method, headers, body: body === undefined ? undefined : JSON.stringify( body ),
			credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
		} );
		if ( ! response.ok ) {
			const detail = ( await response.text() ).trim().slice( 0, 240 );
			throw new Error( detail || `Account service returned HTTP ${ response.status}` );
		}
		if ( response.status === 204 ) return null;
		return response.json();
	}

	async #keyPair() {
		const db = await openKeyDatabase();
		try {
			const existing = await idbRequest( db, 'readonly', ( store ) => store.get( KEY_ID ) );
			if ( existing?.privateKey && existing?.publicKey ) {
				try {
					const probe = crypto.getRandomValues( new Uint8Array( 32 ) );
					const signature = await crypto.subtle.sign( { name: 'Ed25519' }, existing.privateKey, probe );
					if ( await crypto.subtle.verify( { name: 'Ed25519' }, existing.publicKey, signature, probe ) ) return existing;
				} catch { /* Replace an unreadable or mismatched local key; provider sign-in can recover its account binding. */ }
			}
			const pair = await crypto.subtle.generateKey( { name: 'Ed25519' }, false, [ 'sign', 'verify' ] );
			await idbRequest( db, 'readwrite', ( store ) => store.put( pair, KEY_ID ) );
			return pair;
		} finally { db.close(); }
	}

	async #deleteKeyPair() {
		const db = await openKeyDatabase();
		try { await idbRequest( db, 'readwrite', ( store ) => store.delete( KEY_ID ) ); }
		finally { db.close(); }
	}

	#clearSession() {
		clearTimeout( this.sessionTimer );
		this.sessionTimer = null;
		this.sessionToken = null;
		this.expiresAt = 0;
		this.fingerprint = '';
		this.error = '';
	}

	#changed() { this.onChange( this ); }
}

function waitForTelegramPopup( popup, state ) {
	let messageHandler;
	let closePoll;
	let timeout;
	let settle;
	let settled = false;
	const promise = new Promise( ( resolve, reject ) => {
		settle = ( callback, value ) => {
			if ( settled ) return;
			settled = true;
			window.removeEventListener( 'message', messageHandler );
			clearInterval( closePoll );
			clearTimeout( timeout );
			callback( value );
		};
		messageHandler = event => {
			if ( event.origin !== TELEGRAM_CALLBACK_ORIGIN || event.source !== popup ) return;
			const data = event.data;
			if ( ! data || typeof data !== 'object' || data.type !== 'elsemesh.telegram.oidc' || data.state !== state ) return;
			settle( resolve, data );
		};
		window.addEventListener( 'message', messageHandler );
		closePoll = setInterval( () => {
			if ( popup.closed ) settle( reject, new DOMException( 'Telegram sign-in was cancelled', 'AbortError' ) );
		}, 500 );
		timeout = setTimeout( () => settle( reject, new Error( 'Telegram sign-in timed out' ) ), 5 * 60 * 1000 );
	} );
	return {
		promise,
		cancel: () => settle?.( rejectSilently, null ),
	};
}

function rejectSilently() {}

function openKeyDatabase() {
	return new Promise( ( resolve, reject ) => {
		const request = indexedDB.open( DB_NAME, 1 );
		request.onupgradeneeded = () => request.result.createObjectStore( STORE_NAME );
		request.onsuccess = () => resolve( request.result );
		request.onerror = () => reject( request.error || new Error( 'Could not open local account-key storage' ) );
		request.onblocked = () => reject( new Error( 'Local account-key storage is blocked by another tab' ) );
	} );
}

function idbRequest( db, mode, operation ) {
	return new Promise( ( resolve, reject ) => {
		const transaction = db.transaction( STORE_NAME, mode );
		const request = operation( transaction.objectStore( STORE_NAME ) );
		request.onsuccess = () => resolve( request.result );
		request.onerror = () => reject( request.error || new Error( 'Local account-key storage failed' ) );
		transaction.onabort = () => reject( transaction.error || new Error( 'Local account-key storage transaction aborted' ) );
	} );
}

function requestGoogleCredential( clientId, nonce ) {
	return new Promise( ( resolve, reject ) => {
		let settled = false;
		const finish = ( callback, value ) => {
			if ( settled ) return;
			settled = true;
			dialog.close();
			dialog.remove();
			callback( value );
		};
		const dialog = document.createElement( 'dialog' );
		dialog.setAttribute( 'aria-labelledby', 'elsemesh-account-signin-title' );
		dialog.style.cssText = 'max-width:min(92vw,28rem);border:1px solid #38525a;border-radius:14px;padding:1.4rem;background:#102027;color:#edf5f5;font:16px/1.5 system-ui,sans-serif;box-shadow:0 18px 70px #0009';
		const title = document.createElement( 'h2' );
		title.id = 'elsemesh-account-signin-title';
		title.textContent = 'Sign in to ElseMesh';
		const description = document.createElement( 'p' );
		description.textContent = 'Google verifies your account. Your world identity stays in your browser.';
		const buttonHost = document.createElement( 'div' );
		const closeButton = document.createElement( 'button' );
		closeButton.type = 'button';
		closeButton.textContent = 'Cancel';
		closeButton.style.cssText = 'margin-top:1rem;padding:.5rem .8rem;font:inherit';
		closeButton.addEventListener( 'click', () => finish( reject, new DOMException( 'Sign-in cancelled', 'AbortError' ) ) );
		dialog.addEventListener( 'cancel', ( event ) => { event.preventDefault(); finish( reject, new DOMException( 'Sign-in cancelled', 'AbortError' ) ); } );
		dialog.append( title, description, buttonHost, closeButton );
		document.body.append( dialog );
		dialog.showModal();
		try {
			globalThis.google.accounts.id.initialize( {
				client_id: clientId,
				nonce,
				callback: ( response ) => finish( resolve, response?.credential || '' ),
			} );
			globalThis.google.accounts.id.renderButton( buttonHost, { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'continue_with' } );
		} catch ( error ) { finish( reject, error ); }
	} );
}

let googleScriptPromise;
function loadGoogleIdentity() {
	if ( globalThis.google?.accounts?.id ) return Promise.resolve();
	if ( googleScriptPromise ) return googleScriptPromise;
	googleScriptPromise = new Promise( ( resolve, reject ) => {
		const script = document.createElement( 'script' );
		script.src = GIS_URL;
		script.async = true;
		script.onload = () => globalThis.google?.accounts?.id ? resolve() : reject( new Error( 'Google sign-in library did not initialize' ) );
		script.onerror = () => reject( new Error( 'Could not load Google sign-in library' ) );
		document.head.append( script );
	} ).catch( ( error ) => { googleScriptPromise = null; throw error; } );
	return googleScriptPromise;
}

let facebookScriptPromise;
let facebookInitializedAppId = '';
function loadFacebookSDK( appId ) {
	if ( globalThis.FB?.login && facebookInitializedAppId === appId ) return Promise.resolve( true );
	if ( facebookScriptPromise ) return facebookScriptPromise;
	facebookScriptPromise = new Promise( ( resolve, reject ) => {
		const finish = ( callback, value ) => {
			if ( callback === resolve ) {
				try {
					globalThis.FB.init( { appId, version: 'v27.0', cookie: false, xfbml: false } );
					facebookInitializedAppId = appId;
				} catch ( error ) { facebookScriptPromise = null; reject( error ); return; }
			}
			callback( value );
		};
		const previous = globalThis.fbAsyncInit;
		globalThis.fbAsyncInit = () => {
			try { previous?.(); } catch {}
			if ( globalThis.FB?.login ) finish( resolve, true );
			else finish( reject, new Error( 'Facebook SDK did not initialize' ) );
		};
		if ( globalThis.FB?.login ) {
			finish( resolve, true );
			return;
		}
		const script = document.createElement( 'script' );
		script.src = FACEBOOK_SDK_URL;
		script.async = true;
		script.onerror = () => { facebookScriptPromise = null; finish( reject, new Error( 'Could not load Facebook SDK' ) ); };
		document.head.append( script );
	} ).catch( error => { facebookScriptPromise = null; throw error; } );
	return facebookScriptPromise;
}

function requestFacebookCredential() {
	return new Promise( ( resolve, reject ) => {
		globalThis.FB.login( response => {
			const token = response?.authResponse?.accessToken;
			if ( token ) resolve( token );
			else reject( new DOMException( 'Facebook sign-in was cancelled', 'AbortError' ) );
		}, { scope: 'public_profile', return_scopes: true } );
	} );
}

function encodeBase64URL( bytes ) {
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return btoa( binary ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}
