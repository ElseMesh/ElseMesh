import { WorldConnector, worldLinkFromLocation } from '../src/network/WorldConnector.js';
import { createPeerAssetProofMessage, createWorldVisitorProofMessage } from '../src/network/AccountClient.js';
import { PLAYER_PRESENCE_PROTOCOL } from '../src/network/PlayerPresence.js';

const result = document.querySelector( '#result' );
const params = new URLSearchParams( location.search );
const assetId = params.get( 'assetId' ) || '';
const expectedBytes = Number( params.get( 'expectedBytes' ) );
const expectedCachePeerId = params.get( 'cachePeerId' ) || '';
const tamperPeerAsset = params.get( 'tamperPeerAsset' ) === '1';
const failPeerTransport = params.get( 'failPeerTransport' ) === '1';
const failPeerICE = params.get( 'failPeerICE' ) === '1';
const closePeerAfterConnected = params.get( 'closePeerAfterConnected' ) === '1';
const visitorUpload = params.get( 'visitorUpload' ) === '1';
let tamperedPeerChunks = 0;
let peerCloseTriggered = false;
let peerConnectionStateBeforeForcedClose = '';
let peerConnectionStateAfterForcedClose = '';
let peerICEFailureTriggered = false;
let peerConnectionStateBeforeForcedICEFailure = '';
let peerConnectionStateAfterForcedICEFailure = '';
let peerFailureArmed = false;
let presenceActive = false;

function encodeBase64URL( bytes ) {
	let binary = '';
	for ( const byte of bytes ) binary += String.fromCharCode( byte );
	return btoa( binary ).replace( /\+/g, '-' ).replace( /\//g, '_' ).replace( /=+$/, '' );
}

function hex( bytes ) {
	return [ ...bytes ].map( byte => byte.toString( 16 ).padStart( 2, '0' ) ).join( '' );
}

function finish( status, value ) {
	result.dataset.status = status;
	result.textContent = JSON.stringify( value );
}

let stage = 'validate browser key and invite';
try {
	if ( ! /^sha256:[0-9a-f]{64}$/.test( assetId ) || ! Number.isSafeInteger( expectedBytes ) || expectedBytes <= 0 ) throw new Error( 'Test page asset parameters are invalid' );
	if ( tamperPeerAsset ) {
		const nativePeerConnection = globalThis.RTCPeerConnection;
		globalThis.RTCPeerConnection = class extends nativePeerConnection {
			createDataChannel( ...args ) {
				const channel = super.createDataChannel( ...args );
				return new Proxy( channel, {
					get( target, property ) {
						if ( property === 'addEventListener' ) return ( type, listener, options ) => {
							if ( type !== 'message' ) return target.addEventListener( type, listener, options );
							const wrapped = event => {
								if ( tamperedPeerChunks === 0 && typeof event.data === 'string' ) {
									try {
										const response = JSON.parse( event.data );
										if ( response.type === 'asset.chunk' && typeof response.chunk === 'string' && response.chunk.length > 0 ) {
											response.chunk = `${response.chunk[ 0 ] === 'A' ? 'B' : 'A'}${response.chunk.slice( 1 )}`;
											tamperedPeerChunks ++;
											listener.call( target, new MessageEvent( 'message', { data: JSON.stringify( response ) } ) );
											return;
										}
									} catch {}
								}
								listener.call( target, event );
							};
							return target.addEventListener( type, wrapped, options );
						};
						const value = Reflect.get( target, property, target );
						return typeof value === 'function' ? value.bind( target ) : value;
					},
				} );
			}
		};
	}
	if ( failPeerTransport ) {
		const nativePeerConnection = globalThis.RTCPeerConnection;
		globalThis.RTCPeerConnection = class extends nativePeerConnection {
			async setRemoteDescription() {
				throw new DOMException( 'Injected cache-peer WebRTC negotiation failure', 'OperationError' );
			}
		};
	}
	if ( failPeerICE ) {
		const nativePeerConnection = globalThis.RTCPeerConnection;
		globalThis.RTCPeerConnection = class extends nativePeerConnection {
			get connectionState() { return this.injectedICEFailure ? 'failed' : super.connectionState; }
			async setRemoteDescription( ...args ) {
				const result = await super.setRemoteDescription( ...args );
				peerConnectionStateBeforeForcedICEFailure = super.connectionState;
				this.injectedICEFailure = true;
				peerICEFailureTriggered = true;
				this.dispatchEvent( new Event( 'connectionstatechange' ) );
				peerConnectionStateAfterForcedICEFailure = this.connectionState;
				return result;
			}
		};
	}
	if ( closePeerAfterConnected ) {
		const nativePeerConnection = globalThis.RTCPeerConnection;
		globalThis.RTCPeerConnection = class extends nativePeerConnection {
			createDataChannel( ...args ) {
				const channel = super.createDataChannel( ...args );
				if ( ! peerFailureArmed ) return channel;
				channel.addEventListener( 'open', () => {
					const injectFailure = () => {
						if ( channel.readyState === 'open' && super.connectionState === 'connected' ) {
							peerConnectionStateBeforeForcedClose = super.connectionState;
							peerCloseTriggered = true;
							this.close();
							peerConnectionStateAfterForcedClose = super.connectionState;
						} else if ( super.connectionState !== 'closed' && super.connectionState !== 'failed' ) setTimeout( injectFailure, 5 );
					};
					setTimeout( injectFailure, 0 );
				}, { once: true } );
				return channel;
			}
		};
	}
	const keyPair = await crypto.subtle.generateKey( { name: 'Ed25519' }, true, [ 'sign', 'verify' ] );
	const publicKey = new Uint8Array( await crypto.subtle.exportKey( 'raw', keyPair.publicKey ) );
	const fingerprint = `sha256:${hex( new Uint8Array( await crypto.subtle.digest( 'SHA-256', publicKey ) ) )}`;
	const visitorIdentity = {
		async getWorldVisitorKeyFingerprint() { return fingerprint; },
		async createWorldVisitorProof( worldId, challenge ) {
			const signature = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createWorldVisitorProofMessage( worldId, challenge ) ) );
			return { visitorChallengeId: challenge.visitorChallengeId, visitorPublicKey: encodeBase64URL( publicKey ), visitorProof: encodeBase64URL( signature ) };
		},
		async createPeerAssetProof( worldId, grant, challenge ) {
			const signature = new Uint8Array( await crypto.subtle.sign( { name: 'Ed25519' }, keyPair.privateKey, createPeerAssetProofMessage( worldId, grant, challenge ) ) );
			return { peerAssetChallengeId: challenge.peerAssetChallengeId, visitorPublicKey: encodeBase64URL( publicKey ), visitorProof: encodeBase64URL( signature ) };
		},
	};
	const connector = new WorldConnector( {
		...worldLinkFromLocation(), visitorIdentity, visitorCacheUploadEnabled: visitorUpload,
		requestLocalNetworkAccess: async () => null,
	} );
	try {
		stage = 'fetch admitted world manifest';
		const manifest = await connector.getManifest();
		if ( ! manifest.assets.some( asset => asset.id === assetId && asset.bytes === expectedBytes ) ) throw new Error( 'Owner manifest does not declare the expected asset' );
		stage = 'join presence and receive worldd asset selection';
		await connector.updatePresence( {
			protocol: PLAYER_PRESENCE_PROTOCOL, sequence: 1, position: [ 0, 1.38, 8 ], yaw: 0, pitch: 0,
			moving: false, mode: 'walk', avatarProfileId: 'elsemesh.avatar.stock-male/1',
			appearance: { style: 'male', shirt: '#7194aa', trousers: '#27313d', skin: '#c68c67', hair: '#33251c' },
		}, { spawnCandidates: [ [ 0, 1.38, 8 ], [ 0.6, 1.38, 8 ], [ -0.6, 1.38, 8 ] ] } );
		presenceActive = true;
		if ( ! connector.assetSelection?.assets.some( asset => asset.assetId === assetId ) ) throw new Error( 'worldd did not select the test asset for the visitor' );
		stage = 'ask worldd for authorized cache candidates';
		const candidates = await connector.getPeerAssetCandidates( [ assetId ] );
		stage = 'download asset through candidate cache peer';
		peerFailureArmed = closePeerAfterConnected;
		const bytes = await connector.getAsset( assetId );
		if ( visitorUpload ) {
			stage = 'seed verified asset into the authorized cache peer';
			const deadline = Date.now() + 15000;
			while ( ! connector.completedVisitorCacheUploads.has( assetId ) && Date.now() < deadline ) await new Promise( resolve => setTimeout( resolve, 50 ) );
			if ( ! connector.completedVisitorCacheUploads.has( assetId ) ) throw new Error( `browser did not complete its authorized visitor cache upload: ${JSON.stringify( { enabled: connector.visitorCacheUploadEnabled, uploads: [ ...connector.assetUploads.keys() ], pending: [ ...connector.pendingVisitorCacheUploads.keys() ], lastError: connector.visitorCacheUploadLastError, diagnostics: connector.getConnectionDiagnostics() } )}` );
		}
		const diagnostics = connector.getConnectionDiagnostics();
		const report = {
			worldId: connector.worldId,
			provider: connector.nodeId,
			expectedCachePeerId,
			candidates,
			assetBytes: bytes.byteLength,
			cdnBytes: diagnostics.transfers.payloadBytes.cdn || 0,
			peerBytes: diagnostics.transfers.payloadBytes.peer || 0,
			worlddBytes: diagnostics.transfers.payloadBytes.worldd,
			cdnFailures: diagnostics.transfers.failures.cdn || 0,
			peerFailures: diagnostics.transfers.failures.peer || 0,
			webRTC: diagnostics.webRTC,
			peerCloseTriggered,
			peerConnectionStateBeforeForcedClose,
			peerConnectionStateAfterForcedClose,
			peerICEFailureTriggered,
			peerConnectionStateBeforeForcedICEFailure,
			peerConnectionStateAfterForcedICEFailure,
			peerEvents: diagnostics.events.filter( event => event.type === 'transfer-failed' && event.source === 'peer' ),
			tamperedPeerChunks,
			visitorUploadStored: connector.completedVisitorCacheUploads.has( assetId ),
			selectedTransport: diagnostics.selected?.transport,
		};
		if ( report.assetBytes !== expectedBytes ) throw new Error( 'Browser received an incomplete asset' );
		finish( 'passed', report );
	} finally {
		if ( presenceActive ) {
			try { await connector.leavePresence(); } catch {}
		}
		connector.close();
	}
} catch ( error ) {
	finish( 'failed', { stage, error: error?.stack || String( error ) } );
}
