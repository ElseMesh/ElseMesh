import assert from 'node:assert/strict';
import { hasWorldEntryCoarseCoverage } from '../src/network/WorldStreaming.js';

const staticComponent = id => ( { id, type: 'elsemesh.static-model-instance-set/1' } );
const component = id => ( { id, type: 'elsemesh.fixture/1' } );
const staticRuntime = ( done, total ) => ( { coarseViewProgress: () => ( { done, total } ) } );

const first = staticComponent( 'first' );
const second = staticComponent( 'second' );
const installed = new Set( [ first.id, second.id ] );
const runtimes = new Map( [ [ first.id, staticRuntime( 0, 3 ) ], [ second.id, staticRuntime( 0, 2 ) ] ] );

assert.equal( hasWorldEntryCoarseCoverage( [ first, second ], installed, runtimes ), false,
	'entry waits for at least one current-view coarse model' );
runtimes.set( first.id, staticRuntime( 1, 3 ) );
assert.equal( hasWorldEntryCoarseCoverage( [ first, second ], installed, runtimes ), true,
	'entry can begin after its first coarse model while the remaining models stream' );
assert.equal( hasWorldEntryCoarseCoverage( [ first, second ], installed, runtimes, 2 ), false,
	'callers can require additional entry models when their world needs them' );
runtimes.set( second.id, staticRuntime( 1, 2 ) );
assert.equal( hasWorldEntryCoarseCoverage( [ first, second ], installed, runtimes, 2 ), true,
	'model coverage is counted across visible components' );
assert.equal( hasWorldEntryCoarseCoverage( [], new Set(), new Map() ), true,
	'worlds without view-dependent components do not wait for nonexistent coarse models' );
assert.equal( hasWorldEntryCoarseCoverage( [ first ], new Set(), runtimes ), false,
	'entry does not begin before its visible static component is installed' );
assert.equal( hasWorldEntryCoarseCoverage( [ first ], installed, new Map( [ [ first.id, staticRuntime( 4, 3 ) ] ] ) ), false,
	'invalid runtime progress cannot satisfy the entry threshold' );
assert.equal( hasWorldEntryCoarseCoverage( [ component( 'runtime-pending' ) ], new Set( [ 'runtime-pending' ] ), new Map( [ [ 'runtime-pending', { isCoarseReadyForView: () => false } ] ] ) ), false,
	'non-static visible components retain their existing readiness requirement' );

console.log( 'ok world entry waits for minimum coarse scene coverage, not full visible coverage' );
