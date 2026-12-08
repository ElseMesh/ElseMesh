const CALLBACK_PATH = '/api/auth/telegram/callback';
const APP_ORIGIN = 'https://elsemesh.org';
const STATE_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;
const MAX_CODE_LENGTH = 4096;

export default {
	async fetch( request ) {
		const url = new URL( request.url );
		if ( url.origin !== APP_ORIGIN || url.pathname !== CALLBACK_PATH ) return new Response( 'Not found', { status: 404 } );
		if ( request.method !== 'GET' ) return new Response( 'Method not allowed', { status: 405, headers: { Allow: 'GET' } } );
		const state = singleQueryValue( url.searchParams, 'state' );
		const code = singleQueryValue( url.searchParams, 'code' );
		const error = singleQueryValue( url.searchParams, 'error' );
		if ( ! state || ! STATE_PATTERN.test( state ) || code !== null && ( ! code || code.length > MAX_CODE_LENGTH ) || error !== null && error.length > 128 || ( code === null ) === ( error === null ) ) {
			return new Response( 'Invalid Telegram login callback', { status: 400, headers: secureHeaders() } );
		}
		const nonce = crypto.randomUUID();
		const result = JSON.stringify( { type: 'elsemesh.telegram.oidc', state, ...( code !== null ? { code } : { error: 'access_denied' } ) } )
			.replace( /[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt( 0 ).toString( 16 ).padStart( 4, '0' )}` );
		const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Telegram sign-in</title><p>Returning to ElseMesh…</p><script nonce="${nonce}">(()=>{const result=${result};if(window.opener){window.opener.postMessage(result,${JSON.stringify(APP_ORIGIN)});window.close();}else{document.querySelector('p').textContent='Return to the ElseMesh tab to finish signing in.';}})();</script>`;
		return new Response( html, { status: 200, headers: secureHeaders( nonce ) } );
	},
};

function singleQueryValue( params, key ) {
	const values = params.getAll( key );
	return values.length === 1 ? values[ 0 ] : null;
}

function secureHeaders( nonce = '' ) {
	return {
		'Content-Type': 'text/html; charset=utf-8',
		'Cache-Control': 'no-store, max-age=0',
		'Pragma': 'no-cache',
		'Referrer-Policy': 'no-referrer',
		'X-Content-Type-Options': 'nosniff',
		'X-Frame-Options': 'DENY',
		'Cross-Origin-Resource-Policy': 'same-origin',
		'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'none'; img-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
	};
}
