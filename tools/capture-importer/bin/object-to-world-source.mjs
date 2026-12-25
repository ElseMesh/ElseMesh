#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [ manifestPath, outputPath ] = process.argv.slice( 2 );
if ( ! manifestPath || ! outputPath || process.argv.length !== 4 ) {
	console.error( 'Usage: node bin/object-to-world-source.mjs OBJECT.json OUTPUT.json' );
	process.exitCode = 2;
} else {
	const manifest = JSON.parse( await readFile( resolve( manifestPath ), 'utf8' ) );
	if ( manifest.protocol !== 'elsemesh.placeable-object/1-draft' || ! Array.isArray( manifest.lods ) || manifest.lods.length < 1 ) throw new Error( 'Unsupported placeable-object manifest' );
	const boxes = manifest.collision.boxes.map( ( box ) => ( {
		tag: box.label,
		center: box.center,
		halfExtents: box.halfExtents,
		yaw: 0,
		walkable: false,
		solid: true,
	} ) );
	const object = {
		id: manifest.id,
		kind: 'asset-instance',
		label: manifest.title,
		assetId: manifest.lods[ 0 ].assetId,
		streamingBounds: manifest.streamingBounds,
		transform: { position: [ 0, 0, 0 ], yaw: 0 },
		scale: [ 1, 1, 1 ],
		collision: { shape: 'compound', enabled: true, boxes, walkable: false, solid: true },
		lods: manifest.lods.slice( 1 ).map( ( lod ) => ( { assetId: lod.assetId, maxScreenFraction: lod.maxScreenFraction } ) ),
	};
	await writeFile( resolve( outputPath ), JSON.stringify( object, null, 2 ) + '\n' );
	console.log( `Wrote world-source asset-instance ${object.id} with ${object.lods.length} LOD records` );
}
