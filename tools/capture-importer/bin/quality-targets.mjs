export const HUMAN_REFERENCE_HEIGHT_METRES = 1.8;

const BASE_TRIANGLE_TARGETS = [ 75000, 22500, 8000 ];
const MAX_TRIANGLE_TARGETS = [ 180000, 50000, 12000 ];
const BASE_TEXTURE_CAPS = [ 2048, 1024, 512 ];
const MAX_TEXTURE_CAPS = [ 4096, 2048, 1024 ];
const BASE_LOD3_TRIANGLES = 1500;

/** Scale default asset detail for landmark-sized objects; preserve human-scale defaults. */
export function deriveQualityTargets( intendedHeightMetres ) {
	const height = Number( intendedHeightMetres );
	const qualityScale = Number.isFinite( height ) && height > HUMAN_REFERENCE_HEIGHT_METRES
		? height / HUMAN_REFERENCE_HEIGHT_METRES
		: 1;
	const lodTriangles = BASE_TRIANGLE_TARGETS.map( ( value, index ) => Math.min( MAX_TRIANGLE_TARGETS[ index ], Math.round( value * qualityScale ) ) );
	const textureCaps = BASE_TEXTURE_CAPS.map( ( value, index ) => Math.min( MAX_TEXTURE_CAPS[ index ], Math.round( value * qualityScale ) ) );
	if ( height >= 3 ) {
		lodTriangles.push( Math.min( 3000, Math.round( BASE_LOD3_TRIANGLES * qualityScale ) ) );
		textureCaps.push( 256 );
	}
	return {
		lodTriangles,
		textureCaps,
	};
}

export function deriveDefaultThresholds( lodCount ) {
	if ( lodCount === 3 ) return [ 0.45, 0.07 ];
	if ( lodCount === 4 ) return [ 0.45, 0.18, 0.07 ];
	return Array.from( { length: Math.max( 0, lodCount - 1 ) }, ( _, index ) => 0.45 / ( 2 ** index ) );
}

