#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localMeshLODAssetID } from '../src/network/LocalRegionStaticModels.js';

const MAX_ASSET_BYTES = 300 * 1024 * 1024;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_REGION_COUNT = 16_384;
const MAX_REGION_LIST_BYTES = 2 * 1024 * 1024;
const DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS = 60_000;
const MAX_PROVIDER_REQUEST_TIMEOUT_MS = 600_000;
const BATCH_SIZE = 64;
const CELL_INDEX_PAGE_SIZE = 64;
const MAX_SOURCE_IDS_PER_ASSET = 16_384;

function parseOptions( argv ) {
	const options = {};
	for ( let index = 0; index < argv.length; index ++ ) {
		const argument = argv[ index ];
		if ( ! [ '--provider', '--assets', '--inventory', '--regions-file', '--request-timeout-ms' ].includes( argument ) || ! argv[ index + 1 ] || argv[ index + 1 ].startsWith( '--' ) ) throw new Error( `Invalid or incomplete option: ${argument}` );
		const key = argument.slice( 2 );
		if ( options[ key ] !== undefined ) throw new Error( `Duplicate option: ${argument}` );
		options[ key ] = argv[ ++ index ];
	}
	for ( const key of [ 'provider', 'assets', 'inventory' ] ) if ( ! options[ key ] ) throw new Error( `Missing --${key}` );
	options.provider = validateLoopbackProviderURL( options.provider );
	options.assets = path.resolve( options.assets );
	options.inventory = path.resolve( options.inventory );
	if ( options[ 'regions-file' ] ) options[ 'regions-file' ] = path.resolve( options[ 'regions-file' ] );
	options.requestTimeoutMs = options[ 'request-timeout-ms' ] === undefined ? DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS : Number( options[ 'request-timeout-ms' ] );
	if ( ! Number.isSafeInteger( options.requestTimeoutMs ) || options.requestTimeoutMs < 1_000 || options.requestTimeoutMs > MAX_PROVIDER_REQUEST_TIMEOUT_MS ) throw new Error( `--request-timeout-ms must be an integer from 1000 to ${MAX_PROVIDER_REQUEST_TIMEOUT_MS}` );
	return options;
}

export function parseWorldProviderRegionList( value ) {
	if ( typeof value !== 'string' || Buffer.byteLength( value, 'utf8' ) > MAX_REGION_LIST_BYTES ) throw new Error( 'Region selection file exceeds the 2 MiB limit' );
	const regionIDs = value.split( /\r?\n/ ).map( line => line.trim() ).filter( line => line && ! line.startsWith( '#' ) );
	if ( regionIDs.length < 1 || regionIDs.length > MAX_REGION_COUNT
		|| regionIDs.some( regionID => ! /^[0-9a-f]{64}$/.test( regionID ) )
		|| new Set( regionIDs ).size !== regionIDs.length ) throw new Error( 'Region selection file must contain 1..16384 unique lowercase 64-digit region IDs' );
	return regionIDs;
}

export function validateLoopbackProviderURL( value ) {
	let url;
	try { url = new URL( value ); } catch { throw new Error( 'Provider URL must be a loopback HTTP origin' ); }
	if ( url.protocol !== 'http:' || ! [ '127.0.0.1', '[::1]' ].includes( url.hostname ) || ! url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash ) throw new Error( 'Provider URL must be a loopback HTTP origin with an explicit port' );
	return url;
}

async function readLimitedResponse( response, limit, errorMessage ) {
	const declaredLength = Number( response.headers.get( 'Content-Length' ) || 0 );
	if ( Number.isFinite( declaredLength ) && declaredLength > limit ) {
		await response.body?.cancel();
		throw new Error( errorMessage );
	}
	if ( ! response.body ) return Buffer.alloc( 0 );
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		while ( true ) {
			const { done, value } = await reader.read();
			if ( done ) break;
			total += value.byteLength;
			if ( total > limit ) {
				await reader.cancel();
				throw new Error( errorMessage );
			}
			chunks.push( Buffer.from( value ) );
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat( chunks, total );
}

function providerRequestError( description, error, requestTimeoutMs ) {
	if ( error?.name === 'AbortError' || error?.name === 'TimeoutError' ) return new Error( `${description} timed out after ${requestTimeoutMs} ms` );
	return new Error( `${description} failed: ${error.message}` );
}

async function fetchJSON( fetchImpl, url, init, revisions = null, requestTimeoutMs = DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS ) {
	const description = `Provider ${init?.method || 'GET'} ${url.pathname}`;
	let response;
	try { response = await fetchImpl( url, { ...init, signal: AbortSignal.timeout( requestTimeoutMs ) } ); }
	catch ( error ) { throw providerRequestError( description, error, requestTimeoutMs ); }
	if ( ! response.ok ) throw new Error( `Provider ${init?.method || 'GET'} ${url.pathname} returned HTTP ${response.status}` );
	if ( revisions ) {
		if ( response.headers.get( 'X-ElseMesh-World-ID' ) !== revisions.worldId
			|| response.headers.get( 'X-ElseMesh-Source-Revision' ) !== revisions.sourceRevision
			|| response.headers.get( 'X-ElseMesh-Cache-Revision' ) !== revisions.cacheRevision ) throw new Error( 'Provider response changed its pinned world or cache revision during export' );
	}
	let bytes;
	try { bytes = await readLimitedResponse( response, MAX_JSON_BYTES, 'Provider JSON response exceeds the 32 MiB export limit' ); }
	catch ( error ) { throw providerRequestError( `${description} response`, error, requestTimeoutMs ); }
	try { return JSON.parse( bytes.toString( 'utf8' ) ); } catch { throw new Error( 'Provider returned invalid JSON during CDN export' ); }
}

async function fetchAsset( fetchImpl, url, revisions, requestTimeoutMs ) {
	const description = `Provider payload ${url.pathname}`;
	let response;
	try { response = await fetchImpl( url, { signal: AbortSignal.timeout( requestTimeoutMs ) } ); }
	catch ( error ) { throw providerRequestError( description, error, requestTimeoutMs ); }
	if ( ! response.ok ) throw new Error( `Provider payload request returned HTTP ${response.status}` );
	if ( response.headers.get( 'X-ElseMesh-World-ID' ) !== revisions.worldId
		|| response.headers.get( 'X-ElseMesh-Source-Revision' ) !== revisions.sourceRevision
		|| response.headers.get( 'X-ElseMesh-Cache-Revision' ) !== revisions.cacheRevision ) throw new Error( 'Provider payload changed its pinned world or cache revision during export' );
	let bytes;
	try { bytes = await readLimitedResponse( response, MAX_ASSET_BYTES, 'Provider payload exceeds the publisher 300 MiB limit' ); }
	catch ( error ) { throw providerRequestError( `${description} response`, error, requestTimeoutMs ); }
	return bytes;
}

async function storeDigestFile( assetsDirectory, id, bytes ) {
	const digest = id.slice( 'sha256:'.length );
	const filename = path.join( assetsDirectory, digest );
	try {
		const info = await lstat( filename );
		if ( ! info.isFile() || info.isSymbolicLink() ) throw new Error( `Existing generated asset ${digest} is not a regular file` );
		const existing = await readFile( filename );
		if ( existing.length !== bytes.length || createHash( 'sha256' ).update( existing ).digest( 'hex' ) !== digest ) throw new Error( `Existing generated asset ${digest} does not match its content ID` );
		return;
	} catch ( error ) {
		if ( error?.code !== 'ENOENT' ) throw error;
	}
	const handle = await open( filename, 'wx', 0o600 );
	try { await handle.writeFile( bytes ); } finally { await handle.close(); }
}

async function hasVerifiedDigestFile( assetsDirectory, id, bytes ) {
	const digest = id.slice( 'sha256:'.length );
	const filename = path.join( assetsDirectory, digest );
	try {
		const info = await lstat( filename );
		if ( ! info.isFile() || info.isSymbolicLink() ) throw new Error( `Existing generated asset ${digest} is not a regular file` );
		const existing = await readFile( filename );
		if ( createHash( 'sha256' ).update( existing ).digest( 'hex' ) === digest ) {
			if ( existing.length !== bytes ) throw new Error( `Provider declared the wrong byte count for existing generated asset ${digest}` );
			return true;
		}
		await rm( filename );
		return false;
	} catch ( error ) {
		if ( error?.code === 'ENOENT' ) return false;
		throw error;
	}
}

function validateAssetReference( asset ) {
	if ( ! asset || typeof asset !== 'object' || Array.isArray( asset )
		|| Object.keys( asset ).some( key => ! [ 'payload', 'id', 'bytes', 'kind' ].includes( key ) )
		|| ! [ 'collision', 'visual' ].includes( asset.payload )
		|| ! /^sha256:[0-9a-f]{64}$/.test( asset.id || '' )
		|| ! Number.isSafeInteger( asset.bytes ) || asset.bytes <= 0 || asset.bytes > MAX_ASSET_BYTES
		|| typeof asset.kind !== 'string' || ! /^[a-z0-9][a-z0-9./-]{0,63}$/.test( asset.kind ) ) throw new Error( 'Provider returned an invalid generated payload reference' );
}

function addGeneratedAsset( assets, sourceAssetIDs, { id, bytes, kind }, sourceID = '' ) {
	let asset = assets.get( id );
	if ( asset && ( asset.bytes !== bytes || asset.kind !== kind ) ) throw new Error( `Provider reused ${id} with conflicting metadata` );
	if ( ! asset ) assets.set( id, asset = { id, bytes, kind, sourceIds: new Set() } );
	if ( ! sourceID ) return;
	if ( typeof sourceID !== 'string' || sourceID.length < 1 || sourceID.length > 8192 || /[\u0000-\u001f\u007f]/.test( sourceID ) ) throw new Error( 'Provider generated an invalid local mesh asset key' );
	const previousID = sourceAssetIDs.get( sourceID );
	if ( previousID && previousID !== id ) throw new Error( `Provider reused ${sourceID} with conflicting content IDs` );
	sourceAssetIDs.set( sourceID, id );
	if ( asset.sourceIds.size >= MAX_SOURCE_IDS_PER_ASSET && ! asset.sourceIds.has( sourceID ) ) throw new Error( `${id} has too many local mesh aliases` );
	asset.sourceIds.add( sourceID );
}

function localMeshLODRequests( cell ) {
	if ( ! Array.isArray( cell?.visualInstances ) || ! Array.isArray( cell?.meshLods ) ) return [];
	const lodsByMesh = new Map();
	for ( const profile of cell.meshLods ) {
		if ( typeof profile?.staticMeshPath !== 'string' || ! profile.staticMeshPath || profile.staticMeshPath.length > 2048 || ! Array.isArray( profile.lods ) ) continue;
		lodsByMesh.set( profile.staticMeshPath, profile.lods.filter( lod => lod?.usable === true && Number.isSafeInteger( lod.index ) && lod.index >= 0 ) );
	}
	const requests = new Map();
	for ( const instance of cell.visualInstances ) {
		if ( instance?.isSplineMesh !== false || typeof instance.staticMeshPath !== 'string' || ! instance.staticMeshPath || instance.staticMeshPath.length > 2048
			|| typeof instance.componentPath !== 'string' || ! instance.componentPath || instance.componentPath.length > 2048
			|| typeof instance.materialOverrideKey !== 'string' || instance.materialOverrideKey.length > 2048 ) continue;
		for ( const lod of lodsByMesh.get( instance.staticMeshPath ) || [] ) {
			const sourceID = localMeshLODAssetID( instance.staticMeshPath, instance.materialOverrideKey, lod.index );
			if ( sourceID.length > 8192 ) continue;
			const previous = requests.get( sourceID );
			if ( ! previous || instance.componentPath.localeCompare( previous.componentPath ) < 0 ) {
				requests.set( sourceID, { sourceID, componentPath: instance.componentPath, lodIndex: lod.index } );
			}
		}
	}
	return [ ...requests.values() ];
}

async function fetchLocalMeshLODAsset( fetchImpl, providerURL, assetsDirectory, revisions, { regionID, cell, cellSize, sourceID, componentPath, lodIndex }, requestTimeoutMs ) {
	const cellArgument = `${cell.x},${cell.y},${cell.z},${cellSize}`;
	const leaseURL = new URL( `/v1/regions/${regionID}/leases`, providerURL );
	leaseURL.searchParams.set( 'cell', cellArgument );
	leaseURL.searchParams.set( 'payload', 'visual' );
	leaseURL.searchParams.set( 'mesh', componentPath );
	leaseURL.searchParams.set( 'lod', String( lodIndex ) );
	const lease = await fetchJSON( fetchImpl, leaseURL, { method: 'POST' }, revisions, requestTimeoutMs );
	if ( typeof lease?.leaseId !== 'string' || lease.leaseId.length < 16 || lease.leaseId.length > 256 ) throw new Error( 'Provider returned an invalid local mesh LOD lease' );
	try {
		const assetURL = new URL( `/v1/regions/${regionID}`, providerURL );
		assetURL.searchParams.set( 'cell', cellArgument );
		assetURL.searchParams.set( 'payload', 'visual' );
		assetURL.searchParams.set( 'mesh', componentPath );
		assetURL.searchParams.set( 'lod', String( lodIndex ) );
		assetURL.searchParams.set( 'lease', lease.leaseId );
		let probe;
		try { probe = await fetchImpl( assetURL, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout( requestTimeoutMs ) } ); }
		catch ( error ) { throw providerRequestError( `Provider mesh LOD ${assetURL.pathname} range probe`, error, requestTimeoutMs ); }
		if ( probe.status !== 206 ) {
			await probe.body?.cancel();
			throw new Error( `Provider mesh LOD range probe returned HTTP ${probe.status}; expected 206` );
		}
		if ( probe.headers.get( 'X-ElseMesh-World-ID' ) !== revisions.worldId
			|| probe.headers.get( 'X-ElseMesh-Source-Revision' ) !== revisions.sourceRevision
			|| probe.headers.get( 'X-ElseMesh-Cache-Revision' ) !== revisions.cacheRevision ) {
			await probe.body?.cancel();
			throw new Error( 'Provider mesh LOD range probe changed its pinned world or cache revision' );
		}
		const contentRange = /^bytes 0-0\/([1-9][0-9]*)$/.exec( probe.headers.get( 'Content-Range' ) || '' );
		const bytes = Number( contentRange?.[ 1 ] );
		const match = /^"sha256-([0-9a-f]{64})"$/.exec( probe.headers.get( 'ETag' ) || '' );
		if ( ! contentRange || ! Number.isSafeInteger( bytes ) || bytes > MAX_ASSET_BYTES || ! match ) {
			await probe.body?.cancel();
			throw new Error( 'Provider returned an invalid content hash or size for a local mesh LOD' );
		}
		const probeBytes = await readLimitedResponse( probe, 1, 'Provider mesh LOD range probe returned more than one byte' );
		if ( probeBytes.length !== 1 ) throw new Error( 'Provider mesh LOD range probe did not return exactly one byte' );
		const id = `sha256:${match[ 1 ]}`;
		if ( await hasVerifiedDigestFile( assetsDirectory, id, bytes ) ) return { id, bytes, kind: 'glb', sourceID };
		const payload = await fetchAsset( fetchImpl, assetURL, revisions, requestTimeoutMs );
		const digest = createHash( 'sha256' ).update( payload ).digest( 'hex' );
		if ( payload.length !== bytes || digest !== match[ 1 ] ) throw new Error( `Provider mesh LOD ${sourceID} failed its declared digest/size check` );
		await storeDigestFile( assetsDirectory, id, payload );
		return { id, bytes, kind: 'glb', sourceID };
	} finally {
		const releaseURL = new URL( `/v1/leases/${encodeURIComponent( lease.leaseId )}/release`, providerURL );
		await fetchImpl( releaseURL, { method: 'POST', signal: AbortSignal.timeout( 5000 ) } ).catch( () => {} );
	}
}

export async function exportGeneratedWorldAssets( { provider, assetsDirectory, inventoryFile, regionIDs: requestedRegionIDs = null, requestTimeoutMs = DEFAULT_PROVIDER_REQUEST_TIMEOUT_MS, fetchImpl = globalThis.fetch, onProgress = null } ) {
	const providerURL = provider instanceof URL ? provider : validateLoopbackProviderURL( provider );
	if ( typeof fetchImpl !== 'function' ) throw new Error( 'This Node runtime does not provide fetch' );
	if ( ! Number.isSafeInteger( requestTimeoutMs ) || requestTimeoutMs < 1_000 || requestTimeoutMs > MAX_PROVIDER_REQUEST_TIMEOUT_MS ) throw new Error( `Provider request timeout must be an integer from 1000 to ${MAX_PROVIDER_REQUEST_TIMEOUT_MS}` );
	await mkdir( assetsDirectory, { recursive: true, mode: 0o700 } );
	const descriptorURL = new URL( '/v1/descriptor', providerURL );
	const descriptor = await fetchJSON( fetchImpl, descriptorURL, undefined, null, requestTimeoutMs );
	const worldId = descriptor?.worldId;
	const sourceRevision = descriptor?.sourceRevision;
	const cacheRevision = descriptor?.cacheRevision;
	const cellSize = descriptor?.entrySelection?.previewRegion?.cellSizeMeters;
	if ( descriptor?.schema !== 'elsemesh.dynamic-region-provider/1' || descriptor.readOnly !== true
		|| typeof worldId !== 'string' || ! /^elsemesh:[0-9a-f]{16}$/.test( worldId )
		|| typeof sourceRevision !== 'string' || sourceRevision.length < 1 || sourceRevision.length > 512
		|| typeof cacheRevision !== 'string' || cacheRevision.length < 1 || cacheRevision.length > 512
		|| ! Number.isSafeInteger( cellSize ) || cellSize < 8 || cellSize > 256 ) throw new Error( 'Provider descriptor lacks a valid world ID, pinned revisions, or preview cell size' );
	const revisions = { worldId, sourceRevision, cacheRevision };
	const regionsURL = new URL( '/v1/regions', providerURL );
	const catalog = await fetchJSON( fetchImpl, regionsURL, undefined, revisions, requestTimeoutMs );
	if ( catalog?.sourceRevision !== sourceRevision || ! Array.isArray( catalog?.regions ) || catalog.regions.length > MAX_REGION_COUNT ) throw new Error( 'Provider returned an invalid or oversized region catalog' );
	const regionIDs = catalog.regions.map( region => region?.id );
	if ( regionIDs.some( id => typeof id !== 'string' || ! /^[0-9a-f]{64}$/.test( id ) ) || new Set( regionIDs ).size !== regionIDs.length ) throw new Error( 'Provider returned invalid or duplicate region IDs' );
	const selectedRegionIDs = requestedRegionIDs ?? regionIDs;
	if ( ! Array.isArray( selectedRegionIDs ) || selectedRegionIDs.length < 1 || selectedRegionIDs.length > MAX_REGION_COUNT
		|| selectedRegionIDs.some( regionID => typeof regionID !== 'string' || ! /^[0-9a-f]{64}$/.test( regionID ) )
		|| new Set( selectedRegionIDs ).size !== selectedRegionIDs.length ) throw new Error( 'Selected provider region IDs are invalid or duplicated' );
	const catalogRegionIDs = new Set( regionIDs );
	if ( selectedRegionIDs.some( regionID => ! catalogRegionIDs.has( regionID ) ) ) throw new Error( 'Selected provider region ID is absent from the pinned provider catalog' );
	if ( onProgress ) onProgress( { phase: 'selection', selectedRegions: selectedRegionIDs.length, catalogRegions: regionIDs.length } );
	const assets = new Map();
	const sourceAssetIDs = new Map();
	for ( const [ regionIndex, regionID ] of selectedRegionIDs.entries() ) {
		const regionNumber = regionIndex + 1;
		if ( onProgress ) onProgress( { phase: 'region-start', regionNumber, regionCount: selectedRegionIDs.length } );
		const coordinates = [];
		let indexPages = 0;
		for ( let offset = 0; ; offset += CELL_INDEX_PAGE_SIZE ) {
			const indexURL = new URL( `/v1/regions/${regionID}/cells`, providerURL );
			indexURL.searchParams.set( 'size', String( cellSize ) );
			indexURL.searchParams.set( 'sourceInventory', '0' );
			indexURL.searchParams.set( 'indexOnly', '1' );
			indexURL.searchParams.set( 'offset', String( offset ) );
			indexURL.searchParams.set( 'limit', String( CELL_INDEX_PAGE_SIZE ) );
			const page = await fetchJSON( fetchImpl, indexURL, undefined, revisions, requestTimeoutMs );
			if ( page?.sourceRevision !== sourceRevision || page.cellSizeMeters !== cellSize || ! Array.isArray( page.cells ) || page.cells.length > CELL_INDEX_PAGE_SIZE ) throw new Error( `Provider returned an invalid cell-index page for region ${regionID}` );
			const pageCoordinates = page.cells.map( cell => [ cell?.x, cell?.y, cell?.z ] );
			if ( pageCoordinates.some( values => values.some( value => ! Number.isSafeInteger( value ) ) ) ) throw new Error( `Provider returned invalid cell coordinates for region ${regionID}` );
			coordinates.push( ...pageCoordinates );
			indexPages ++;
			if ( coordinates.length > 50_000 ) throw new Error( `Provider returned too many indexed cells for region ${regionID}` );
			if ( page.cells.length < CELL_INDEX_PAGE_SIZE ) {
				if ( onProgress ) onProgress( { phase: 'region-indexed', regionNumber, regionCount: selectedRegionIDs.length, cells: coordinates.length, pages: indexPages } );
				break;
			}
			if ( onProgress && indexPages % 16 === 0 ) onProgress( { phase: 'region-index-progress', regionNumber, regionCount: selectedRegionIDs.length, cells: coordinates.length, pages: indexPages } );
		}
		let processedCells = 0;
		let processedBatches = 0;
		for ( let offset = 0; offset < coordinates.length; offset += BATCH_SIZE ) {
			const batch = coordinates.slice( offset, offset + BATCH_SIZE );
			const batchURL = new URL( `/v1/regions/${regionID}/cells`, providerURL );
			batchURL.searchParams.set( 'size', String( cellSize ) );
			batchURL.searchParams.set( 'sourceInventory', '0' );
			batchURL.searchParams.set( 'payloadAssets', '1' );
			for ( const [ x, y, z ] of batch ) batchURL.searchParams.append( 'cell', `${x},${y},${z}` );
			const selected = await fetchJSON( fetchImpl, batchURL, undefined, revisions, requestTimeoutMs );
			if ( selected?.sourceRevision !== sourceRevision || selected.cellSizeMeters !== cellSize || ! Array.isArray( selected.cells ) || selected.cells.length > batch.length ) throw new Error( `Provider returned an invalid selected-cell response for region ${regionID}` );
			const requested = new Set( batch.map( values => values.join( ',' ) ) );
			for ( const cell of selected.cells ) {
				const key = [ cell?.x, cell?.y, cell?.z ].join( ',' );
				if ( ! requested.has( key ) || ! Array.isArray( cell.payloadAssets ) || cell.payloadAssets.length > 2 ) throw new Error( `Provider returned an unrequested cell or invalid payload list for region ${regionID}` );
				requested.delete( key );
				const payloads = new Set();
				for ( const reference of cell.payloadAssets ) {
					validateAssetReference( reference );
					if ( payloads.has( reference.payload ) ) throw new Error( `Provider repeated the ${reference.payload} payload for a cell` );
					payloads.add( reference.payload );
					if ( assets.has( reference.id ) ) {
						addGeneratedAsset( assets, sourceAssetIDs, reference );
						continue;
					}
					if ( await hasVerifiedDigestFile( assetsDirectory, reference.id, reference.bytes ) ) {
						addGeneratedAsset( assets, sourceAssetIDs, reference );
						continue;
					}
					const leaseURL = new URL( `/v1/regions/${regionID}/leases`, providerURL );
					leaseURL.searchParams.set( 'cell', `${cell.x},${cell.y},${cell.z},${cellSize}` );
					leaseURL.searchParams.set( 'payload', reference.payload );
					const lease = await fetchJSON( fetchImpl, leaseURL, { method: 'POST' }, revisions, requestTimeoutMs );
					if ( typeof lease?.leaseId !== 'string' || lease.leaseId.length < 16 || lease.leaseId.length > 256 ) throw new Error( 'Provider returned an invalid payload lease' );
					try {
						const payloadURL = new URL( `/v1/regions/${regionID}`, providerURL );
						payloadURL.searchParams.set( 'cell', `${cell.x},${cell.y},${cell.z},${cellSize}` );
						payloadURL.searchParams.set( 'payload', reference.payload );
						payloadURL.searchParams.set( 'lease', lease.leaseId );
						const bytes = await fetchAsset( fetchImpl, payloadURL, revisions, requestTimeoutMs );
						const digest = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
						if ( bytes.length !== reference.bytes || `sha256:${digest}` !== reference.id ) throw new Error( `Provider payload ${reference.id} failed its declared digest/size check` );
						await storeDigestFile( assetsDirectory, reference.id, bytes );
						addGeneratedAsset( assets, sourceAssetIDs, { id: reference.id, bytes: bytes.length, kind: reference.kind } );
					} finally {
						const releaseURL = new URL( `/v1/leases/${encodeURIComponent( lease.leaseId )}/release`, providerURL );
						await fetchImpl( releaseURL, { method: 'POST', signal: AbortSignal.timeout( 5000 ) } ).catch( () => {} );
					}
				}
				for ( const meshReference of localMeshLODRequests( cell ) ) {
					const asset = await fetchLocalMeshLODAsset( fetchImpl, providerURL, assetsDirectory, revisions, {
						regionID, cell, cellSize, ...meshReference,
					}, requestTimeoutMs );
					addGeneratedAsset( assets, sourceAssetIDs, asset, meshReference.sourceID );
				}
			}
			processedCells += batch.length;
			processedBatches ++;
			if ( onProgress && ( processedBatches % 16 === 0 || processedCells === coordinates.length ) ) onProgress( {
				phase: 'region-assets', regionNumber, regionCount: selectedRegionIDs.length,
				cells: processedCells, totalCells: coordinates.length, assets: assets.size,
			} );
		}
	}
	const inventory = {
		protocol: 'elsemesh.generated-assets/1',
		worldId,
		sourceRevision,
		cacheRevision,
		assets: [ ...assets.values() ].map( asset => ( {
			id: asset.id, bytes: asset.bytes, kind: asset.kind,
			...( asset.sourceIds.size ? { sourceIds: [ ...asset.sourceIds ].sort() } : {} ),
		} ) ).sort( ( left, right ) => left.id.localeCompare( right.id ) ),
	};
	if ( inventory.assets.length === 0 ) throw new Error( 'Provider contained no generated payload or local mesh LOD assets to export' );
	if ( inventoryFile ) {
		await mkdir( path.dirname( inventoryFile ), { recursive: true, mode: 0o700 } );
		const temporaryFile = `${inventoryFile}.${process.pid}.${randomBytes( 6 ).toString( 'hex' )}.tmp`;
		await writeFile( temporaryFile, `${JSON.stringify( inventory, null, 2 )}\n`, { mode: 0o600, flag: 'wx' } );
		await rename( temporaryFile, inventoryFile );
	}
	return inventory;
}

async function main() {
	const options = parseOptions( process.argv.slice( 2 ) );
	const regionIDs = options[ 'regions-file' ] ? parseWorldProviderRegionList( await readFile( options[ 'regions-file' ], 'utf8' ) ) : null;
	const inventory = await exportGeneratedWorldAssets( {
		provider: options.provider,
		assetsDirectory: options.assets,
		inventoryFile: options.inventory,
		regionIDs,
		requestTimeoutMs: options.requestTimeoutMs,
		onProgress: progress => {
			if ( progress.phase === 'selection' ) console.error( `Selected ${progress.selectedRegions} of ${progress.catalogRegions} provider regions.` );
			else if ( progress.phase === 'region-start' ) console.error( `Region ${progress.regionNumber}/${progress.regionCount}: indexing selected cells.` );
			else if ( progress.phase === 'region-index-progress' ) console.error( `Region ${progress.regionNumber}/${progress.regionCount}: indexed ${progress.cells} cells across ${progress.pages} pages.` );
			else if ( progress.phase === 'region-indexed' ) console.error( `Region ${progress.regionNumber}/${progress.regionCount}: indexed ${progress.cells} cells across ${progress.pages} pages; exporting payloads.` );
			else if ( progress.phase === 'region-assets' ) console.error( `Region ${progress.regionNumber}/${progress.regionCount}: checked ${progress.cells}/${progress.totalCells} cells; found ${progress.assets} unique assets.` );
		},
	} );
	console.log( `Exported ${inventory.assets.length} immutable payloads for ${inventory.worldId} at provider revision ${inventory.sourceRevision}.` );
}

if ( process.argv[ 1 ] && path.resolve( process.argv[ 1 ] ) === fileURLToPath( import.meta.url ) ) {
	main().catch( error => { console.error( error.message ); process.exitCode = 1; } );
}
