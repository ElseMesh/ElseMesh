import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const markdownFiles = [];
const rootRoadmapSummaries = [ join( root, 'TODO' ) ];

for ( const name of await readdir( root ) ) {
	if ( /^GOAL.*\.md$/i.test( name ) ) markdownFiles.push( join( root, name ) );
}

async function collectMarkdown( directory ) {
	for ( const entry of await readdir( directory, { withFileTypes: true } ) ) {
		const path = join( directory, entry.name );
		if ( entry.isDirectory() ) await collectMarkdown( path );
		else if ( entry.isFile() && entry.name.endsWith( '.md' ) ) markdownFiles.push( path );
	}
}

await collectMarkdown( join( root, 'docs' ) );

const violations = [];
let todoCount = 0;
for ( const path of rootRoadmapSummaries ) {
	const lines = ( await readFile( path, 'utf8' ) ).split( /\r?\n/ );
	for ( let index = 0; index < lines.length; index ++ ) {
		const line = lines[ index ];
		if ( ! /^\s*\*\*/.test( line ) ) continue;
		todoCount ++;
		const match = line.match( /\b(100|[1-9]?\d)%\s+done\b/i );
		if ( ! match ) violations.push( `${ path.slice( root.length + 1 )}:${ index + 1 }` );
	}
}
for ( const path of markdownFiles ) {
	const lines = ( await readFile( path, 'utf8' ) ).split( /\r?\n/ );
	for ( let index = 0; index < lines.length; index ++ ) {
		const line = lines[ index ];
		if ( ! /^\s*[-*]\s+.*\bTODO\b/i.test( line ) ) continue;
		todoCount ++;
		const match = line.match( /\b(100|[1-9]?\d)%\s+done\b/i );
		if ( ! match ) violations.push( `${ path.slice( root.length + 1 )}:${ index + 1 }` );
	}
}

assert.deepEqual( violations, [], `Every roadmap TODO bullet must include a 0–100% done value: ${ violations.join( ', ' ) }` );
console.log( `Roadmap TODO progress values passed (${ todoCount } TODO item${ todoCount === 1 ? '' : 's' }).` );
