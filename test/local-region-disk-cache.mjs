import assert from 'node:assert/strict';
import { LocalRegionDiskCache } from '../src/network/LocalRegionDiskCache.js';

const files = new Map();
let quota = 4 * 1024 ** 3;
let baseUsage = 0;
let metadataFileReads = 0;

class MemoryFileHandle {
	constructor( name ) { this.name = name; }
	async getFile() {
		if ( this.name.endsWith( '.meta' ) ) metadataFileReads ++;
		if ( ! files.has( this.name ) ) throw new DOMException( 'Not found', 'NotFoundError' );
		const contents = files.get( this.name );
		return new Blob( [ contents ] );
	}
	async createWritable() {
		let pending = new Uint8Array();
		return {
			write: async contents => {
				pending = typeof contents === 'string' ? new TextEncoder().encode( contents ) : new Uint8Array( contents );
			},
			close: async () => files.set( this.name, pending ),
			abort: async () => {},
		};
	}
}

class MemoryDirectoryHandle {
	async getDirectoryHandle() { return this; }
	async getFileHandle( name ) { return new MemoryFileHandle( name ); }
	async removeEntry( name ) { files.delete( name ); }
	async * entries() {
		for ( const name of files.keys() ) yield [ name, new MemoryFileHandle( name ) ];
	}
}

const originalNavigator = Object.getOwnPropertyDescriptor( globalThis, 'navigator' );
const openedCaches = [];
const storage = {
	getDirectory: async () => new MemoryDirectoryHandle(),
	estimate: async () => ( { quota, usage: baseUsage + [ ...files.entries() ].filter( ( [ name ] ) => name.endsWith( '.bin' ) ).reduce( ( total, [ , value ] ) => total + value.byteLength, 0 ) } ),
};
Object.defineProperty( globalThis, 'navigator', { configurable: true, value: { storage } } );

try {
	const bytes = new TextEncoder().encode( 'validated local region bytes' );
	const digest = Buffer.from( await crypto.subtle.digest( 'SHA-256', bytes ) ).toString( 'hex' );
	const cache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'revision-1' } );
	openedCaches.push( cache );
	assert.ok( cache, 'OPFS cache opens when storage APIs are available' );
	assert.equal( await cache.put( 'cell-1:visual', bytes, digest ), true );
	assert.deepEqual( await cache.get( 'cell-1:visual' ), bytes );
	await new Promise( resolve => setTimeout( resolve, 1100 ) );
	assert.ok( files.has( 'index.json' ), 'cache writes a compact metadata index after content is stored' );
	const oldRankID = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'pre-release-schema-2-cache-entry' ) ) ).toString( 'hex' );
	const oldRankMetadata = { schema: 2, id: oldRankID, bytes: 8, digest: null, cachedAt: Date.now(), lastUsed: Date.now(), priorityRank: 2 };
	files.set( `${oldRankID}.meta`, new TextEncoder().encode( JSON.stringify( oldRankMetadata ) ) );
	files.set( `${oldRankID}.bin`, new Uint8Array( 8 ) );
	const oldIndex = JSON.parse( new TextDecoder().decode( files.get( 'index.json' ) ) );
	oldIndex.entries.push( oldRankMetadata );
	files.set( 'index.json', new TextEncoder().encode( JSON.stringify( oldIndex ) ) );
	const noLegacyCache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'revision-1' } );
	openedCaches.push( noLegacyCache );
	await noLegacyCache.ready;
	assert.equal( noLegacyCache.entries.has( oldRankID ), false, 'pre-release schema-2 cache metadata is discarded instead of interpreting portal-preview ranks' );
	assert.equal( files.has( `${oldRankID}.meta` ), false, 'discarded rank metadata and its disposable cache bytes are removed' );
	const readsBeforeIndexedOpen = metadataFileReads;
	const indexedCache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'revision-3' } );
	openedCaches.push( indexedCache );
	await indexedCache.ready;
	assert.equal( metadataFileReads, readsBeforeIndexedOpen, 'a valid cache index avoids reading every per-entry metadata file on startup' );

	const pendingID = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0pending-index-write' ) ) ).toString( 'hex' );
	assert.equal( await cache.put( 'pending-index-write', bytes, digest ), true );
	await new Promise( resolve => setTimeout( resolve, 1100 ) );
	const delayedIndex = JSON.parse( new TextDecoder().decode( files.get( 'index.json' ) ) );
	assert.equal( delayedIndex.entries.some( entry => entry.id === pendingID ), false, 'cache writes coalesce index snapshots after the first recent write' );
	assert.ok( files.has( `${pendingID}.meta` ), 'per-entry metadata persists immediately while the rebuildable index is delayed' );
	clearTimeout( cache.indexWriteTimer );
	cache.indexWriteTimer = null;

	const deltaBytes = new TextEncoder().encode( 'recovered from a write after the last index snapshot' );
	const deltaId = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0interrupted-write' ) ) ).toString( 'hex' );
	files.set( `${deltaId}.bin`, deltaBytes );
	files.set( `${deltaId}.meta`, new TextEncoder().encode( JSON.stringify( { schema: 3, id: deltaId, bytes: deltaBytes.byteLength, digest: null, cachedAt: Date.now(), lastUsed: Date.now() } ) ) );
	const readsBeforeDeltaOpen = metadataFileReads;
	const recoveredCache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'revision-1' } );
	openedCaches.push( recoveredCache );
	await recoveredCache.ready;
	assert.equal( metadataFileReads, readsBeforeDeltaOpen + 2, 'startup reads only metadata added after the saved index' );
	assert.deepEqual( await recoveredCache.get( 'interrupted-write' ), deltaBytes, 'a valid entry written after the last index snapshot is recovered' );
	files.delete( `${deltaId}.bin` );
	files.delete( `${deltaId}.meta` );

	const changedRevision = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'revision-2' } );
	openedCaches.push( changedRevision );
	assert.equal( await changedRevision.get( 'cell-1:visual' ), null, 'cache revisions do not share cached bytes' );

	const dataName = [ ...files.keys() ].find( name => name.endsWith( '.bin' ) );
	files.set( dataName, new TextEncoder().encode( 'corrupt data' ) );
	assert.equal( await cache.get( 'cell-1:visual' ), null, 'corrupt disk entries are rejected and evicted' );
	const corruptId = dataName.slice( 0, - 4 );
	assert.equal( files.has( `${corruptId}.bin` ) || files.has( `${corruptId}.meta` ), false, 'corrupt payload and metadata files are removed while unrelated cache entries remain' );

	const publicCache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:public-content', cacheRevision: 'revision-public' } );
	openedCaches.push( publicCache );
	assert.equal( await publicCache.put( 'public-sha256-asset', bytes, digest, 1, true ), true, 'explicitly public immutable assets enter the persistent cache' );
	const publicCacheID = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:public-content\0revision-public\0public-sha256-asset' ) ) ).toString( 'hex' );
	const publicCacheMetadata = publicCache.entries.get( publicCacheID );
	publicCacheMetadata.cachedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
	files.set( `${publicCacheID}.meta`, new TextEncoder().encode( JSON.stringify( publicCacheMetadata ) ) );
	const publicIndex = JSON.parse( new TextDecoder().decode( files.get( 'index.json' ) ) );
	const publicIndexMetadata = publicIndex.entries.find( metadata => metadata.id === publicCacheID );
	if ( publicIndexMetadata ) publicIndexMetadata.cachedAt = publicCacheMetadata.cachedAt;
	files.set( 'index.json', new TextEncoder().encode( JSON.stringify( publicIndex ) ) );
	assert.deepEqual( await publicCache.get( 'public-sha256-asset' ), bytes, 'public immutable content has no 30-day age expiry' );
	const publicCacheReload = await LocalRegionDiskCache.open( { worldId: 'elsemesh:public-content', cacheRevision: 'revision-public' } );
	openedCaches.push( publicCacheReload );
	assert.deepEqual( await publicCacheReload.get( 'public-sha256-asset' ), bytes, 'public immutable retention survives a cache reopen after 30 days' );
	for ( const current of [ publicCache, publicCacheReload ] ) if ( current.indexWriteTimer !== null ) {
		clearTimeout( current.indexWriteTimer );
		current.indexWriteTimer = null;
	}
	files.delete( `${publicCacheID}.bin` );
	files.delete( `${publicCacheID}.meta` );
	publicIndex.entries = publicIndex.entries.filter( metadata => metadata.id !== publicCacheID );
	files.set( 'index.json', new TextEncoder().encode( JSON.stringify( publicIndex ) ) );

	const oldCacheTime = Date.now() - 25 * 60 * 60 * 1000;
	for ( const [ id, metadata ] of cache.entries ) {
		metadata.cachedAt = oldCacheTime;
		files.set( `${id}.meta`, new TextEncoder().encode( JSON.stringify( metadata ) ) );
	}
	quota = 1024 ** 3;
	baseUsage = quota - 512 * 1024 ** 2 - 8;
	cache.nextEstimateAt = 0;
	const smallAsset = new TextEncoder().encode( '1234' );
	const smallDigest = Buffer.from( await crypto.subtle.digest( 'SHA-256', smallAsset ) ).toString( 'hex' );
	assert.equal( await cache.put( 'lru-a', smallAsset, smallDigest ), true );
	await new Promise( resolve => setTimeout( resolve, 2 ) );
	assert.equal( await cache.put( 'lru-b', smallAsset, smallDigest ), true );
	const lruBId = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0lru-b' ) ) ).toString( 'hex' );
	const lruBMetadata = JSON.parse( new TextDecoder().decode( files.get( `${lruBId}.meta` ) ) );
	lruBMetadata.cachedAt = oldCacheTime;
	files.set( `${lruBId}.meta`, new TextEncoder().encode( JSON.stringify( lruBMetadata ) ) );
	cache.entries.get( lruBId ).cachedAt = oldCacheTime;
	assert.deepEqual( await cache.get( 'lru-a' ), smallAsset, 'cache reads refresh least-recently-used order' );
	const lruAId = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0lru-a' ) ) ).toString( 'hex' );
	const lruAMetadataName = `${lruAId}.meta`;
	const oldLastUsed = Date.now() - 60000;
	const oldMetadata = JSON.parse( new TextDecoder().decode( files.get( lruAMetadataName ) ) );
	oldMetadata.lastUsed = oldLastUsed;
	files.set( lruAMetadataName, new TextEncoder().encode( JSON.stringify( oldMetadata ) ) );
	cache.entries.get( lruAId ).lastUsed = oldLastUsed;
	assert.equal( await cache.touch( 'lru-a' ), true, 'a RAM hit can refresh disk-cache recency without reading the payload' );
	assert.ok( JSON.parse( new TextDecoder().decode( files.get( lruAMetadataName ) ) ).lastUsed > oldLastUsed + 30000, 'a stale disk LRU timestamp is persisted when its entry is reused from RAM' );
	assert.equal( await cache.put( 'lru-c', smallAsset, smallDigest ), true );
	assert.deepEqual( await cache.get( 'lru-a' ), smallAsset, 'the recently used entry remains in the cache' );
	assert.equal( await cache.get( 'lru-b' ), null, 'the least recently used entry is evicted to meet the quota-derived budget' );
	assert.deepEqual( await cache.get( 'lru-c' ), smallAsset );
	baseUsage = quota - 512 * 1024 ** 2 - 4;
	cache.nextEstimateAt = 0;
	assert.equal( await cache.put( 'lru-d', smallAsset, smallDigest ), false, 'cache refuses new data instead of evicting entries younger than 24 hours' );
	assert.deepEqual( await cache.get( 'lru-a' ), smallAsset, 'a recent entry survives a quota trim when no 24-hour-old entry is available' );
	assert.deepEqual( await cache.get( 'lru-c' ), smallAsset, 'all entries younger than 24 hours are retained by app-driven eviction' );
	const lruCId = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0lru-c' ) ) ).toString( 'hex' );
	const lruCMetadata = JSON.parse( new TextDecoder().decode( files.get( `${lruCId}.meta` ) ) );
	lruCMetadata.cachedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
	files.set( `${lruCId}.meta`, new TextEncoder().encode( JSON.stringify( lruCMetadata ) ) );
	cache.entries.get( lruCId ).cachedAt = lruCMetadata.cachedAt;
	assert.equal( await cache.get( 'lru-c' ), null, 'entries older than the 30-day retention cap are evicted even when recently used' );
	quota = 4 * 1024 ** 3;
	baseUsage = 0;
	cache.nextEstimateAt = 0;
	const sourceTexture = new TextEncoder().encode( 'source-identified texture bytes' );
	assert.equal( await cache.put( 'source:fixture-texture', sourceTexture, null ), true );
	assert.deepEqual( await cache.get( 'source:fixture-texture' ), sourceTexture, 'source-identified texture ranges can be cached without a payload digest' );
	const sourceTextureID = Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( 'elsemesh:private-content\0revision-1\0source:fixture-texture' ) ) ).toString( 'hex' );
	assert.equal( JSON.parse( new TextDecoder().decode( files.get( `${sourceTextureID}.meta` ) ) ).digest, null, 'opaque texture cache entries omit payload digest metadata' );

	for ( const openedCache of openedCaches ) {
		if ( openedCache?.indexWriteTimer !== null ) clearTimeout( openedCache.indexWriteTimer );
		if ( openedCache ) openedCache.indexWriteTimer = null;
	}
	files.clear();
	const priorityCache = await LocalRegionDiskCache.open( { worldId: 'elsemesh:private-content', cacheRevision: 'priority-test' } );
	openedCaches.push( priorityCache );
	await priorityCache.ready;
	quota = 1024 ** 3;
	baseUsage = quota - 512 * 1024 ** 2 - 8;
	priorityCache.nextEstimateAt = 0;
	const priorityBytes = new TextEncoder().encode( '1234' );
	const priorityDigest = Buffer.from( await crypto.subtle.digest( 'SHA-256', priorityBytes ) ).toString( 'hex' );
	assert.equal( await priorityCache.put( 'current-visible', priorityBytes, priorityDigest, 2 ), true );
	assert.equal( await priorityCache.put( 'background-prefetch', priorityBytes, priorityDigest, 4 ), true );
	const priorityIDs = new Map( [ 'current-visible', 'background-prefetch', 'background-next' ].map( assetId => [ assetId, '' ] ) );
	for ( const assetId of priorityIDs.keys() ) priorityIDs.set( assetId, Buffer.from( await crypto.subtle.digest( 'SHA-256', new TextEncoder().encode( `elsemesh:private-content\0priority-test\0${assetId}` ) ) ).toString( 'hex' ) );
	const evictableAt = Date.now() - 25 * 60 * 60 * 1000;
	for ( const assetId of [ 'current-visible', 'background-prefetch' ] ) {
		const id = priorityIDs.get( assetId );
		const metadata = priorityCache.entries.get( id );
		metadata.cachedAt = evictableAt;
		files.set( `${id}.meta`, new TextEncoder().encode( JSON.stringify( metadata ) ) );
	}
	assert.equal( await priorityCache.put( 'background-next', priorityBytes, priorityDigest, 4 ), true, 'background prefetches can replace equally low-priority cached data' );
	assert.ok( files.has( `${priorityIDs.get( 'current-visible' )}.bin` ), 'a background prefetch cannot evict current visible content' );
	assert.equal( files.has( `${priorityIDs.get( 'background-prefetch' )}.bin` ), false, 'lower-priority cached content is evicted first' );
	const visibleMetadata = JSON.parse( new TextDecoder().decode( files.get( `${priorityIDs.get( 'current-visible' )}.meta` ) ) );
	assert.equal( visibleMetadata.priorityRank, 2, 'cache importance is persisted with the asset' );
	const nextID = priorityIDs.get( 'background-next' );
	const nextMetadata = priorityCache.entries.get( nextID );
	nextMetadata.cachedAt = evictableAt;
	files.set( `${nextID}.meta`, new TextEncoder().encode( JSON.stringify( nextMetadata ) ) );
	const tooLargeBackground = new TextEncoder().encode( '12345678' );
	assert.equal( await priorityCache.put( 'oversized-background', tooLargeBackground, null, 4 ), false, 'low-priority data is declined when fitting it would require evicting more important content' );
	assert.ok( files.has( `${priorityIDs.get( 'current-visible' )}.bin` ), 'higher-priority content survives rejected background admission' );
	const expiredVisibleID = priorityIDs.get( 'current-visible' );
	const expiredVisibleMetadata = priorityCache.entries.get( expiredVisibleID );
	expiredVisibleMetadata.cachedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
	files.set( `${expiredVisibleID}.meta`, new TextEncoder().encode( JSON.stringify( expiredVisibleMetadata ) ) );
	assert.equal( await priorityCache.put( 'current-visible', priorityBytes, priorityDigest, 2 ), true, 'redownloading an expired immutable object refreshes its retention time' );
	assert.ok( priorityCache.entries.get( expiredVisibleID ).cachedAt > Date.now() - 60_000, 'a successful rewrite starts a fresh retention window' );
	priorityCache.entries.get( expiredVisibleID ).cachedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
	files.set( `${expiredVisibleID}.meta`, new TextEncoder().encode( JSON.stringify( priorityCache.entries.get( expiredVisibleID ) ) ) );
	assert.equal( await priorityCache.put( 'replacement-background', tooLargeBackground, null, 4 ), true, 'expired visible content is evicted before it can block a new background object' );
	assert.equal( files.has( `${expiredVisibleID}.bin` ), false, 'expired high-priority content no longer occupies the cache indefinitely' );
	console.log( 'local region disk cache tests passed' );
} finally {
	for ( const cache of openedCaches ) if ( cache?.indexWriteTimer !== null ) clearTimeout( cache.indexWriteTimer );
	if ( originalNavigator ) Object.defineProperty( globalThis, 'navigator', originalNavigator );
	else delete globalThis.navigator;
}
