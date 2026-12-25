#!/usr/bin/env node
import { createHash } from 'node:crypto';
import validator from 'gltf-validator';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

const directory = process.argv[ 2 ];
if ( ! directory || process.argv.length !== 3 ) {
	console.error( 'Usage: node bin/validate-package.mjs OBJECT_DIR' );
	process.exitCode = 2;
} else {
	const root = resolve( directory );
	const manifest = JSON.parse( await readFile( join( root, 'object.json' ), 'utf8' ) );
	const io = new NodeIO();
	const atlasPackage = manifest.source?.processingInput?.method?.includes( 'selected-to-active' ) ?? false;
	let failed = false;
	for ( const lod of manifest.lods ) {
		const bytes = await readFile( join( root, lod.file ) );
		const hash = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
		const document = await io.readBinary( new Uint8Array( bytes ) );
		const meshes = document.getRoot().listMeshes();
		const primitives = meshes.flatMap( ( mesh ) => mesh.listPrimitives() );
		const triangles = primitives.reduce( ( total, primitive ) => {
			const positions = primitive.getAttribute( 'POSITION' );
			return total + ( primitive.getIndices()?.getCount() ?? positions?.getCount() ?? 0 ) / 3;
		}, 0 );
		const textures = await Promise.all( document.getRoot().listTextures().map( async ( texture ) => {
			const image = texture.getImage();
			const metadata = image ? await sharp( image ).metadata() : {};
			return { mimeType: texture.getMimeType(), bytes: image?.byteLength ?? 0, width: metadata.width, height: metadata.height };
		} ) );
		const problems = [];
		if ( lod.bytes !== undefined && lod.bytes !== bytes.byteLength ) problems.push( `bytes ${lod.bytes} != ${bytes.byteLength}` );
		if ( lod.assetId !== undefined && lod.assetId !== `sha256:${hash}` ) problems.push( 'SHA-256 assetId mismatch' );
		if ( lod.triangles !== undefined && lod.triangles !== Math.round( triangles ) ) problems.push( `triangles ${lod.triangles} != ${Math.round( triangles)}` );
		if ( lod.primitives !== undefined && lod.primitives !== primitives.length ) problems.push( `primitives ${lod.primitives} != ${primitives.length}` );
		if ( lod.materials !== undefined && lod.materials !== document.getRoot().listMaterials().length ) problems.push( 'material count mismatch' );
		if ( lod.textures !== undefined && lod.textures !== textures.length ) problems.push( 'texture count mismatch' );
		if ( textures.some( ( texture ) => ! [ 'image/jpeg', 'image/png' ].includes( texture.mimeType ) || texture.bytes === 0 ) ) problems.push( 'embedded texture must be decodable JPEG or PNG' );
		if ( lod.textureFormat !== undefined && textures.length === 1 && lod.textureFormat !== textures[ 0 ].mimeType ) problems.push( 'texture format metadata mismatch' );
		if ( lod.textureSize !== undefined && textures.length === 1 && ( lod.textureSize[ 0 ] !== textures[ 0 ].width || lod.textureSize[ 1 ] !== textures[ 0 ].height ) ) problems.push( 'texture dimensions metadata mismatch' );
		if ( lod.textureBytes !== undefined && lod.textureBytes !== textures.reduce( ( total, texture ) => total + texture.bytes, 0 ) ) problems.push( 'texture byte count metadata mismatch' );
		if ( atlasPackage && ( primitives.length !== 1 || document.getRoot().listMaterials().length !== 1 || textures.length !== 1 ) ) problems.push( 'reduced-atlas LOD must contain one primitive, one material, and one texture' );
		const report = await validator.validateBytes( new Uint8Array( bytes ), { uri: lod.file, maxIssues: 1000 } );
		const counts = report.issues.numErrors + report.issues.numWarnings + report.issues.numInfos + report.issues.numHints;
		console.log( `${lod.name}: ${Math.round( triangles )} triangles, ${bytes.byteLength} bytes, ${primitives.length} primitives, ${textures.length} textures; glTF ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings, ${report.issues.numInfos} infos, ${report.issues.numHints} hints (${counts} total)` );
		for ( const issue of report.issues.messages ) if ( issue.severity === 0 || issue.severity === 1 ) console.log( `  ${issue.code}: ${issue.message}` );
		for ( const problem of problems ) console.error( `  package metadata error: ${problem}` );
		if ( report.issues.numErrors || problems.length ) failed = true;
	}
	if ( failed ) process.exitCode = 1;
}
