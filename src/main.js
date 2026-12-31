import './core/BenchSeed.js';
import { App } from './App.js';
import { UI } from './ui/UI.js';
import { AppUI, addPeerAssetSharingControls } from './ui/AppUI.js';
import { defaultHomeWorldURL } from './network/WorldLauncher.js';
import { createWorldInviteRetryURL, worldLinkFromLocation, WORLD_INVITE_HISTORY_STATE_KEY } from './network/WorldConnector.js';
import { AccountClient, accountConfiguration } from './network/AccountClient.js';
import { connectionHelpForError } from './network/ConnectionHelp.js';
import { loadWorldProviders } from 'virtual:elsemesh-world-providers';

const ASSET_RETRY_PARAM = '__elsemesh_asset_retry';

function retryStaleDynamicImport( error ) {
	if ( ! /failed to fetch dynamically imported module|importing a module script failed/i.test( error?.message || '' ) ) return false;
	const url = new URL( location.href );
	if ( url.searchParams.has( ASSET_RETRY_PARAM ) ) return false;
	url.searchParams.set( ASSET_RETRY_PARAM, Date.now().toString( 36 ) );
	location.replace( url.href );
	return true;
}

function clearAssetRetryParam() {
	const url = new URL( location.href );
	if ( ! url.searchParams.has( ASSET_RETRY_PARAM ) ) return;
	url.searchParams.delete( ASSET_RETRY_PARAM );
	history.replaceState( history.state, '', url.href );
}

function promptAccountSignIn( account ) {
	return new Promise( resolve => {
		const dialog = document.createElement( 'dialog' );
		dialog.setAttribute( 'aria-labelledby', 'elsemesh-invite-auth-title' );
		const title = document.createElement( 'h2' );
		title.id = 'elsemesh-invite-auth-title';
		title.textContent = 'Sign in to this world';
		const message = document.createElement( 'p' );
		message.textContent = 'This invite is for a registered player. Sign in with an identity the world owner has registered. The provider verifies your account; ElseMesh does not receive your password.';
		const status = document.createElement( 'p' );
		status.setAttribute( 'role', 'status' );
		const choices = [
			[ account.config.googleClientId, 'Google', () => account.signIn() ],
			[ account.config.facebookAppId, 'Facebook', () => account.signInWithFacebook() ],
			[ account.config.telegramClientId, 'Telegram', () => account.signInWithTelegram() ],
		].filter( choice => choice[ 0 ] );
		const finish = result => {
			dialog.close();
			dialog.remove();
			resolve( result );
		};
		for ( const [ , label, signIn ] of choices ) {
			const button = document.createElement( 'button' );
			button.type = 'button';
			button.textContent = `Continue with ${ label }`;
			button.addEventListener( 'click', async () => {
				button.disabled = true;
				status.textContent = `Waiting for ${ label }…`;
				try {
					await signIn();
					finish( account.signedIn );
				} catch ( error ) {
					button.disabled = false;
					status.textContent = error?.message || String( error );
				}
			} );
			dialog.append( button );
		}
		if ( choices.length === 0 ) {
			message.textContent = 'This world requires a registered account identity, but its account service or provider configuration is unavailable.';
		}
		const cancel = document.createElement( 'button' );
		cancel.type = 'button';
		cancel.textContent = 'Cancel';
		cancel.addEventListener( 'click', () => finish( false ) );
		dialog.addEventListener( 'cancel', event => { event.preventDefault(); finish( false ); } );
		dialog.prepend( title, message );
		dialog.append( status, cancel );
		document.body.append( dialog );
		dialog.showModal();
	} );
}

// Public deployments can opt into account sign-in without exposing secrets or
// requiring a build change. A missing file leaves the guest experience intact.
try {
	await import( /* @vite-ignore */ new URL( 'elsemesh-config.js', document.baseURI ).href );
} catch ( error ) {
	console.warn( 'Optional ElseMesh account configuration is unavailable:', error.message );
}

const startupWorldLink = worldLinkFromLocation();
if ( new URLSearchParams( location.search ).has( 'aiPortals' ) || new URLSearchParams( location.search ).has( 'aiPortal' ) ) {
	await ( await import( './compat/AIPortals.js' ) ).launchAIPortals();
} else {
	const homeWorldURL = startupWorldLink ? '' : defaultHomeWorldURL();
	if ( homeWorldURL ) location.replace( homeWorldURL );
	else {

// ?bench runs in background tabs too (automation): rAF does not fire in a hidden page
if ( /[?&]bench\b/.test( location.search ) ) {

	const raf = window.requestAnimationFrame.bind( window ), caf = window.cancelAnimationFrame.bind( window );
	window.requestAnimationFrame = ( cb ) => document.visibilityState === 'hidden' ? setTimeout( () => cb( performance.now() ), 16 ) : raf( cb );
	window.cancelAnimationFrame = ( id ) => ( clearTimeout( id ), caf( id ) );

}

}

const ui = new UI();
const accountConfig = accountConfiguration();
const accountClient = new AccountClient( accountConfig );
accountClient.promptSignIn = () => promptAccountSignIn( accountClient );
const inviteLink = startupWorldLink;
if ( inviteLink?.inviteTicket ) {
	const cleanURL = new URL( location.href );
	cleanURL.searchParams.delete( 'invite' );
	cleanURL.hash = '';
	const existingState = history.state && typeof history.state === 'object' ? history.state : {};
	history.replaceState( { ...existingState, [ WORLD_INVITE_HISTORY_STATE_KEY ]: inviteLink.inviteTicket.ticketCode }, '', cleanURL.href );
	ui.setConnectionRetryHandler( () => {
		location.replace( createWorldInviteRetryURL( { pageURL: location.href, ticketCode: inviteLink.inviteTicket.ticketCode } ) );
	} );
}
const app = new App( {
	loadDefaultWorldPackage: async () => ( await import( 'virtual:elsemesh-default-world' ) ).defaultWorldPackage,
	loadWorldProviders,
	accountClient,
	initialWorldLink: inviteLink,
} );
app.hud = ui;
window.__ui = ui;
// Keep load diagnostics available even if a retry or portal navigation no
// longer has the original invite link in its URL. The report is redacted and
// the active connector decides whether a report is available.
ui.setConnectionDiagnosticsProvider( () => app.worldConnector?.getConnectionDiagnostics?.() || null );

function reportConnection() {
	if ( ! globalThis.crypto?.randomUUID || ! navigator.sendBeacon ) return;
	const querySettings = {};
	for ( const key of [ 'renderer', 'quality', 'scale', 'noAudio', 'noCaustics', 'oldClouds', 'bench' ] ) {
		if ( app.qs.has( key ) ) querySettings[ key ] = key === 'scale' || key === 'renderer' ? app.qs.get( key ) : true;
	}
	const settings = {
		renderer: app.backend,
		fallbackReason: app.engine?.fallbackReason || null,
		platform: app.isLinuxDesktop ? 'linux-desktop' : 'other',
		graphicsPriority: app.graphicsPriority,
		renderScale: app.settings.renderScale,
		autoScale: app.autoScale,
		antiAliasing: app.post?.aaMode || null,
		shadows: app.shadows?.enabled ?? null,
		refractionScale: app.refraction?.scale ?? null,
		world: app.worldState?.worldId || null,
		query: querySettings,
		viewport: { width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio },
	};
	const body = JSON.stringify( { type: 'game-ready', connectionId: crypto.randomUUID(), settings } );
	navigator.sendBeacon( '/__elsemesh/connection', new Blob( [ body ], { type: 'application/json' } ) );
}

app.init( ( p, text, until ) => ui.setLoading( p, text, until ) ).then( async () => {

	clearAssetRetryParam();
	reportConnection();
	if ( app.backend === 'webgl' && ! app.hostedPackageWorld ) addPeerAssetSharingControls( app, ui );
	if ( app.backend !== 'webgl' && ! app.hostedPackageWorld ) app.ui = new AppUI( app, ui );
	ui.setLoading( 1, 'Ready' );
	await ui.hideLoader();
	// frame-time benchmark and reference shots (see core/Bench.js): it drives the frames itself
	if ( app.qs.has( 'bench' ) ) {

		window.__bench = new ( await import( './core/Bench.js' ) ).Bench( app );
		if ( app.qs.has( 'auto' ) ) window.__job = window.__bench.auto( app.qs.get( 'auto' ), { runs: Number( app.qs.get( 'runs' ) ) || 1 } );
		// ?bench&shots=view1,view2[&tag=name][&dt=seconds][&seq=n&every=frames][&collector=<URL>]: reference shots of the named views only; collector is the HTTP(S) endpoint printed by the capture collector after it binds an available port (core/DebugViews.js; dt > 0: the clock runs, e.g. for the eased lens flare)
		// &wdbg=N: the water shader's debug view (WaterMaterial debugMode) in the shots
		if ( app.qs.has( 'wdbg' ) && app.waterMaterial ) app.waterMaterial.debugMode.value = Number( app.qs.get( 'wdbg' ) );
		if ( app.qs.has( 'shots' ) ) window.__job = window.__bench.shots( app.qs.get( 'shots' ).split( ',' ), { tag: app.qs.get( 'tag' ) || 'shot', dt: Number( app.qs.get( 'dt' ) ) || 0, seq: Number( app.qs.get( 'seq' ) ) || 1, every: Number( app.qs.get( 'every' ) ) || 1 } );

	} else app.start();
	ui.showStartOverlay( () => {

		if ( app.webglFallback ) app.webglFallback.requestLock();
		else app.input.requestLock();
		if ( app.audio ) app.audio.resume();

	} );

} ).catch( ( e ) => {

	app.disposePendingWorldPresence?.();
	console.error( e );
	if ( retryStaleDynamicImport( e ) ) return;
	const connectionHelp = connectionHelpForError( e, app.worldConnector );
	const message = connectionHelp
		? 'A connection to this world could not be established.'
		: e?.code === 'WORLD_INVITE_REQUIRED'
			? 'This world requires an invite or portal to enter.'
			: 'Something went wrong: ' + e.message;
	ui.setLoadingError( message, connectionHelp );

} );

}
