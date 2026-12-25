#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { dedup, prune, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';

const [ manifestPath, atlasDir, outputDir, maxLevelsArg ] = process.argv.slice( 2 );
if ( ! manifestPath || ! atlasDir || ! outputDir || process.argv.length < 5 || process.argv.length > 6 ) {
	console.error( 'Usage: node bin/package-rebaked-lods.mjs OBJECT.json ATLAS_DIR OUTPUT_DIR [MAX_LEVELS]' );
	process.exitCode = 2;
} else {
	const manifestPathResolved = resolve( manifestPath );
	const outputPath = resolve( outputDir );
	const oldManifest = JSON.parse( await readFile( join( outputPath, 'object.json' ), 'utf8' ).catch( () => '{}') );
	const manifest = JSON.parse( await readFile( manifestPathResolved, 'utf8' ) );
	const report = JSON.parse( await readFile( join( resolve( atlasDir ), 'atlas-report.json' ), 'utf8' ) );
	if ( manifest.protocol !== 'elsemesh.placeable-object/1-draft' || ! Array.isArray( report.levels ) || report.levels.length < 2 || report.levels.length > 4 ) throw new Error( 'Expected a placeable-object manifest and two to four atlas LODs' );
	const maxLevels = maxLevelsArg === undefined ? report.levels.length : Number( maxLevelsArg );
	if ( ! Number.isInteger( maxLevels ) || maxLevels < 2 || maxLevels > report.levels.length ) throw new Error( 'MAX_LEVELS must select two to four leading atlas levels' );
	const io = new NodeIO();
	await mkdir( join( outputPath, 'models' ), { recursive: true } );
	const levels = [];
	for ( const [ index, sourceLevel ] of report.levels.slice( 0, maxLevels ).entries() ) {
		const document = await io.read( join( resolve( atlasDir ), `lod${index}.glb` ) );
		await document.transform( textureCompress( { encoder: sharp, targetFormat: 'jpeg', quality: [ 82, 78, 72, 70 ][ index ], resize: [ [ 1024, 1024 ], [ 512, 512 ], [ 256, 256 ], [ 128, 128 ] ][ index ] } ), dedup(), prune() );
		const bytes = await io.writeBinary( document );
		const file = `models/lod${index}.glb`;
		await writeFile( join( outputPath, file ), bytes );
		let triangles = 0, vertices = 0, primitives = 0;
		const min = [ Infinity, Infinity, Infinity ], max = [ -Infinity, -Infinity, -Infinity ];
		for ( const mesh of document.getRoot().listMeshes() ) for ( const primitive of mesh.listPrimitives() ) {
			primitives ++;
			const positions = primitive.getAttribute( 'POSITION' );
			if ( ! positions ) continue;
			vertices += positions.getCount();
			triangles += ( primitive.getIndices()?.getCount() || positions.getCount() ) / 3;
			const data = positions.getArray();
			for ( let i = 0; i < data.length; i += 3 ) for ( let axis = 0; axis < 3; axis ++ ) {
				min[ axis ] = Math.min( min[ axis ], data[ i + axis ] );
				max[ axis ] = Math.max( max[ axis ], data[ i + axis ] );
			}
		}
		const digest = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
		levels.push( {
			level: index, name: `lod${index}`, file, assetId: `sha256:${digest}`, bytes: bytes.byteLength,
			triangles: Math.round( triangles ), vertices, primitives,
			materials: document.getRoot().listMaterials().length, textures: document.getRoot().listTextures().length,
			boundsM: { min: min.map( ( value ) => Math.round( value * 10000 ) / 10000 ), max: max.map( ( value ) => Math.round( value * 10000 ) / 10000 ), size: max.map( ( value, axis ) => Math.round( ( value - min[ axis ] ) * 10000 ) / 10000 ) },
			maxScreenFraction: index === 0 ? null : ( maxLevels === 3 ? [ 0.45, 0.07 ][ index - 1 ] : [ 0.45, 0.18, 0.07 ][ index - 1 ] ), thresholdStatus: 'provisional',
			geometryRole: index > 0 && levels[ index - 1 ]?.triangles === Math.round( triangles ) ? 'texture-refinement' : 'geometry-and-texture',
		} );
		console.log( `${file}: ${Math.round( triangles )} triangles, ${bytes.byteLength} bytes, ${primitives} primitives` );
	}
	const includedFiles = new Set( levels.map( level => level.file ) );
	for ( const staleLevel of oldManifest.lods || [] ) if ( staleLevel.file && /^models\/lod[0-3]\.glb$/.test( staleLevel.file ) && ! includedFiles.has( staleLevel.file ) ) await rm( join( outputPath, staleLevel.file ), { force: true } );
	manifest.lods = levels;
	manifest.source.processingInput = {
		method: 'joined and welded whole-mesh simplification after 4096px base-colour atlas rebake',
		levels: report.levels.slice( 0, maxLevels ).map( ( level ) => ( { triangles: level.triangles, bytes: level.bytes, sha256: level.sha256, materials: level.materials } ) ),
	};
	manifest.qualityNotes = [
		'Whole-mesh simplification follows a single-atlas bake and vertex weld; the generated LODs are genuinely distinct geometry levels.',
		'Visual quality, collision, footprint and screen-size thresholds remain provisional and need review in the target world.',
		'Atlas bake uses source base colour only; inspect the result for bake seams and texture loss before distribution.',
	];
	await writeFile( join( resolve( outputDir ), 'object.json' ), JSON.stringify( manifest, null, 2 ) + '\n' );
	const rows = levels.map( ( level ) => `| ${level.name} | ${level.triangles} | ${level.bytes} | ${level.assetId} |` ).join( '\n' );
	await writeFile( join( resolve( outputDir ), 'README.md' ), `# ${manifest.title} — ElseMesh placeable-object prototype\n\nGenerated from \`${manifest.source.file}\` using a joined, welded mesh and a single base-colour atlas. Height is ${manifest.dimensionsM[1]} m, with a bottom-centre origin, Y-up metres, and forward ${JSON.stringify( manifest.coordinateSystem.forward )}.\n\n| LOD | Triangles | Bytes | SHA-256 asset ID |\n|---|---:|---:|---|\n${rows}\n\nAll levels use one atlas material and whole-mesh simplification. LOD selection is by projected/perceived screen size in every view, including mapped portal views.\n\nRights remain ${manifest.source.rights.status}; do not publish or redistribute until capture and underlying artwork rights are confirmed.\n` );
}
