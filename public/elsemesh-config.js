// Optional deployment settings. Account sign-in also requires the connected
// world host to enable accountd and provide a secure gateway.
// Google client IDs are public identifiers; never put a client secret here.
globalThis.ELSEMESH_CONFIG = Object.freeze( {
	accountd: '', // Optional HTTPS accountd override; otherwise the connected world's secure gateway is used
	worldResolver: 'https://elsemesh-world-resolver.rebroad.workers.dev', // HTTPS bootstrap lookup for ThruHold IDs and ZeroTier node IDs; world traffic stays on provider gateways
	googleClientId: '1089585481027-6n7vumlpjc4f1ahkkvrplno6if7jvojo.apps.googleusercontent.com', // OAuth web client ID for this site's exact origin
	facebookAppId: '1813160333278789', // Public Meta app ID; Facebook sign-in is limited to app roles while Meta keeps the app in Development
	telegramClientId: '', // Public Telegram Login bot client ID; enable after BotFather registers the callback URI
} );
