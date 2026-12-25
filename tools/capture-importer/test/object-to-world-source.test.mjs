import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { createWorldSource, validateWorldSource } from '../../../src/network/WorldSource.js';

test( 'placeable-object package maps to a valid world-source asset-instance and LOD list', async () => {
	const folder = await mkdtemp( join( tmpdir(), 'elsemesh-capture-import-' ) );
	try {
		const input = join( folder, 'object.json' );
		const output = join( folder, 'world-object.json' );
		const hash = ( digit ) => `sha256:${digit.repeat( 64 )}`;
		await writeFile( input, JSON.stringify( {
			protocol: 'elsemesh.placeable-object/1-draft',
			id: 'elsemesh-object:test-statue',
			title: 'Test statue',
			streamingBounds: { center: [ 0, 0.9, 0 ], radius: 1.4 },
			collision: { boxes: [ { label: 'base', center: [ 0, 0.1, 0 ], halfExtents: [ 0.5, 0.1, 0.5 ] } ] },
			lods: [ 0, 1, 2, 3 ].map( ( level ) => ( { assetId: hash( String( level ) ), maxScreenFraction: [ null, 0.45, 0.18, 0.07 ][ level ] } ) ),
		} ) );
		const run = spawnSync( process.execPath, [ resolve( 'bin/object-to-world-source.mjs' ), input, output ], { encoding: 'utf8' } );
		assert.equal( run.status, 0, run.stderr );
		const object = JSON.parse( await readFile( output, 'utf8' ) );
		const source = createWorldSource();
		source.objects.push( object );
		assert.equal( validateWorldSource( source ), source );
		assert.equal( object.assetId, hash( '0' ) );
		assert.deepEqual( object.lods.map( ( lod ) => lod.maxScreenFraction ), [ 0.45, 0.18, 0.07 ] );
		assert.deepEqual( object.collision.boxes[ 0 ].center, [ 0, 0.1, 0 ] );
	} finally {
		await rm( folder, { recursive: true, force: true } );
	}
} );
