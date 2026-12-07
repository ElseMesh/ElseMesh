// Optional deployment settings. Keep empty to leave account sign-in disabled.
// Google client IDs are public identifiers; never put a client secret here.
globalThis.ELSEMESH_CONFIG = Object.freeze( {
	accountd: '', // HTTPS URL of the accountd reverse proxy, e.g. https://accounts.example.org
	worldResolver: 'https://elsemesh-world-resolver.rebroad.workers.dev', // HTTPS bootstrap lookup for ThruHold IDs and ZeroTier node IDs; world traffic stays on provider gateways
	googleClientId: '1089585481027-6n7vumlpjc4f1ahkkvrplno6if7jvojo.apps.googleusercontent.com', // OAuth web client ID for this site's exact origin
} );
