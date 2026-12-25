import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

test( 'Sleeper topology findings remain an asset-free regression fixture', async () => {
	const fixture = JSON.parse( await readFile( resolve( 'test/fixtures/sleeper-audit-regression.json' ), 'utf8' ) );
	assert.equal( fixture.generatedAssetIncluded, false );
	assert.deepEqual( fixture.sourceAudit, {
		triangles: 999330, connectedComponents: 5, boundaryEdges: 5853,
		nonManifoldEdges: 56, boundaryChains: 106,
	} );
	const findings = Object.fromEntries( fixture.reviewedFindings.map( item => [ item.id, item ] ) );
	assert.equal( findings[ 'drapery-pinhole' ].classification, 'propose-for-review' );
	assert.equal( findings[ 'drapery-pinhole' ].approximateDiameterM, 0.04 );
	assert.equal( findings[ 'detached-under-forearm-scan-fragment' ].componentTriangles, 164 );
	assert.equal( findings[ 'arm-body-chair-gaps' ].classification, 'leave' );
	assert.equal( findings[ 'plinth-underside' ].classification, 'leave' );
} );
