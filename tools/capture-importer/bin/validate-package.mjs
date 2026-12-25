#!/usr/bin/env node
import validator from 'gltf-validator';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const directory = process.argv[ 2 ];
if ( ! directory || process.argv.length !== 3 ) {
	console.error( 'Usage: node bin/validate-package.mjs OBJECT_DIR' );
	process.exitCode = 2;
} else {
	const root = resolve( directory );
	const manifest = JSON.parse( await readFile( join( root, 'object.json' ), 'utf8' ) );
	let failed = false;
	for ( const lod of manifest.lods ) {
		const bytes = await readFile( join( root, lod.file ) );
		const report = await validator.validateBytes( new Uint8Array( bytes ), { uri: lod.file, maxIssues: 1000 } );
		const counts = report.issues.numErrors + report.issues.numWarnings + report.issues.numInfos + report.issues.numHints;
		console.log( `${lod.name}: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings, ${report.issues.numInfos} infos, ${report.issues.numHints} hints (${counts} total)` );
		for ( const issue of report.issues.messages ) if ( issue.severity === 0 || issue.severity === 1 ) console.log( `  ${issue.code}: ${issue.message}` );
		if ( report.issues.numErrors ) failed = true;
	}
	if ( failed ) process.exitCode = 1;
}
