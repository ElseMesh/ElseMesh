// Optional deployment settings. Provider client IDs are supplied by the
// selected world's accountd through its public, credential-free config route.
globalThis.ELSEMESH_CONFIG = Object.freeze( {
	worldResolver: 'https://elsemesh-world-resolver.rebroad.workers.dev', // HTTPS bootstrap lookup for ThruHold IDs and ZeroTier node IDs; world traffic stays on provider gateways
} );
