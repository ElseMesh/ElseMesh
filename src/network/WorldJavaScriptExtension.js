import extensionWorkerSource from './WorldJavaScriptExtensionWorker.js';

export const WORLD_JAVASCRIPT_EXTENSION_MAX_BYTES = 1024 * 1024;
export const WORLD_JAVASCRIPT_EXTENSION_MAX_MESSAGE_BYTES = 16 * 1024;
export const WORLD_JAVASCRIPT_EXTENSION_MAX_RUN_MS = 50;
export const WORLD_JAVASCRIPT_EXTENSION_MAX_STARTUP_MS = 10000;
const WORLD_JAVASCRIPT_EXTENSION_MAX_PENDING_CALLS = 32;
export const WORLD_JAVASCRIPT_EXTENSION_PROTOCOL = 'elsemesh.world-extension/1';
const WORLD_JAVASCRIPT_EXTENSION_SANDBOX_PROTOCOL = 'elsemesh.world-extension-sandbox/1';

const SANDBOX_DOCUMENT = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; style-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<script>
(() => {
	const protocol = '${WORLD_JAVASCRIPT_EXTENSION_SANDBOX_PROTOCOL}';
	let worker = null;
	let workerURL = null;
	const relay = ( type, data ) => parent.postMessage( { protocol, type, data }, '*' );
	addEventListener( 'securitypolicyviolation', ( event ) => relay( 'error', { message: 'sandbox CSP blocked ' + event.effectiveDirective + ' ' + event.blockedURI } ) );
	addEventListener( 'message', ( event ) => {
		if ( event.source !== parent || event.data?.protocol !== protocol ) return;
		if ( event.data.type === 'terminate' ) {
			worker?.terminate(); worker = null;
			if ( workerURL ) URL.revokeObjectURL( workerURL );
			workerURL = null;
			return;
		}
		if ( event.data.type !== 'send' || ! event.data.message ) return;
		try {
			if ( ! worker ) {
				if ( typeof event.data.workerSource !== 'string' ) throw new Error( 'sandbox worker source is missing' );
				workerURL = URL.createObjectURL( new Blob( [ event.data.workerSource ], { type: 'text/javascript' } ) );
				worker = new Worker( workerURL, { type: 'module' } );
				worker.onmessage = ( reply ) => {
					if ( reply.data?.type === 'ready' && workerURL ) { URL.revokeObjectURL( workerURL ); workerURL = null; }
					relay( 'message', reply.data );
				};
				worker.onerror = ( error ) => {
					if ( workerURL ) URL.revokeObjectURL( workerURL );
					workerURL = null;
						relay( 'error', { message: error.message || error.error?.message || error.error?.stack || 'sandbox worker error at ' + ( error.filename || 'unknown' ) + ':' + ( error.lineno || 0 ) + ':' + ( error.colno || 0 ) } );
				};
				worker.onmessageerror = () => relay( 'messageerror', {} );
			}
			worker.postMessage( event.data.message );
		} catch ( error ) {
			if ( workerURL ) URL.revokeObjectURL( workerURL );
			workerURL = null;
			relay( 'error', { message: String( error?.message || error ).slice( 0, 240 ) } );
		}
	} );
})();
</script>`;

function createSandboxedExtensionWorker() {
	if ( typeof document === 'undefined' || typeof window === 'undefined' ) throw new Error( 'World JavaScript extensions require a browser sandbox' );
	const host = document.body || document.documentElement;
	if ( ! host ) throw new Error( 'World JavaScript extension sandbox host is unavailable' );
	const frame = document.createElement( 'iframe' );
	frame.hidden = true;
	frame.setAttribute( 'sandbox', 'allow-scripts' );
	frame.setAttribute( 'aria-hidden', 'true' );
	frame.srcdoc = SANDBOX_DOCUMENT;
	let closed = false;
	let loaded = false;
	let sourceSent = false;
	const queuedMessages = [];
	const worker = { onmessage: null, onerror: null, onmessageerror: null };
	const send = message => {
		if ( closed ) return;
		if ( ! loaded ) { queuedMessages.push( message ); return; }
		const envelope = { protocol: WORLD_JAVASCRIPT_EXTENSION_SANDBOX_PROTOCOL, type: 'send', message };
		if ( ! sourceSent ) { envelope.workerSource = extensionWorkerSource; sourceSent = true; }
		frame.contentWindow.postMessage( envelope, '*' );
	};
	const receive = event => {
		if ( closed || event.source !== frame.contentWindow || event.data?.protocol !== WORLD_JAVASCRIPT_EXTENSION_SANDBOX_PROTOCOL ) return;
		if ( event.data.type === 'message' ) worker.onmessage?.( { data: event.data.data } );
		else if ( event.data.type === 'error' ) worker.onerror?.( { message: String( event.data.data?.message || 'sandbox worker error' ) } );
		else if ( event.data.type === 'messageerror' ) worker.onmessageerror?.( {} );
	};
	const loadedFrame = () => {
		loaded = true;
		for ( const message of queuedMessages.splice( 0 ) ) send( message );
	};
	window.addEventListener( 'message', receive );
	frame.addEventListener( 'load', loadedFrame, { once: true } );
	host.append( frame );
	return Object.assign( worker, {
		postMessage: send,
		terminate() {
			if ( closed ) return;
			closed = true;
			window.removeEventListener( 'message', receive );
			queuedMessages.length = 0;
			frame.contentWindow?.postMessage( { protocol: WORLD_JAVASCRIPT_EXTENSION_SANDBOX_PROTOCOL, type: 'terminate' }, '*' );
			frame.remove();
		},
	} );
}

function fail( message ) {
	throw new Error( `Invalid ElseMesh JavaScript extension: ${message}` );
}

function extensionMessageBytes( value, label ) {
	if ( ! value || typeof value !== 'object' || Array.isArray( value ) ) fail( `${label} must be a JSON object` );
	let json;
	try { json = JSON.stringify( value ); } catch { fail( `${label} must be JSON serializable` ); }
	if ( typeof json !== 'string' ) fail( `${label} must be JSON serializable` );
	const bytes = new TextEncoder().encode( json );
	if ( bytes.byteLength > WORLD_JAVASCRIPT_EXTENSION_MAX_MESSAGE_BYTES ) fail( `${label} exceeds the 16 KiB limit` );
	return bytes;
}

export function decodeWorldJavaScriptExtension( bytes ) {
	const source = typeof bytes === 'string' ? bytes : new TextDecoder( 'utf-8', { fatal: true } ).decode( bytes );
	const length = new TextEncoder().encode( source ).byteLength;
	if ( length < 1 || length > WORLD_JAVASCRIPT_EXTENSION_MAX_BYTES ) fail( 'module size must be between 1 byte and 1 MiB' );
	if ( /\bimport\b/.test( source ) ) fail( 'module must be self-contained and cannot import other code' );
	return source;
}

export function createWorldJavaScriptExtensionRuntime( { moduleBytes, timeoutMs = 50, startupTimeoutMs = 5000, workerFactory = createSandboxedExtensionWorker } = {} ) {
	const source = decodeWorldJavaScriptExtension( moduleBytes );
	if ( ! Number.isInteger( timeoutMs ) || timeoutMs < 1 || timeoutMs > WORLD_JAVASCRIPT_EXTENSION_MAX_RUN_MS ) fail( 'run timeout must be between 1 and 50 ms' );
	if ( ! Number.isInteger( startupTimeoutMs ) || startupTimeoutMs < 1 || startupTimeoutMs > WORLD_JAVASCRIPT_EXTENSION_MAX_STARTUP_MS ) fail( 'startup timeout must be between 1 and 10000 ms' );
	if ( typeof workerFactory !== 'function' ) fail( 'worker factory must be callable' );
	const worker = workerFactory();
	let requestID = 0;
	let pendingCalls = 0;
	let pending = null;
	const queue = [];
	let closed = false;
	let ready = false;
	let startupTimer = null;
	const close = reason => {
		if ( closed ) return;
		closed = true;
		clearTimeout( startupTimer );
		worker.terminate();
		if ( pending ) {
			clearTimeout( pending.timer );
			pending.reject( reason );
			pending = null;
		}
		for ( const request of queue.splice( 0 ) ) request.reject( reason );
		pendingCalls = 0;
	};
	const runNext = () => {
		if ( closed || ! ready || pending || queue.length === 0 ) return;
		const request = queue.shift();
		const id = ++ requestID;
		const timer = setTimeout( () => close( new Error( `JavaScript extension exceeded its ${timeoutMs} ms run limit` ) ), timeoutMs );
		pending = { ...request, id, timer };
		try { worker.postMessage( { protocol: WORLD_JAVASCRIPT_EXTENSION_PROTOCOL, type: 'run', id, event: request.event } ); }
		catch ( error ) { close( error ); }
	};
	worker.onmessage = ( { data } ) => {
		if ( data?.protocol !== WORLD_JAVASCRIPT_EXTENSION_PROTOCOL ) {
			close( new Error( 'JavaScript extension returned an unsupported message protocol' ) );
			return;
		}
		if ( data?.type === 'ready' ) {
			if ( data.error ) {
				close( new Error( `JavaScript extension could not start: ${String( data.error ).slice( 0, 240 )}` ) );
				return;
			}
			ready = true;
			clearTimeout( startupTimer );
			runNext();
			return;
		}
		if ( ! pending ) return;
		if ( data?.id !== pending.id ) {
			close( new Error( 'JavaScript extension returned a mismatched response ID' ) );
			return;
		}
		const request = pending;
		pending = null;
		clearTimeout( request.timer );
		pendingCalls --;
		if ( data.error ) request.reject( new Error( `JavaScript extension failed: ${String( data.error ).slice( 0, 240 )}` ) );
		else {
			try {
				extensionMessageBytes( data.result, 'extension result' );
				request.resolve( data.result );
			} catch ( error ) { request.reject( error ); }
		}
		runNext();
	};
	worker.onerror = event => close( new Error( `JavaScript extension worker failed: ${String( event.message || 'worker error' ).slice( 0, 200 )}` ) );
	worker.onmessageerror = () => close( new Error( 'JavaScript extension worker returned an invalid message' ) );
	startupTimer = setTimeout( () => close( new Error( `JavaScript extension exceeded its ${startupTimeoutMs} ms startup limit` ) ), startupTimeoutMs );
	try { worker.postMessage( { protocol: WORLD_JAVASCRIPT_EXTENSION_PROTOCOL, type: 'init', source } ); } catch ( error ) { close( error ); }
	return Object.freeze( {
		async run( event ) {
			if ( closed ) throw new Error( 'JavaScript extension runtime is closed' );
			const input = extensionMessageBytes( event, 'event input' );
			if ( pendingCalls >= WORLD_JAVASCRIPT_EXTENSION_MAX_PENDING_CALLS ) throw new Error( `JavaScript extension accepts at most ${WORLD_JAVASCRIPT_EXTENSION_MAX_PENDING_CALLS} pending calls` );
			const clonedEvent = JSON.parse( new TextDecoder().decode( input ) );
			return new Promise( ( resolve, reject ) => {
				pendingCalls ++;
				queue.push( { event: clonedEvent, resolve, reject } );
				runNext();
			} );
		},
		dispose() {
			close( new Error( 'JavaScript extension runtime was disposed' ) );
		},
	} );
}
