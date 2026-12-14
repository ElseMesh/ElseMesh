const status = document.querySelector( '#status' );
const output = document.querySelector( '#report' );
const copy = document.querySelector( '#copy' );
const report = {
	url: location.href,
	secureContext: window.isSecureContext,
	userAgent: navigator.userAgent,
	gpuPropertyPresent: 'gpu' in navigator,
};
let stage = 'secure-context';
const fail = ( stage, error ) => {
	report.failure = { stage, name: error?.name ?? 'Error', message: error?.message ?? String( error ) };
	status.dataset.result = 'fail';
	status.textContent = `WebGPU check failed at ${stage}: ${report.failure.name}: ${report.failure.message}`;
};
try {
	if ( ! window.isSecureContext ) throw Object.assign( new Error( 'WebGPU requires a secure context (HTTPS or localhost).' ), { name: 'InsecureContextError' } );
	stage = 'navigator.gpu';
	if ( ! navigator.gpu ) throw Object.assign( new Error( 'navigator.gpu is unavailable in this page.' ), { name: 'WebGPUUnavailableError' } );
	stage = 'requestAdapter';
	const adapter = await navigator.gpu.requestAdapter( { powerPreference: 'high-performance' } );
	if ( ! adapter ) throw Object.assign( new Error( 'requestAdapter() returned null.' ), { name: 'NullAdapterError' } );
	report.adapter = {
		info: adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description } : 'AdapterInfo unavailable',
		features: [ ...adapter.features ].sort(),
		limits: { maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
	};
	stage = 'requestDevice';
	const device = await adapter.requestDevice();
	device.addEventListener( 'uncapturederror', ( event ) => {
		report.uncapturedError = { name: event.error.name, message: event.error.message };
		output.textContent = JSON.stringify( report, null, 2 );
	} );
	stage = 'createBuffer';
	const buffer = device.createBuffer( { size: 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST } );
	buffer.destroy();
	device.destroy();
	report.deviceRequest = 'passed';
	report.bufferCreation = 'passed (256-byte storage buffer)';
	status.dataset.result = 'pass';
	status.textContent = 'WebGPU adapter, device, and buffer creation all passed.';
} catch ( error ) {
	fail( stage, error );
}
output.textContent = JSON.stringify( report, null, 2 );
copy.disabled = false;
copy.addEventListener( 'click', async () => {
	await navigator.clipboard.writeText( output.textContent );
	copy.textContent = 'Copied';
} );
