import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exportGeneratedWorldAssets, parseWorldProviderRegionList, validateLoopbackProviderURL } from '../tools/export-world-provider-cdn-assets.mjs';
import { localMeshLODAssetID } from '../src/network/LocalRegionStaticModels.js';

const root = process.env.PREFIX ? path.join( process.env.PREFIX, 'tmp' ) : '/var/tmp';
const directory = await mkdtemp( path.join( root, 'elsemesh-provider-cdn-export-' ) );
try {
	const assetsDirectory = path.join( directory, 'assets' );
	const inventoryFile = path.join( directory, 'generated-assets.json' );
	const payload = Buffer.from( 'selected provider payload' );
	const digest = createHash( 'sha256' ).update( payload ).digest( 'hex' );
	const meshPayload = Buffer.from( 'selected local mesh LOD payload' );
	const meshDigest = createHash( 'sha256' ).update( meshPayload ).digest( 'hex' );
	const meshAssetID = localMeshLODAssetID( '/Game/Selected Mesh', '', 0 );
	const worldId = 'elsemesh:0123456789abcdef';
	const sourceRevision = 'source-revision-test';
	const cacheRevision = 'source-revision-test:converter-test';
	const regionID = 'a'.repeat( 64 );
	const indexedCells = Array.from( { length: 513 }, ( _, x ) => ( { x, y: 1, z: 2 } ) );
	const requests = [];
	const progress = [];
	const provider = async ( url, init = {} ) => {
		const parsed = new URL( url );
		const requestHeaders = new Headers( init.headers );
		requests.push( { url: parsed, method: init.method || 'GET', range: requestHeaders.get( 'Range' ) } );
		const headers = new Headers( {
			'X-ElseMesh-World-ID': worldId,
			'X-ElseMesh-Source-Revision': sourceRevision,
			'X-ElseMesh-Cache-Revision': cacheRevision,
		} );
		if ( parsed.pathname === '/v1/descriptor' ) return new Response( JSON.stringify( {
			schema: 'elsemesh.dynamic-region-provider/1', readOnly: true, worldId, sourceRevision, cacheRevision,
			entrySelection: { previewRegion: { cellSizeMeters: 16 } },
		} ), { headers } );
		if ( parsed.pathname === '/v1/regions' ) return new Response( JSON.stringify( { sourceRevision, regions: [ { id: regionID } ] } ), { headers } );
		if ( parsed.pathname === `/v1/regions/${regionID}/cells` && parsed.searchParams.get( 'indexOnly' ) === '1' ) {
			const offset = Number( parsed.searchParams.get( 'offset' ) );
			const limit = Number( parsed.searchParams.get( 'limit' ) );
			return new Response( JSON.stringify( {
				sourceRevision, cellSizeMeters: 16, cells: indexedCells.slice( offset, offset + limit ),
			} ), { headers } );
		}
		if ( parsed.pathname === `/v1/regions/${regionID}/cells` && parsed.searchParams.get( 'payloadAssets' ) === '1' ) {
			const cells = parsed.searchParams.getAll( 'cell' ).map( value => {
				const [ x, y, z ] = value.split( ',' ).map( Number );
				return {
					x, y, z,
					payloadAssets: x === 512 ? [ { payload: 'visual', id: `sha256:${digest}`, bytes: payload.length, kind: 'glb' } ] : [],
					meshLods: x === 512 ? [
						{ staticMeshPath: '/Game/Selected Mesh', lods: [ { index: 0, usable: true } ] },
						{ staticMeshPath: '/Game/Spline Mesh', lods: [ { index: 0, usable: true } ] },
					] : [],
					visualInstances: x === 512 ? [
						{ isSplineMesh: false, staticMeshPath: '/Game/Selected Mesh', componentPath: '/Game/Selected Component', materialOverrideKey: '' },
						{ isSplineMesh: true, staticMeshPath: '/Game/Spline Mesh', componentPath: '/Game/Spline Component', materialOverrideKey: '' },
					] : [],
				};
			} );
			return new Response( JSON.stringify( { sourceRevision, cellSizeMeters: 16, cells } ), { headers } );
		}
		if ( parsed.pathname === `/v1/regions/${regionID}/leases` && init.method === 'POST' ) return new Response( JSON.stringify( { leaseId: '0123456789abcdef' } ), { headers } );
		if ( parsed.pathname === `/v1/regions/${regionID}` && requestHeaders.get( 'Range' ) === 'bytes=0-0' ) {
			const lodBytes = parsed.searchParams.has( 'mesh' ) ? meshPayload : payload;
			const lodDigest = parsed.searchParams.has( 'mesh' ) ? meshDigest : digest;
			const meshHeaders = new Headers( headers );
			meshHeaders.set( 'Content-Length', '1' );
			meshHeaders.set( 'Content-Range', `bytes 0-0/${lodBytes.length}` );
			meshHeaders.set( 'ETag', `"sha256-${lodDigest}"` );
			return new Response( lodBytes.subarray( 0, 1 ), { status: 206, headers: meshHeaders } );
		}
		if ( parsed.pathname === `/v1/regions/${regionID}` ) return new Response( parsed.searchParams.has( 'mesh' ) ? meshPayload : payload, { headers } );
		if ( parsed.pathname === '/v1/leases/0123456789abcdef/release' ) return new Response( null, { status: 204, headers } );
		return new Response( 'missing mock route', { status: 404, headers } );
	};
	const inventory = await exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory, inventoryFile, fetchImpl: provider,
		onProgress: event => progress.push( event ),
	} );
	assert.deepEqual( inventory, {
		protocol: 'elsemesh.generated-assets/1', worldId, sourceRevision, cacheRevision,
		assets: [
			{ id: `sha256:${digest}`, bytes: payload.length, kind: 'glb' },
			{ id: `sha256:${meshDigest}`, bytes: meshPayload.length, kind: 'glb', sourceIds: [ meshAssetID ] },
		].sort( ( left, right ) => left.id.localeCompare( right.id ) ),
	} );
	assert.deepEqual( await readFile( path.join( assetsDirectory, digest ) ), payload );
	assert.deepEqual( await readFile( path.join( assetsDirectory, meshDigest ) ), meshPayload );
	assert.deepEqual( JSON.parse( await readFile( inventoryFile, 'utf8' ) ), inventory );
	assert.ok( requests.some( request => request.url.searchParams.get( 'payloadAssets' ) === '1' ) );
	assert.deepEqual( requests.filter( request => request.url.searchParams.get( 'indexOnly' ) === '1' ).map( request => request.url.searchParams.get( 'offset' ) ), [ '0', '64', '128', '192', '256', '320', '384', '448', '512' ], 'the exporter pages cell indexes in small bounded batches without exposing a total count' );
	assert.equal( requests.filter( request => request.url.searchParams.get( 'indexOnly' ) === '1' )[ 0 ].url.searchParams.get( 'limit' ), '64', 'index pages stay small so providers can answer quickly' );
	assert.deepEqual( progress.find( event => event.phase === 'selection' ), { phase: 'selection', selectedRegions: 1, catalogRegions: 1 } );
	assert.deepEqual( progress.find( event => event.phase === 'region-indexed' ), { phase: 'region-indexed', regionNumber: 1, regionCount: 1, cells: 513, pages: 9 } );
	assert.deepEqual( progress.filter( event => event.phase === 'region-assets' ).at( -1 ), { phase: 'region-assets', regionNumber: 1, regionCount: 1, cells: 513, totalCells: 513, assets: 2 } );
	assert.ok( requests.some( request => request.range === 'bytes=0-0' ), 'mesh LOD discovery reads one byte to obtain the provider ETag and total length' );
	assert.ok( requests.some( request => request.range === null && request.url.searchParams.has( 'mesh' ) ), 'a new mesh LOD is downloaded and verified after the range probe' );
	assert.equal( requests.some( request => request.url.searchParams.get( 'mesh' ) === '/Game/Spline Component' ), false, 'spline-deformed instances stay in region payloads and are not exported as reusable static LODs' );
	assert.ok( requests.some( request => request.method === 'POST' && request.url.pathname.endsWith( '/release' ) ) );
	const resumeRequestStart = requests.length;
	const resumedInventory = await exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory, inventoryFile, fetchImpl: provider,
	} );
	assert.deepEqual( resumedInventory, inventory, 'an interrupted export can rebuild its inventory from previously verified digest files' );
	assert.equal( requests.slice( resumeRequestStart ).some( request => request.method === 'GET' && request.url.pathname === `/v1/regions/${regionID}` && request.range === null ), false, 'resume does not redownload already verified payload or mesh LOD bytes' );
	await writeFile( path.join( assetsDirectory, digest ), 'incomplete interrupted payload' );
	const repairRequestStart = requests.length;
	await exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory, inventoryFile, fetchImpl: provider,
	} );
	assert.ok( requests.slice( repairRequestStart ).some( request => request.method === 'POST' ), 'resume replaces an incomplete regular file by downloading and verifying the expected bytes' );
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory, requestTimeoutMs: 999, fetchImpl: provider,
	} ), /request timeout/, 'request timeouts are bounded and validated before provider access' );
	const timeoutProvider = async () => { throw new DOMException( 'Mock request exceeded its deadline', 'TimeoutError' ); };
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'timeout-assets' ),
		requestTimeoutMs: 1_000, fetchImpl: timeoutProvider,
	} ), /GET \/v1\/descriptor timed out after 1000 ms/, 'timeouts identify the provider request that exceeded the configured bound' );
	const staleProvider = async ( url, init ) => {
		const response = await provider( url, init );
		const headers = new Headers( response.headers );
		if ( new URL( url ).pathname === '/v1/regions' ) headers.set( 'X-ElseMesh-Cache-Revision', 'stale-cache' );
		return new Response( await response.arrayBuffer(), { status: response.status, headers } );
	};
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'stale-assets' ), fetchImpl: staleProvider,
	} ), /pinned world or cache revision/, 'the exporter rejects a provider that changed its pinned cache revision' );
	const mismatchedPayloadProvider = async ( url, init ) => {
		const response = await provider( url, init );
		if ( new URL( url ).pathname === `/v1/regions/${regionID}` && init?.method !== 'HEAD' ) return new Response( 'changed bytes', { headers: response.headers } );
		return response;
	};
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'mismatched-assets' ), fetchImpl: mismatchedPayloadProvider,
	} ), /failed its declared digest\/size check/, 'the exporter rejects payload bytes that do not match selected-cell references' );
	const regionIDs = Array.from( { length: 2049 }, ( _, index ) => index.toString( 16 ).padStart( 64, '0' ) );
	let visitedRegionCount = 0;
	const wideCatalogProvider = async url => {
		const parsed = new URL( url );
		const headers = new Headers( {
			'X-ElseMesh-World-ID': worldId,
			'X-ElseMesh-Source-Revision': sourceRevision,
			'X-ElseMesh-Cache-Revision': cacheRevision,
		} );
		if ( parsed.pathname === '/v1/descriptor' ) return new Response( JSON.stringify( {
			schema: 'elsemesh.dynamic-region-provider/1', readOnly: true, worldId, sourceRevision, cacheRevision,
			entrySelection: { previewRegion: { cellSizeMeters: 16 } },
		} ), { headers } );
		if ( parsed.pathname === '/v1/regions' ) return new Response( JSON.stringify( { sourceRevision, regions: regionIDs.map( id => ( { id } ) ) } ), { headers } );
		if ( /^\/v1\/regions\/[0-9a-f]{64}\/cells$/.test( parsed.pathname ) ) {
			visitedRegionCount ++;
			return new Response( JSON.stringify( { sourceRevision, cellSizeMeters: 16, cells: [] } ), { headers } );
		}
		return new Response( 'missing mock route', { status: 404, headers } );
	};
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'wide-catalog-assets' ), fetchImpl: wideCatalogProvider,
	} ), /no generated payload or local mesh LOD assets/, 'the exporter accepts catalogs larger than the old 2048-region cap' );
	assert.equal( visitedRegionCount, 2049, 'the exporter checks each region in a catalog above the old cap' );
	assert.deepEqual( parseWorldProviderRegionList( `# owner-selected entry areas\n${regionIDs[ 0 ]}\n${regionIDs[ 1 ]}\n` ), regionIDs.slice( 0, 2 ), 'the owner region list accepts comments and canonical IDs' );
	assert.throws( () => parseWorldProviderRegionList( `${regionIDs[ 0 ]}\n${regionIDs[ 0 ]}` ), /unique/, 'the owner region list rejects duplicates' );
	visitedRegionCount = 0;
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'selected-regions-assets' ),
		regionIDs: [ regionIDs[ 1 ] ], fetchImpl: wideCatalogProvider,
	} ), /no generated payload or local mesh LOD assets/, 'the exporter accepts an explicit owner-selected region scope' );
	assert.equal( visitedRegionCount, 1, 'a selected-region export does not scan every provider region' );
	await assert.rejects( exportGeneratedWorldAssets( {
		provider: 'http://127.0.0.1:41234/', assetsDirectory: path.join( directory, 'unknown-region-assets' ),
		regionIDs: [ 'f'.repeat( 64 ) ], fetchImpl: wideCatalogProvider,
	} ), /absent from the pinned provider catalog/, 'the exporter rejects an owner-selected region outside the pinned catalog' );
	assert.throws( () => validateLoopbackProviderURL( 'http://example.org:41234/' ), /loopback/ );
	console.log( 'Provider CDN exporter pins revisions, verifies payload bytes, and writes the operator inventory.' );
} finally {
	await rm( directory, { recursive: true, force: true } );
}
