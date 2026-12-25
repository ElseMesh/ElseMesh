#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';

const [ renderPath, overlayPath, outputPath ] = process.argv.slice( 2 );
if ( ! renderPath || ! overlayPath || ! outputPath || process.argv.length !== 5 ) {
	console.error( 'Usage: node bin/annotate-mesh-audit.mjs REVIEW.png OVERLAY.svg OUTPUT.png' );
	process.exitCode = 2;
} else {
	const base = resolve( renderPath );
	const overlay = await readFile( resolve( overlayPath ) );
	const output = resolve( outputPath );
	await sharp( base ).extend( { right: 500, background: '#20252b' } )
		.composite( [ { input: overlay, top: 0, left: 0 } ] ).png().toFile( output );
	console.log( `Wrote annotated mesh audit render ${output}` );
}
