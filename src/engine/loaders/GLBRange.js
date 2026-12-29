import { assembleKTX2LevelFromRanges, planKTX2LevelRanges } from './KTX2Level.js';
import { fetchKTX2Level, fetchKTX2LevelsFromIndex } from './KTX2Range.js';

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const KTX2_HEADER_BYTES = 80;
const KTX2_LEVEL_INDEX_BYTES = 24;
const MAX_KTX2_LEVELS = 32;
const EXTERNAL_TEXTURE_ID = /^(?:sha256:[0-9a-f]{64}|source:[A-Za-z0-9_-]{1,2040})$/;

function textureAssetETag( assetId ) {
	return assetId.startsWith( 'source:' ) ? `"${assetId}"` : `"sha256-${assetId.slice( 7 )}"`;
}
const MAX_RANGES_PER_REQUEST = 64;

function align4( value ) { return ( value + 3 ) & ~3; }

async function requestRanges( connector, assetId, ranges, metadata, signal, diagnosticWork ) {
	const result = [];
	for ( let offset = 0; offset < ranges.length; offset += MAX_RANGES_PER_REQUEST ) {
		const batch = ranges.slice( offset, offset + MAX_RANGES_PER_REQUEST );
		result.push( ...await connector.getAssetRanges( assetId, batch, { ...metadata, signal, diagnosticWork } ) );
	}
	return result;
}

function bytesForRange( ranges, start, end ) {
	const bytes = new Uint8Array( end - start + 1 );
	let cursor = start;
	while ( cursor <= end ) {
		const range = ranges.find( item => item.start <= cursor && item.end >= cursor );
		if ( ! range ) throw new Error( 'Ranged GLB response omitted requested bytes' );
		const copyEnd = Math.min( end, range.end );
		bytes.set( range.bytes.subarray( cursor - range.start, copyEnd - range.start + 1 ), cursor - start );
		cursor = copyEnd + 1;
	}
	return bytes;
}

function buildGLB( json, geometry, images ) {
	const binLength = images.reduce( ( length, image ) => {
		const offset = align4( length );
		image.view.byteOffset = offset;
		image.view.byteLength = image.bytes.byteLength;
		return offset + image.bytes.byteLength;
	}, geometry.byteLength );
	const binChunkLength = align4( binLength );
	const bin = new Uint8Array( binChunkLength );
	bin.set( geometry );
	for ( const image of images ) bin.set( image.bytes, image.view.byteOffset );
	json.buffers[ 0 ].byteLength = binLength;
	const jsonBytes = new TextEncoder().encode( JSON.stringify( json ) );
	const jsonChunkLength = align4( jsonBytes.byteLength );
	const totalLength = 12 + 8 + jsonChunkLength + 8 + binChunkLength;
	const output = new Uint8Array( totalLength );
	const view = new DataView( output.buffer );
	view.setUint32( 0, GLB_MAGIC, true );
	view.setUint32( 4, 2, true );
	view.setUint32( 8, totalLength, true );
	view.setUint32( 12, jsonChunkLength, true );
	view.setUint32( 16, JSON_CHUNK, true );
	output.fill( 0x20, 20, 20 + jsonChunkLength );
	output.set( jsonBytes, 20 );
	const binHeader = 20 + jsonChunkLength;
	view.setUint32( binHeader, binChunkLength, true );
	view.setUint32( binHeader + 4, BIN_CHUNK, true );
	output.set( bin, binHeader + 8 );
	return output;
}

// Three.js does not understand ElseMesh's content-addressed image extension.
// Materialize those references only for the WebGL loader, keeping the signed
// source GLB and its image assets separate in the world package.
export async function materializeGLBAssetReferencesForWebGL( bytes, loadAsset, { signal } = {} ) {
	const data = bytes instanceof Uint8Array ? bytes : new Uint8Array( bytes );
	const json = JSON.parse( new TextDecoder().decode( (() => {
		const view = new DataView( data.buffer, data.byteOffset, data.byteLength );
		if ( view.getUint32( 0, true ) !== GLB_MAGIC || view.getUint32( 4, true ) !== 2 || view.getUint32( 8, true ) !== data.byteLength ) throw new Error( 'GLB header is invalid' );
		for ( let offset = 12; offset < data.byteLength; ) {
			const length = view.getUint32( offset, true ), type = view.getUint32( offset + 4, true );
			if ( type === JSON_CHUNK ) return data.subarray( offset + 8, offset + 8 + length );
			offset += 8 + length;
		}
		throw new Error( 'GLB JSON chunk is missing' );
	})() ) );
	const references = new Map();
	for ( const [ index, image ] of ( json.images || [] ).entries() ) {
		const assetId = image.extensions?.EXT_elsemesh_asset_reference?.assetId;
		if ( assetId === undefined ) continue;
		if ( typeof assetId !== 'string' || ! /^(?:sha256:[0-9a-f]{64}|source:[A-Za-z0-9_-]{1,2040})$/.test( assetId ) || ! [ 'image/jpeg', 'image/png', 'image/ktx2', 'image/webp' ].includes( image.mimeType ) ) throw new Error( `GLB image ${index} has an invalid WebGL asset reference` );
		references.set( assetId, image.mimeType );
	}
	if ( references.size === 0 ) return data;
	if ( typeof loadAsset !== 'function' ) throw new TypeError( 'Resolving GLB image references requires an asset loader' );
	const imageBytes = new Map();
	for ( const [ assetId, mimeType ] of references ) {
		if ( signal?.aborted ) throw signal.reason || new DOMException( 'Aborted', 'AbortError' );
		const loaded = await loadAsset( assetId, { signal } );
		const image = loaded instanceof Uint8Array ? loaded : loaded instanceof ArrayBuffer ? new Uint8Array( loaded ) : null;
		if ( ! image?.byteLength ) throw new Error( `GLB image asset ${assetId} is empty or invalid` );
		imageBytes.set( assetId, `data:${mimeType};base64,${bytesToBase64( image )}` );
	}
	for ( const image of json.images || [] ) {
		const reference = image.extensions?.EXT_elsemesh_asset_reference;
		if ( ! reference ) continue;
		image.uri = imageBytes.get( reference.assetId );
		delete image.extensions.EXT_elsemesh_asset_reference;
		if ( image.extensions && Object.keys( image.extensions ).length === 0 ) delete image.extensions;
	}
	if ( ! json.images.some( image => image.extensions?.EXT_elsemesh_asset_reference ) ) {
		for ( const key of [ 'extensionsUsed', 'extensionsRequired' ] ) {
			const extensions = json[ key ]?.filter( extension => extension !== 'EXT_elsemesh_asset_reference' );
			if ( extensions ) {
				if ( extensions.length ) json[ key ] = extensions;
				else delete json[ key ];
			}
		}
	}
	const view = new DataView( data.buffer, data.byteOffset, data.byteLength );
	let geometry = null;
	for ( let offset = 12; offset < data.byteLength; ) {
		const length = view.getUint32( offset, true ), type = view.getUint32( offset + 4, true );
		if ( type === BIN_CHUNK ) geometry = data.slice( offset + 8, offset + 8 + length );
		offset += 8 + length;
	}
	if ( ! geometry || ! Number.isSafeInteger( json.buffers?.[ 0 ]?.byteLength ) || json.buffers.length !== 1 || json.buffers[ 0 ].byteLength > geometry.byteLength ) throw new Error( 'GLB binary buffer is invalid for external image references' );
	return buildGLB( json, geometry.subarray( 0, json.buffers[ 0 ].byteLength ), [] );
}

function bytesToBase64( bytes ) {
	let binary = '';
	for ( let offset = 0; offset < bytes.length; offset += 0x8000 ) binary += String.fromCharCode( ...bytes.subarray( offset, Math.min( offset + 0x8000, bytes.length ) ) );
	return btoa( binary );
}

/** Fetch geometry and only the coarsest indexed mip for each embedded KTX2 image in a GLB. */
export async function fetchGLBWithCoarseKTX2( connector, assetId, { signal, onStage, diagnosticWork } = {} ) {
	if ( typeof connector?.getAssetRange !== 'function' || typeof connector?.getAssetRanges !== 'function' ) throw new TypeError( 'Progressive GLB loading requires a range-capable connector' );
	if ( onStage !== undefined && typeof onStage !== 'function' ) throw new TypeError( 'Progressive GLB stage callback must be a function' );
	const stage = value => onStage?.( value );
	stage( 'progressive-header-range' );
	const first = await connector.getAssetRange( assetId, { start: 0, end: 19, signal, diagnosticWork } );
	if ( first.bytes.byteLength !== 20 ) throw new Error( 'GLB header range is incomplete' );
	const header = new DataView( first.bytes.buffer, first.bytes.byteOffset, first.bytes.byteLength );
	if ( header.getUint32( 0, true ) !== GLB_MAGIC || header.getUint32( 4, true ) !== 2 ) return null;
	const assetLength = header.getUint32( 8, true );
	const jsonLength = header.getUint32( 12, true );
	if ( first.totalLength !== assetLength || header.getUint32( 16, true ) !== JSON_CHUNK || jsonLength < 2 || jsonLength > assetLength - 20 ) throw new Error( 'GLB header lengths are invalid' );
	const metadata = { etag: first.etag, totalLength: assetLength };
	stage( 'progressive-json-range' );
	const jsonRange = await connector.getAssetRange( assetId, { start: 20, end: 19 + jsonLength, ...metadata, signal, diagnosticWork } );
	if ( jsonRange.bytes.byteLength !== jsonLength ) throw new Error( 'GLB JSON chunk range is incomplete' );
	const json = JSON.parse( new TextDecoder().decode( jsonRange.bytes ) );
	const imageViews = new Map();
	const externalImages = new Map();
	for ( const [ imageIndex, image ] of ( json.images || [] ).entries() ) {
		if ( image.uri ) return null;
		if ( image.mimeType !== 'image/ktx2' ) continue;
		if ( ! Number.isSafeInteger( image.bufferView ) ) {
			const assetId = image.extensions?.EXT_elsemesh_asset_reference?.assetId;
			if ( typeof assetId !== 'string' || ! EXTERNAL_TEXTURE_ID.test( assetId ) ) throw new Error( 'GLB external KTX2 image has no valid ElseMesh asset reference' );
			let external = externalImages.get( assetId );
			if ( ! external ) externalImages.set( assetId, external = { assetId, imageIndices: [] } );
			external.imageIndices.push( imageIndex );
			continue;
		}
		const bufferView = json.bufferViews?.[ image.bufferView ];
		if ( ! bufferView || bufferView.buffer !== 0 || ! Number.isSafeInteger( bufferView.byteOffset ) || ! Number.isSafeInteger( bufferView.byteLength ) ) throw new Error( 'GLB KTX2 image buffer view is invalid' );
		let imageView = imageViews.get( image.bufferView );
		if ( ! imageView ) imageViews.set( image.bufferView, imageView = { view: bufferView, imageIndices: [] } );
		imageView.imageIndices.push( imageIndex );
	}
	if ( imageViews.size === 0 && externalImages.size === 0 ) return null;
	const binOffset = 20 + jsonLength;
	if ( assetLength === binOffset ) return null;
	if ( assetLength < binOffset + 8 ) throw new Error( 'GLB BIN chunk header is incomplete' );
	const binHeaderRange = await connector.getAssetRange( assetId, { start: binOffset, end: binOffset + 7, ...metadata, signal, diagnosticWork } );
	if ( binHeaderRange.bytes.byteLength !== 8 ) throw new Error( 'GLB BIN chunk header range is incomplete' );
	const binHeader = new DataView( binHeaderRange.bytes.buffer, binHeaderRange.bytes.byteOffset, 8 );
	const binLength = binHeader.getUint32( 0, true );
	const binaryChunkOffset = binOffset + 8;
	if ( binHeader.getUint32( 4, true ) !== BIN_CHUNK || binaryChunkOffset + binLength > assetLength || json.buffers?.length !== 1 || json.buffers[ 0 ].byteLength > binLength ) throw new Error( 'GLB BIN chunk is invalid or unsupported' );
	const imageRanges = [ ...imageViews.entries() ].map( ( [ viewID, { view, imageIndices } ] ) => {
		if ( view.byteLength < KTX2_HEADER_BYTES || view.byteOffset + view.byteLength > binLength ) throw new Error( 'GLB KTX2 image is outside the BIN chunk' );
		return { viewID, view, imageIndices, start: binaryChunkOffset + view.byteOffset, end: binaryChunkOffset + view.byteOffset + view.byteLength - 1 };
	} );
	const imageViewIDs = new Set( imageViews.keys() );
	const geometryLength = ( json.bufferViews || [] ).reduce( ( length, view, index ) => {
		if ( imageViewIDs.has( index ) ) return length;
		if ( view.buffer !== 0 || ! Number.isSafeInteger( view.byteOffset ) || ! Number.isSafeInteger( view.byteLength ) ) throw new Error( 'GLB geometry buffer view is invalid' );
		return Math.max( length, view.byteOffset + view.byteLength );
	}, 0 );
	if ( geometryLength > binLength || geometryLength > 0 && imageRanges.some( range => range.view.byteOffset < geometryLength ) ) throw new Error( 'GLB geometry and texture ranges overlap' );
	const initialRanges = [ ...imageRanges.map( range => ( { start: range.start, end: range.start + KTX2_HEADER_BYTES - 1 } ) ) ];
	if ( geometryLength ) initialRanges.push( { start: binaryChunkOffset, end: binaryChunkOffset + geometryLength - 1 } );
	stage( 'progressive-geometry-ranges' );
	const initialBytes = await requestRanges( connector, assetId, initialRanges, metadata, signal, diagnosticWork );
	const geometry = geometryLength ? bytesForRange( initialBytes, binaryChunkOffset, binaryChunkOffset + geometryLength - 1 ) : new Uint8Array();
	for ( const image of imageRanges ) {
		image.header = bytesForRange( initialBytes, image.start, image.start + KTX2_HEADER_BYTES - 1 );
		const levels = new DataView( image.header.buffer, image.header.byteOffset, image.header.byteLength ).getUint32( 40, true );
		if ( levels < 1 || levels > MAX_KTX2_LEVELS ) throw new Error( 'KTX2 level count is invalid' );
		image.indexLength = KTX2_HEADER_BYTES + levels * KTX2_LEVEL_INDEX_BYTES;
		image.levelIndex = levels - 1;
		if ( image.indexLength > image.view.byteLength ) throw new Error( 'KTX2 level index exceeds the image buffer view' );
	}
	const indexRanges = imageRanges.filter( image => image.indexLength > KTX2_HEADER_BYTES ).map( image => ( {
		start: image.start + KTX2_HEADER_BYTES, end: image.start + image.indexLength - 1,
	} ) );
	const indexBytes = indexRanges.length ? await requestRanges( connector, assetId, indexRanges, metadata, signal, diagnosticWork ) : [];
	const payloadRanges = [];
	for ( const image of imageRanges ) {
		image.headerAndIndex = new Uint8Array( image.indexLength );
		image.headerAndIndex.set( image.header );
		if ( image.indexLength > KTX2_HEADER_BYTES ) image.headerAndIndex.set( bytesForRange( indexBytes, image.start + KTX2_HEADER_BYTES, image.start + image.indexLength - 1 ), KTX2_HEADER_BYTES );
		image.plan = planKTX2LevelRanges( image.headerAndIndex, image.levelIndex, {
			baseOffset: image.start, totalLength: image.view.byteLength,
		} );
		image.levelIndex = image.plan.levelIndex;
		payloadRanges.push( ...image.plan.ranges.map( range => ( {
			start: Math.max( range.start, image.start + image.indexLength ), end: range.end,
		} ) ).filter( range => range.start <= range.end ) );
	}
	stage( 'progressive-coarse-texture-ranges' );
	const payloadBytes = payloadRanges.length ? await requestRanges( connector, assetId, payloadRanges, metadata, signal, diagnosticWork ) : [];
	stage( 'progressive-assembly' );
	const coarseImages = [];
	const progressiveImages = [];
	for ( const image of imageRanges ) {
		const bytesForImage = ( start, end ) => bytesForRange( [ { start: image.start, end: image.start + image.indexLength - 1, bytes: image.headerAndIndex }, ...payloadBytes ], start, end );
		const sections = Object.fromEntries( image.plan.parts.filter( part => ! [ 'header-index', 'level' ].includes( part.kind ) ).map( part => [
			part.kind.toUpperCase(), bytesForImage( part.start, part.end ),
		] ) );
		const level = image.plan.parts.find( part => part.kind === 'level' );
		const levelBytes = bytesForImage( level.start, level.end );
		coarseImages.push( { view: image.view, bytes: assembleKTX2LevelFromRanges( image.headerAndIndex, image.levelIndex, { sections, levelBytes, totalLength: image.view.byteLength } ) } );
		progressiveImages.push( {
			imageIndices: image.imageIndices,
			imageOffset: image.start,
			imageLength: image.view.byteLength,
			assetLength,
			etag: first.etag,
			headerAndIndex: image.headerAndIndex,
			sections,
			baseWidth: new DataView( image.headerAndIndex.buffer, image.headerAndIndex.byteOffset, image.headerAndIndex.byteLength ).getUint32( 20, true ),
			baseHeight: new DataView( image.headerAndIndex.buffer, image.headerAndIndex.byteOffset, image.headerAndIndex.byteLength ).getUint32( 24, true ),
			levelCount: image.plan.levelCount,
			levelIndex: image.levelIndex - 1,
		} );
	}
	let externalBytesRequested = 0;
	for ( const image of externalImages.values() ) {
		connector.registerExternalTextureAsset?.( assetId, image.assetId );
		const firstLevel = await connector.getAssetRange( image.assetId, { start: 0, end: KTX2_HEADER_BYTES - 1, signal } );
		if ( firstLevel.start !== 0 || firstLevel.end !== KTX2_HEADER_BYTES - 1 || firstLevel.bytes.byteLength !== KTX2_HEADER_BYTES
			|| ! Number.isSafeInteger( firstLevel.totalLength ) || firstLevel.totalLength < KTX2_HEADER_BYTES || ! firstLevel.etag )
			throw new Error( 'External KTX2 header range is incomplete' );
		if ( firstLevel.etag !== textureAssetETag( image.assetId ) ) throw new Error( 'External KTX2 ETag does not match its asset id' );
		const header = new DataView( firstLevel.bytes.buffer, firstLevel.bytes.byteOffset, firstLevel.bytes.byteLength );
		const levelCount = header.getUint32( 40, true );
		if ( levelCount < 1 || levelCount > MAX_KTX2_LEVELS ) throw new Error( 'External KTX2 level count is invalid' );
		const selected = await fetchKTX2Level( connector, image.assetId, {
			imageOffset: 0, imageLength: firstLevel.totalLength, levelIndex: levelCount - 1,
			assetLength: firstLevel.totalLength, etag: firstLevel.etag, signal,
		} );
		progressiveImages.push( {
			imageIndices: image.imageIndices,
			assetId: image.assetId,
			imageOffset: 0,
			imageLength: firstLevel.totalLength,
			assetLength: firstLevel.totalLength,
			etag: selected.etag,
			headerAndIndex: selected.headerAndIndex,
			sections: selected.sections,
			baseWidth: header.getUint32( 20, true ),
			baseHeight: header.getUint32( 24, true ),
			levelCount,
			levelIndex: levelCount - 2,
			textureAssetId: image.assetId,
			initialLevelBytes: selected.bytes,
		} );
		externalBytesRequested += firstLevel.bytes.byteLength + selected.requestedBytes;
	}
	const glb = buildGLB( json, geometry, coarseImages );
	const webGLBytes = progressiveImages.some( image => image.textureAssetId )
		? buildGLBWithExternalKTX2( json, geometry, coarseImages, progressiveImages )
		: null;
	return {
		bytes: glb,
		webGLBytes,
		etag: first.etag,
		totalLength: assetLength,
		selectedLevel: 'coarsest',
		textures: progressiveImages,
		sourceBytesRequested: 20 + jsonRange.bytes.byteLength + binHeaderRange.bytes.byteLength + initialBytes.reduce( ( sum, range ) => sum + range.bytes.byteLength, 0 ) + indexBytes.reduce( ( sum, range ) => sum + range.bytes.byteLength, 0 ) + payloadBytes.reduce( ( sum, range ) => sum + range.bytes.byteLength, 0 ) + externalBytesRequested,
	};
}

function buildGLBWithExternalKTX2( json, geometry, embeddedImages, progressiveImages ) {
	const images = [ ...embeddedImages ];
	for ( const progressive of progressiveImages ) {
		if ( ! progressive.textureAssetId || ! progressive.initialLevelBytes ) continue;
		for ( const imageIndex of progressive.imageIndices ) {
			const image = json.images[ imageIndex ];
			if ( ! image?.extensions?.EXT_elsemesh_asset_reference ) continue;
			const view = { buffer: 0, byteOffset: 0, byteLength: progressive.initialLevelBytes.byteLength };
			image.bufferView = json.bufferViews.push( view ) - 1;
			delete image.extensions.EXT_elsemesh_asset_reference;
			if ( Object.keys( image.extensions ).length === 0 ) delete image.extensions;
			images.push( { view, bytes: progressive.initialLevelBytes } );
		}
	}
	if ( ! json.images.some( image => image.extensions?.EXT_elsemesh_asset_reference ) ) {
		for ( const key of [ 'extensionsUsed', 'extensionsRequired' ] ) {
			const extensions = json[ key ]?.filter( extension => extension !== 'EXT_elsemesh_asset_reference' );
			if ( extensions ) {
				if ( extensions.length ) json[ key ] = extensions;
				else delete json[ key ];
			}
		}
	}
	return buildGLB( json, geometry, images );
}

/** Fetch the next finer indexed mip for every KTX2 image in a coarse GLB. */
export async function fetchNextGLBTextureLevels( connector, assetId, progressive, { signal, imageIndices = null } = {} ) {
	const wanted = imageIndices && new Set( imageIndices );
	const images = ( progressive?.textures || [] ).filter( image => image.levelIndex >= 0 && ( ! wanted || image.imageIndices.some( index => wanted.has( index ) ) ) );
	if ( images.length === 0 ) return [];
	const groups = new Map();
	for ( const image of images ) {
		const sourceAssetId = image.assetId || assetId;
		let group = groups.get( sourceAssetId );
		if ( ! group ) groups.set( sourceAssetId, group = [] );
		group.push( image );
	}
	const levels = [];
	for ( const [ sourceAssetId, group ] of groups ) {
		const selectedLevels = await fetchKTX2LevelsFromIndex( connector, sourceAssetId, group, { signal } );
		for ( const level of selectedLevels ) {
			const image = group.find( candidate => candidate.imageIndices.some( index => level.imageIndices.includes( index ) ) );
			if ( image ) image.levelIndex = level.levelIndex - 1;
		}
		levels.push( ...selectedLevels );
	}
	return levels;
}

/** Fetch one exact indexed level from a progressive GLB, including levels previously evicted from RAM. */
export async function fetchGLBTextureLevel( connector, assetId, progressive, { signal, imageIndices, levelIndex } = {} ) {
	if ( ! Number.isSafeInteger( levelIndex ) || levelIndex < 0 || ! Array.isArray( imageIndices ) || imageIndices.length === 0 ) throw new RangeError( 'Progressive texture level selection is invalid' );
	const wanted = new Set( imageIndices );
	const images = ( progressive?.textures || [] ).filter( image => image.levelCount > levelIndex && image.imageIndices.some( index => wanted.has( index ) ) );
	const groups = new Map();
	for ( const image of images ) {
		const sourceAssetId = image.assetId || assetId;
		let group = groups.get( sourceAssetId );
		if ( ! group ) groups.set( sourceAssetId, group = [] );
		group.push( { ...image, levelIndex } );
	}
	const levels = [];
	for ( const [ sourceAssetId, group ] of groups ) levels.push( ...await fetchKTX2LevelsFromIndex( connector, sourceAssetId, group, { signal } ) );
	return levels;
}
