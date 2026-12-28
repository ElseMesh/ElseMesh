const DEFAULT_CACHE_BYTES = 128 * 1024 * 1024;
const MIN_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const CACHE_BYTES_PER_GIB = 64 * 1024 * 1024;

export function worldAssetMemoryCacheBudgetBytes( deviceMemory = globalThis.navigator?.deviceMemory ) {
	if ( ! Number.isFinite( deviceMemory ) || deviceMemory <= 0 ) return DEFAULT_CACHE_BYTES;
	return Math.min( MAX_CACHE_BYTES, Math.max( MIN_CACHE_BYTES, Math.floor( deviceMemory * CACHE_BYTES_PER_GIB ) ) );
}

export function worldAssetImportanceRank( importance, fallback = 4 ) {
	if ( importance === 'visible' ) return 1;
	if ( importance === 'nearby' ) return 2;
	if ( importance === 'background' ) return 3;
	return fallback;
}

export class PriorityAssetCache extends Map {
	constructor( budgetBytes = worldAssetMemoryCacheBudgetBytes() ) {
		super();
		if ( ! Number.isSafeInteger( budgetBytes ) || budgetBytes < 0 ) throw new RangeError( 'Asset cache budget must be a non-negative safe integer' );
		this.budgetBytes = budgetBytes;
		this.cachedBytes = 0;
		this.priorityRanks = new Map();
	}

	get( assetID, priorityRank = undefined ) {
		if ( ! super.has( assetID ) ) return undefined;
		const bytes = super.get( assetID );
		const currentRank = this.priorityRanks.get( assetID ) ?? 4;
		if ( Number.isSafeInteger( priorityRank ) && priorityRank >= 0 && priorityRank <= 4 ) this.priorityRanks.set( assetID, Math.min( currentRank, priorityRank ) );
		super.delete( assetID );
		super.set( assetID, bytes );
		return bytes;
	}

	set( assetID, bytes, priorityRank = 4 ) {
		if ( typeof assetID !== 'string' || ! assetID || ! ( bytes instanceof Uint8Array ) || ! Number.isSafeInteger( priorityRank ) || priorityRank < 0 || priorityRank > 4 ) throw new TypeError( 'Invalid priority asset cache entry' );
		const existing = super.get( assetID );
		if ( existing === bytes ) {
			this.priorityRanks.set( assetID, Math.min( this.priorityRanks.get( assetID ) ?? 4, priorityRank ) );
			super.delete( assetID );
			super.set( assetID, bytes );
			return this;
		}
		if ( bytes.byteLength > this.budgetBytes ) return this;
		const incomingRank = Math.min( this.priorityRanks.get( assetID ) ?? 4, priorityRank );
		const requiredBytes = this.cachedBytes - ( existing?.byteLength || 0 ) + bytes.byteLength - this.budgetBytes;
		if ( requiredBytes > 0 ) {
			const candidates = [ ...this.keys() ].map( ( candidateID, index ) => ( {
				candidateID, index, rank: this.priorityRanks.get( candidateID ) ?? 4, bytes: super.get( candidateID ).byteLength,
			} ) ).filter( candidate => candidate.candidateID !== assetID && candidate.rank > incomingRank )
				.sort( ( a, b ) => b.rank - a.rank || a.index - b.index );
			const victims = [];
			let reclaimableBytes = 0;
			for ( const candidate of candidates ) {
				victims.push( candidate.candidateID );
				reclaimableBytes += candidate.bytes;
				if ( reclaimableBytes >= requiredBytes ) break;
			}
			if ( reclaimableBytes < requiredBytes ) return this;
			for ( const victimID of victims ) this.delete( victimID );
		}
		if ( existing ) {
			super.delete( assetID );
			this.cachedBytes -= existing.byteLength;
		}
		super.set( assetID, bytes );
		this.priorityRanks.set( assetID, incomingRank );
		this.cachedBytes += bytes.byteLength;
		return this;
	}

	delete( assetID ) {
		const bytes = super.get( assetID );
		if ( bytes ) this.cachedBytes -= bytes.byteLength;
		this.priorityRanks.delete( assetID );
		return super.delete( assetID );
	}

	clear() {
		super.clear();
		this.priorityRanks.clear();
		this.cachedBytes = 0;
	}
}
