#!/usr/bin/env node
import { createHash } from 'node:crypto';
import validator from 'gltf-validator';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

const directory = process.argv[ 2 ];
const recordValidation = process.argv[ 3 ] === '--record-validation';
if ( ! directory || process.argv.length > 4 || ( process.argv.length === 4 && ! recordValidation ) ) {
	console.error( 'Usage: node bin/validate-package.mjs OBJECT_DIR [--record-validation]' );
	process.exitCode = 2;
} else {
	const root = resolve( directory );
	const manifest = JSON.parse( await readFile( join( root, 'object.json' ), 'utf8' ) );
	const io = new NodeIO();
	const atlasPackage = manifest.source?.processingInput?.method?.includes( 'selected-to-active' ) ?? false;
	const meshAudit = manifest.source?.processingInput?.meshAudit;
	let failed = false;
	const lodResults = [];
	if ( ! meshAudit ) console.warn( 'warning: mesh topology audit absent; boundary holes and non-manifold regressions cannot be gated' );
	else {
		const auditError = validateMeshAudit( meshAudit );
		if ( auditError ) {
			console.error( `mesh audit metadata error: ${auditError}` );
			failed = true;
		}
	}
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
			return { mimeType: texture.getMimeType(), bytes: image?.byteLength ?? 0, width: metadata.width, height: metadata.height, image };
		} ) );
		const mipCheck = atlasPackage && textures.length === 1 ? await inspectMips( textures[ 0 ].image, textures[ 0 ].width ) : null;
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
		if ( mipCheck && mipCheck.some( mip => mip.blackRiskPercent > 0.001 || mip.darkBelow24Percent > 0.01 ) ) problems.push( 'runtime texture mip has excessive dark/black pixels' );
		if ( meshAudit?.repairEnabled && meshAudit.summary?.patchedCount > 0 ) {
			const atlas = lod.atlasQuality;
			if ( ! atlas || atlas.nonBlackPixelPercent < 98 || atlas.darkFaceCentroidPercent > 1 || atlas.runtimeBakeMarginPixels < 2 ) problems.push( 'repaired mesh requires passing atlas non-black, dark-sample, and runtime-margin gates' );
		}
		const report = await validator.validateBytes( new Uint8Array( bytes ), { uri: lod.file, maxIssues: 1000 } );
		const counts = report.issues.numErrors + report.issues.numWarnings + report.issues.numInfos + report.issues.numHints;
		lodResults.push( { name: lod.name, sha256: hash, errors: report.issues.numErrors, warnings: report.issues.numWarnings, infos: report.issues.numInfos, hints: report.issues.numHints, packageProblems: problems.length, mipCheck } );
		console.log( `${lod.name}: ${Math.round( triangles )} triangles, ${bytes.byteLength} bytes, ${primitives.length} primitives, ${textures.length} textures; glTF ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings, ${report.issues.numInfos} infos, ${report.issues.numHints} hints (${counts} total)` );
		for ( const issue of report.issues.messages ) if ( issue.severity === 0 || issue.severity === 1 ) console.log( `  ${issue.code}: ${issue.message}` );
		for ( const problem of problems ) console.error( `  package metadata error: ${problem}` );
		if ( report.issues.numErrors || problems.length ) failed = true;
	}
	if ( ( meshAudit || manifest.repairReport ) && recordValidation ) {
		if ( meshAudit ) meshAudit.validator = {
			status: failed ? 'failed' : 'passed',
			tool: 'elsemesh-capture-importer package validator',
			lods: lodResults,
		};
		if ( manifest.repairReport ) manifest.repairReport.validatorResult = failed ? 'failed' : 'passed';
		await writeFile( join( root, 'object.json' ), JSON.stringify( manifest, null, 2 ) + '\n' );
	}
	if ( failed ) process.exitCode = 1;
}

async function inspectMips( image, sourceSize ) {
	const results = [];
	for ( let size = sourceSize; size >= 16; size = Math.floor( size / 2 ) ) {
		const { data, info } = await sharp( image ).resize( size, size, { fit: 'fill' } ).removeAlpha().raw().toBuffer( { resolveWithObject: true } );
		let black = 0, dark = 0;
		for ( let i = 0; i < data.length; i += info.channels ) {
			const r = data[ i ], g = data[ i + 1 ], b = data[ i + 2 ];
			if ( r <= 8 && g <= 8 && b <= 8 ) black ++;
			if ( r < 24 && g < 24 && b < 24 ) dark ++;
		}
		const pixels = info.width * info.height;
		results.push( { size, blackRiskPixels: black, blackRiskPercent: black / pixels * 100, darkBelow24Pixels: dark, darkBelow24Percent: dark / pixels * 100 } );
	}
	return results;
}

function validateMeshAudit( report ) {
	if ( report.protocol !== 'elsemesh.capture-mesh-audit/1' ) return 'unsupported capture mesh audit protocol';
	if ( typeof report.repairEnabled !== 'boolean' || ! report.thresholds || ! report.summary || ! Array.isArray( report.objects ) ) return 'incomplete capture mesh audit report';
	const holes = report.objects.flatMap( object => object.holes ?? [] );
	if ( report.summary.holeCount !== holes.length ) return 'hole count does not match object records';
	if ( report.repairEnabled && ( ! report.derivedOutput || ! Array.isArray( report.repairs ) ) ) return 'repair-enabled package has no derived output/repair records';
	if ( report.summary.patchedAreaM2 > report.thresholds.maxTotalPatchedAreaM2 ) return 'patched area exceeds declared total budget';
	if ( ( report.nonManifoldRegression?.edges ?? 0 ) > 0 || ( report.nonManifoldRegression?.vertices ?? 0 ) > 0 ) return 'repair introduced non-manifold edges or vertices';
	const patched = holes.filter( hole => hole.action === 'patched' );
	if ( patched.length !== report.summary.patchedCount ) return 'patched count does not match hole actions';
	if ( report.repairEnabled && patched.length !== report.repairs.length ) return 'repair records do not match patched hole actions';
	if ( holes.some( hole => ! [ 'auto-patch', 'propose-for-review', 'leave', 'internal-occluder', 'patched' ].includes( hole.action ) ) ) return 'hole has an unknown classification/action';
	if ( holes.some( hole => hole.action === 'patched' && ( hole.diameterM > report.thresholds.maxAutoPatchDiameterM || hole.areaM2 > report.thresholds.maxAutoPatchAreaM2 ) ) ) return 'patched hole exceeds per-hole size threshold';
	if ( report.repairEnabled && report.summary.patchedCount > 0 && report.atlasRebakeRequired !== true ) return 'patched mesh does not require the mandatory atlas rebake';
	if ( ! report.repairEnabled && report.summary.holeCount > 0 ) console.warn( `warning: audit-only mesh report contains ${report.summary.holeCount} boundary loops for review; no geometry was repaired` );
	return null;
}
