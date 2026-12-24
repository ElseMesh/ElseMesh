const SAFE_REASONS = new Set( [ 'DIRECT_DATA_CHANNEL_REQUIRED', 'ICE_FAILED', 'WEBRTC_UNSUPPORTED', 'PUBLIC_PATH_UNAVAILABLE' ] );

export function connectionHelpForError( error, connector ) {
	const zeroTierNetworkId = connector?.zeroTierNetworkId || '';
	const privateGatewayAvailable = !! connector?.zeroTierGateway;
	const directPathFailed = error?.code === 'DIRECT_WORLD_PATH_UNAVAILABLE';
	const publicPathFailedWithPrivateRoute = error?.code === 'WORLD_PUBLIC_PATH_UNAVAILABLE' && privateGatewayAvailable;
	if ( ! ( directPathFailed || publicPathFailedWithPrivateRoute ) || ! /^[0-9a-f]{16}$/.test( zeroTierNetworkId ) ) return null;
	return {
		zeroTierNetworkId,
		reason: SAFE_REASONS.has( error.reason ) ? error.reason : '',
		privateGatewayAvailable,
		localNetworkAccessState: connector.localNetworkAccessState || '',
	};
}
