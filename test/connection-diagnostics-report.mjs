import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createConnectionDiagnosticsReport } from '../src/ui/ConnectionDiagnosticsReport.js';

const loader = {
	status: 'Loading visible world assets…',
	percentText: '38%',
	detailDone: 16,
	detailTotal: 86,
	progressHistory: [ { percentText: '38%', detailDone: 16, detailTotal: 86 } ],
};

const earlyReport = createConnectionDiagnosticsReport( null, loader );
assert.equal( earlyReport.connectionDiagnosticsAvailable, false );
assert.equal( earlyReport.loader.detailDone, 16, 'loader progress remains exportable before connection setup' );
assert.equal( earlyReport.loader.detailTotal, 86 );
assert.deepEqual( earlyReport.loader.progressHistory, loader.progressHistory );

const connectedReport = createConnectionDiagnosticsReport( { protocol: 'elsemesh.connection-diagnostics/6', selected: { route: 'private-zerotier' } }, loader );
assert.equal( connectedReport.connectionDiagnosticsAvailable, true );
assert.equal( connectedReport.selected.route, 'private-zerotier' );
assert.deepEqual( connectedReport.loader, loader );

const page = await readFile( new URL( '../index.html', import.meta.url ), 'utf8' );
assert.match( page, /class="loader-diagnostics-button" type="button">Download diagnostics/,
	'the initial loading screen exposes diagnostics before UI or world initialization' );

console.log( 'loader reports preserve progress before connection diagnostics initialize' );
