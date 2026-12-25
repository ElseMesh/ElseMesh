import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveDefaultThresholds, deriveQualityTargets } from '../bin/quality-targets.mjs';

test( 'human-scale defaults stay stable and intended landmark height raises quality targets', () => {
	assert.deepEqual( deriveQualityTargets( 1.8 ), {
		lodTriangles: [ 75000, 22500, 8000 ],
		textureCaps: [ 2048, 1024, 512 ],
	} );
	assert.deepEqual( deriveQualityTargets( 1.2 ), deriveQualityTargets( 1.8 ) );
	assert.deepEqual( deriveQualityTargets( 4 ), {
		lodTriangles: [ 166667, 50000, 12000, 3000 ],
		textureCaps: [ 4096, 2048, 1024, 256 ],
	} );
	assert.deepEqual( deriveDefaultThresholds( 3 ), [ 0.45, 0.07 ] );
	assert.deepEqual( deriveDefaultThresholds( 4 ), [ 0.45, 0.18, 0.07 ] );
} );
