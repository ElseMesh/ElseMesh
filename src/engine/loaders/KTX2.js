import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import {
	HalfFloatType,
	RGB_BPTC_SIGNED_Format,
	RGB_BPTC_UNSIGNED_Format,
	RGBA_BPTC_Format,
	RGBAFormat,
	SRGBColorSpace,
} from 'three';
import { WorkerPool } from 'three/addons/utils/WorkerPool.js';
import { GPU } from '../gpu/GPU.js';

const BASIS_TRANSCODER_PATH = `${ import.meta.env?.BASE_URL || '/' }basis/`;
const KTX2_IDENTIFIER = [ 0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a ];
const KTX2_DECODE_TIMEOUT_MS = 60_000;
const KTX2_WORKER_FAILED_MESSAGE = 'ELSEMESH_KTX2_WORKER_FAILED';
const KTX2_WORKER_TIMEOUT_MESSAGE = 'ELSEMESH_KTX2_WORKER_TIMEOUT';

let webGPUDecoder;
let webGPUDecoderSupportsBC = false;
let webGPUFallbackDecoder;
const disposedKTX2Loaders = new WeakSet();

function reportDiagnosticPhase( callback, phase ) {
	try { callback?.( phase ); } catch { /* Diagnostics must not interrupt texture decoding. */ }
}

class KTX2WorkerPool extends WorkerPool {
	constructor() {
		super( 1 );
		this.watchedWorkers = new WeakSet();
	}

	_initWorker( workerId ) {
		super._initWorker( workerId );
		const worker = this.workers[ workerId ];
		if ( ! worker || this.watchedWorkers.has( worker ) ) return;
		this.watchedWorkers.add( worker );
		const fail = () => this.failAll( KTX2_WORKER_FAILED_MESSAGE );
		worker.addEventListener( 'error', fail, { once: true } );
		worker.addEventListener( 'messageerror', fail, { once: true } );
	}

	failAll( message ) {
		const event = { data: { type: 'error', error: message, data: {} } };
		const workers = this.workers.slice();
		const pending = this.workersResolve.slice();
		const queued = this.queue.splice( 0 );
		this.workers = [];
		this.workersResolve = [];
		this.workerStatus = 0;
		for ( const worker of workers ) worker?.terminate();
		for ( const resolve of pending ) resolve?.( event );
		for ( const request of queued ) request.resolve( event );
	}
}

function createKTX2Loader() {
	const loader = new KTX2Loader();
	loader.workerPool = new KTX2WorkerPool();
	return loader.setTranscoderPath( BASIS_TRANSCODER_PATH ).setWorkerLimit( 1 );
}

function createLoader() {
	return createKTX2Loader();
}

function disposeKTX2Loader( loader ) {
	if ( ! loader || disposedKTX2Loaders.has( loader ) ) return;
	disposedKTX2Loaders.add( loader );
	loader.dispose();
	if ( webGPUDecoder === loader ) {
		webGPUDecoder = null;
		webGPUDecoderSupportsBC = false;
	}
	if ( webGPUFallbackDecoder === loader ) webGPUFallbackDecoder = null;
}

export function createWebGLKTX2Loader( renderer, { forceRGBA = false } = {} ) {
	const rgbaLoader = createLoader().detectSupport( { extensions: { has: () => false, get: () => null } } );
	if ( forceRGBA ) return rgbaLoader;
	const loader = createLoader().detectSupport( renderer );
	const parse = loader.parse.bind( loader );
	const dispose = loader.dispose.bind( loader );
	loader.parse = ( buffer, onLoad, onError ) => {
		const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array( buffer );
		if ( bytes.byteLength >= 80 && KTX2_IDENTIFIER.every( ( value, index ) => bytes[ index ] === value ) ) {
			const header = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
			const width = header.getUint32( 20, true ), height = header.getUint32( 24, true );
			// Three warns that Basis textures with mipmaps need block-aligned base
			// dimensions; a live WebGL provider path reported INVALID_VALUE during
			// compressed mip uploads. Decode unaligned images to RGBA, while aligned
			// textures keep the compressed GPU path.
			if ( width > 0 && height > 0 && ( width % 4 !== 0 || height % 4 !== 0 ) ) return rgbaLoader.parse( buffer, onLoad, onError );
		}
		return parse( buffer, onLoad, onError );
	};
	loader.dispose = () => {
		dispose();
		rgbaLoader.dispose();
	};
	return loader;
}

export function canUploadBCTexture( width, height ) {
	return width >= 4 && height >= 4 && width % 4 === 0 && height % 4 === 0;
}

export async function decodeKTX2( bytes, { forceRGBA = false, onDiagnosticPhase = null, timeoutMs = KTX2_DECODE_TIMEOUT_MS } = {} ) {
	const boundedDecode = promise => {
		let timer;
		const timeout = new Promise( ( _resolve, reject ) => {
			timer = setTimeout( () => {
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-worker-timeout' );
				const error = new Error( 'KTX2 decoder did not respond before the timeout' );
				error.code = 'KTX2_WORKER_TIMEOUT';
				reject( error );
			}, timeoutMs );
		} );
		return Promise.race( [ promise, timeout ] ).finally( () => clearTimeout( timer ) );
	};
	const parseWithWorker = async ( loader, input ) => {
		try {
			return await boundedDecode( new Promise( ( resolve, reject ) => {
				loader.parse( input, resolve, reject );
			} ) );
		} catch ( error ) {
			if ( error === KTX2_WORKER_FAILED_MESSAGE ) {
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-worker-error' );
				loader.workerPool.failAll( KTX2_WORKER_FAILED_MESSAGE );
				disposeKTX2Loader( loader );
				const failure = new Error( 'KTX2 decoder worker failed' );
				failure.code = 'KTX2_WORKER_FAILED';
				throw failure;
			}
			if ( error === KTX2_WORKER_TIMEOUT_MESSAGE ) {
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-worker-timeout' );
				disposeKTX2Loader( loader );
				const failure = new Error( 'KTX2 decoder worker timed out' );
				failure.code = 'KTX2_WORKER_TIMEOUT';
				throw failure;
			}
			if ( error?.code === 'KTX2_WORKER_TIMEOUT' ) {
				loader.workerPool.failAll( KTX2_WORKER_TIMEOUT_MESSAGE );
				disposeKTX2Loader( loader );
				throw error;
			}
			const failure = new Error( 'KTX2 decoder failed' );
			failure.code = 'KTX2_DECODE_FAILED';
			throw failure;
		}
	};
	if ( globalThis.__assetKTX2 ) return boundedDecode( globalThis.__assetKTX2( bytes, { forceRGBA } ) );

	const supportsBC = GPU.features.has( 'texture-compression-bc' ) && ! forceRGBA;
	if ( ! webGPUDecoder || webGPUDecoderSupportsBC !== supportsBC ) {

		webGPUDecoderSupportsBC = supportsBC;
		webGPUDecoder = createKTX2Loader().detectSupport( {
			// ElseMesh owns WebGPU texture uploads; request BC when the device can
			// sample it, and retain the loader's RGBA fallback for other adapters.
			isWebGPURenderer: true,
			hasFeature: feature => feature === 'texture-compression-bc' && supportsBC,
		} );

	}

	const data = bytes instanceof Uint8Array ? bytes : new Uint8Array( bytes );
	const sourceHeader = data.byteLength >= 80 ? new DataView( data.buffer, data.byteOffset, data.byteLength ) : null;
	const singleLevelDimensions = sourceHeader?.getUint32( 40, true ) === 1
		? { width: sourceHeader.getUint32( 20, true ), height: sourceHeader.getUint32( 24, true ) }
		: null;
	const start = data.byteOffset;
	const input = data.buffer.slice( start, start + data.byteLength );
	reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-worker-parse' );
	const decoder = webGPUDecoder;
	let texture = await parseWithWorker( decoder, input );
	reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-worker-ready' );
	try {
		const format = texture.format === RGBA_BPTC_Format
			? ( texture.colorSpace === SRGBColorSpace ? 'bc7-rgba-unorm-srgb' : 'bc7-rgba-unorm' )
			: texture.format === RGB_BPTC_UNSIGNED_Format ? 'bc6h-rgb-ufloat'
				: texture.format === RGB_BPTC_SIGNED_Format ? 'bc6h-rgb-float'
					: null;
		if ( format ) {
			// WebGPU requires BC texture dimensions and write extents to align to 4x4
			// blocks. Tiny or non-aligned images therefore use the RGBA path.
			if ( ! canUploadBCTexture( texture.image.width, texture.image.height ) ) {

				texture.dispose?.();
				webGPUFallbackDecoder ||= createLoader().detectSupport( { isWebGPURenderer: true, hasFeature: () => false } );
				const fallbackInput = data.buffer.slice( data.byteOffset, data.byteOffset + data.byteLength );
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-rgba-fallback' );
				texture = await parseWithWorker( webGPUFallbackDecoder, fallbackInput );
				reportDiagnosticPhase( onDiagnosticPhase, 'gltf-ktx2-fallback-ready' );

			} else {

				const mipmaps = [];
				for ( let index = 0; index < texture.mipmaps.length; index ++ ) {

					const mip = texture.mipmaps[ index ];
					if ( ! canUploadBCTexture( mip.width, mip.height ) ) break;

					const mipData = mip.data instanceof Uint8Array ? mip.data : new Uint8Array( mip.data );
					const expected = Math.ceil( mip.width / 4 ) * Math.ceil( mip.height / 4 ) * 16;
					if ( mipData.byteLength !== expected ) throw new Error( `KTX2 ${format} mip ${ index } has ${ mipData.byteLength } bytes; expected ${ expected }` );
					mipmaps.push( { data: mipData, width: mip.width, height: mip.height } );

				}
				if ( ! mipmaps.length ) throw new Error( 'KTX2 decoder returned no BC7 mip levels' );
				return { format, mipmaps, width: mipmaps[ 0 ].width, height: mipmaps[ 0 ].height };

			}

		}

		const mip = texture.mipmaps?.[ 0 ];
		const image = mip || texture.image;
		if ( ! image?.data || ! Number.isSafeInteger( image.width ) || ! Number.isSafeInteger( image.height ) )
			throw new Error( 'KTX2 decoder returned no base-level image data' );
		let width = image.width, height = image.height;
		if ( texture.format === RGBAFormat && texture.type === HalfFloatType ) {
			const source = image.data;
			const buffer = source instanceof ArrayBuffer ? source : source.buffer;
			const byteOffset = source instanceof ArrayBuffer ? 0 : source.byteOffset;
			const byteLength = source.byteLength;
			const halfPixels = new Uint16Array( buffer, byteOffset, byteLength / 2 );
			if ( halfPixels.byteLength !== width * height * 8 && singleLevelDimensions && halfPixels.byteLength === singleLevelDimensions.width * singleLevelDimensions.height * 8 ) {
				width = singleLevelDimensions.width;
				height = singleLevelDimensions.height;
			}
			if ( halfPixels.byteLength !== width * height * 8 ) throw new Error( `KTX2 decoder returned an unexpected RGBA16F byte size (${halfPixels.byteLength} bytes)` );
			return { data: halfPixels, width, height, format: 'rgba16float' };
		}
		const pixels = image.data instanceof Uint8Array ? image.data : new Uint8Array( image.data );
		if ( pixels.byteLength !== width * height * 4 && singleLevelDimensions && pixels.byteLength === singleLevelDimensions.width * singleLevelDimensions.height * 4 ) {
			width = singleLevelDimensions.width;
			height = singleLevelDimensions.height;
		}
		if ( pixels.byteLength !== width * height * 4 )
			throw new Error( `KTX2 decoder returned an unexpected base-level pixel size (${pixels.byteLength} bytes for ${width}x${height})` );
		return { data: pixels, width, height };
	} finally {
		texture.dispose?.();
	}
}
