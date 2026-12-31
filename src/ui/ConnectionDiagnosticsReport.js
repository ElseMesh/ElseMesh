export function createConnectionDiagnosticsReport( connectionReport, loader ) {
	return {
		...( connectionReport || {} ),
		connectionDiagnosticsAvailable: Boolean( connectionReport ),
		loader,
	};
}
