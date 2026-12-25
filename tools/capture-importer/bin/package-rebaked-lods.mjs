#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { dedup, prune, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';
import { validateHoleDecisions, sha256 } from './hole-decisions.mjs';

const [ manifestPath, atlasDir, outputDir, maxLevelsArg, lod0SizeArg, meshAuditPath, holeDecisionsPath ] = process.argv.slice( 2 );
if ( ! manifestPath || ! atlasDir || ! outputDir || process.argv.length < 5 || process.argv.length > 9 ) {
	console.error( 'Usage: node bin/package-rebaked-lods.mjs OBJECT.json ATLAS_DIR OUTPUT_DIR [MAX_LEVELS] [LOD0_TEXTURE_SIZE:2048|4096] [MESH_AUDIT_REPORT.json [HOLE_DECISIONS.json]]' );
	process.exitCode = 2;
} else {
	const manifestPathResolved = resolve( manifestPath );
	const outputPath = resolve( outputDir );
	const oldManifest = JSON.parse( await readFile( join( outputPath, 'object.json' ), 'utf8' ).catch( () => '{}' ) );
	const manifest = JSON.parse( await readFile( manifestPathResolved, 'utf8' ) );
	const meshAuditBytes = meshAuditPath ? await readFile( resolve( meshAuditPath ) ) : null;
	const meshAudit = meshAuditBytes ? JSON.parse( meshAuditBytes ) : null;
	if ( meshAudit ) validateMeshAuditReport( meshAudit );
	if ( holeDecisionsPath && ! meshAudit ) throw new Error( 'HOLE_DECISIONS.json requires MESH_AUDIT_REPORT.json' );
	const holeDecisionsBytes = holeDecisionsPath ? await readFile( resolve( holeDecisionsPath ) ) : null;
	const holeDecisions = holeDecisionsBytes ? JSON.parse( holeDecisionsBytes ) : null;
	let holeReview = null;
	if ( holeDecisions ) {
		const check = validateHoleDecisions( { audit: meshAudit, auditBytes: meshAuditBytes, decisions: holeDecisions, objectId: manifest.id } );
		if ( ! check.applicable ) throw new Error( `Hole decisions rejected: ${check.errors.join( '; ' )}` );
		const geometryActions = holeDecisions.decisions.filter( decision => [ 'patch', 'occluder', 'bottom-cap' ].includes( decision.action ) );
		if ( geometryActions.length ) throw new Error( 'Geometry-changing hole decisions are not implemented by the atlas packager; no mesh was changed. Only leave/unsure decisions can be recorded.' );
		holeReview = {
			protocol: holeDecisions.protocol, auditHash: check.auditHash, decisionsHash: sha256( holeDecisionsBytes ),
			createdAt: holeDecisions.createdAt, status: 'validated-no-geometry-actions',
			actions: holeDecisions.decisions.map( decision => ( { ...decision, result: decision.action === 'leave' ? 'applied-no-op' : 'not-requested' } ) ),
			remainingHoleCount: meshAudit.summary.holeCount, validatorResult: 'pending-package-validation',
		};
	}
	const atlasPath = resolve( atlasDir );
	const report = JSON.parse( await readFile( join( atlasPath, 'atlas-report.json' ), 'utf8' ) );
	const maxLevels = maxLevelsArg === undefined ? report.levels?.length : Number( maxLevelsArg );
	const lod0Size = lod0SizeArg === undefined ? 4096 : Number( lod0SizeArg );
	if ( manifest.protocol !== 'elsemesh.placeable-object/1-draft' ) throw new Error( 'Expected a placeable-object manifest' );
	if ( ! Number.isInteger( maxLevels ) || maxLevels < 2 || maxLevels > report.levels.length || report.levels.length > 4 ) throw new Error( 'MAX_LEVELS must select two to four leading atlas LODs' );
	if ( ! [ 2048, 4096 ].includes( lod0Size ) ) throw new Error( 'LOD0_TEXTURE_SIZE must be 2048 or 4096' );
	validateAtlasReport( report, maxLevels );

	const io = new NodeIO();
	await mkdir( join( outputPath, 'models' ), { recursive: true } );
	const levels = [];
	for ( const [ index, sourceLevel ] of report.levels.slice( 0, maxLevels ).entries() ) {
		const document = await io.read( join( atlasPath, `lod${index}.glb` ) );
		const textureSize = index === 0 ? lod0Size : sourceLevel.runtimeTextureSize;
		const quality = [ 92, 88, 84, 82 ][ index ];
		await document.transform(
			textureCompress( { encoder: sharp, targetFormat: 'jpeg', quality, resize: [ textureSize, textureSize ] } ),
			dedup(),
		);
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

		const textures = await Promise.all( document.getRoot().listTextures().map( async ( texture ) => {
			const image = texture.getImage();
			if ( ! image ) throw new Error( `${file} contains a texture without embedded image data` );
			const metadata = await sharp( image ).metadata();
			return { mimeType: texture.getMimeType(), width: metadata.width, height: metadata.height, bytes: image.byteLength };
		} ) );
		if ( textures.length !== 1 || textures[ 0 ].mimeType !== 'image/jpeg' || textures[ 0 ].width !== textureSize || textures[ 0 ].height !== textureSize ) throw new Error( `${file} must contain one correctly sized embedded JPEG atlas (got ${JSON.stringify( textures )})` );

		const digest = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
		const lod = {
			level: index, name: `lod${index}`, file, assetId: `sha256:${digest}`, bytes: bytes.byteLength,
			triangles: Math.round( triangles ), vertices, primitives,
			materials: document.getRoot().listMaterials().length, textures: document.getRoot().listTextures().length,
			textureFormat: textures[ 0 ].mimeType, textureSize: [ textures[ 0 ].width, textures[ 0 ].height ],
			textureBytes: textures.reduce( ( total, texture ) => total + texture.bytes, 0 ), textureQuality: quality,
			boundsM: { min: min.map( ( value ) => Math.round( value * 10000 ) / 10000 ), max: max.map( ( value ) => Math.round( value * 10000 ) / 10000 ), size: max.map( ( value, axis ) => Math.round( ( value - min[ axis ] ) * 10000 ) / 10000 ) },
			maxScreenFraction: index === 0 ? null : ( maxLevels === 3 ? [ 0.45, 0.07 ][ index - 1 ] : [ 0.45, 0.18, 0.07 ][ index - 1 ] ),
			thresholdStatus: 'provisional', geometryRole: 'geometry-and-texture', atlasQuality: sourceLevel,
		};
		levels.push( lod );
		console.log( `${file}: ${lod.triangles} triangles, ${lod.bytes} bytes, ${lod.textureSize.join( 'x' )} ${lod.textureFormat} ${lod.textureBytes} bytes q${lod.textureQuality}, ${primitives} primitives` );
	}

	const includedFiles = new Set( levels.map( level => level.file ) );
	for ( const staleLevel of oldManifest.lods || [] ) if ( staleLevel.file && /^models\/lod[0-3]\.glb$/.test( staleLevel.file ) && ! includedFiles.has( staleLevel.file ) ) await rm( join( outputPath, staleLevel.file ), { force: true } );
	manifest.lods = levels;
	if ( holeReview ) manifest.repairReport = holeReview;
	manifest.source.processingInput = {
		method: 'independently reduced and unwrapped whole-mesh LODs with selected-to-active high-poly base-colour atlas bake',
		sourceTriangles: report.sourceTriangles,
		sourceMaterials: report.sourceMaterials,
		processingSourceTrianglesAfterWeld: report.processingSourceTrianglesAfterWeld,
		processingSourceMaterialSlots: report.processingSourceMaterialSlots,
		bake: report.bake,
		atlasSize: report.atlasSize,
		qualityGate: report.qualityGate,
		levels: report.levels.slice( 0, maxLevels ),
		...( meshAudit ? { meshAudit } : {} ),
		...( holeReview ? { holeReview } : {} ),
	};
	manifest.qualityNotes = [
		'Each reduced whole-mesh LOD receives its own packed UV atlas baked from the high-poly source with selected-to-active projection and an automatic cage.',
		'UV triangle area, island size distribution, non-black texel coverage, dark face-centre samples, bake dilation, and runtime-scaled margins are recorded in source.processingInput.',
		'Visual quality, collision, footprint and screen-size thresholds remain provisional and need review in the target world.',
		'Black gutter pixels are replaced by the median pale bake colour only when dark face-centre samples are below the configured safety limit.',
	];
	manifest.material = { ...manifest.material, textureFormat: 'jpeg' };
	await writeFile( join( outputPath, 'object.json' ), JSON.stringify( manifest, null, 2 ) + '\n' );
	const rows = levels.map( ( level ) => `| ${level.name} | ${level.triangles} | ${level.bytes} | ${level.textureSize.join( 'x' )} ${level.textureFormat} q${level.textureQuality} (${level.textureBytes} B) | ${level.assetId} |` ).join( '\n' );
	await writeFile( join( outputPath, 'README.md' ), `# ${manifest.title} — ElseMesh placeable-object prototype\n\nGenerated from \`${manifest.source.file}\` with independently reduced and unwrapped LOD meshes baked from the high-poly source. Height is ${manifest.dimensionsM[1]} m, with a bottom-centre origin, Y-up metres, and forward ${JSON.stringify( manifest.coordinateSystem.forward )}.\n\n| LOD | Triangles | GLB bytes | Embedded atlas | SHA-256 asset ID |\n|---|---:|---:|---|---|\n${rows}\n\nLOD selection is by projected/perceived size in every view, including through portals. Texture formats remain ordinary GLB-embedded JPEG. Rights status is \`${manifest.source.rights.status}\`; this command does not sign or publish a world.\n` );
}

function validateAtlasReport( report, maxLevels ) {
	if ( report.protocol !== 'elsemesh.capture-atlas-report/2' || ! Array.isArray( report.levels ) || report.levels.length < 2 || report.levels.length > 4 ) throw new Error( 'Expected a version 2 reduced-target atlas report with two to four LODs' );
	if ( ! Array.isArray( report.atlasSize ) || report.atlasSize.length !== 2 || report.atlasSize[ 0 ] !== report.atlasSize[ 1 ] ) throw new Error( 'Atlas report must declare a square atlas size' );
	for ( const level of report.levels.slice( 0, maxLevels ) ) {
		if ( ! Number.isFinite( level.uvTriangleAreaPercent ) || level.uvTriangleAreaPercent < report.qualityGate.minUvTriangleAreaPercent || level.uvTriangleAreaPercent > 100 ) throw new Error( `LOD${level.level} UV area utilization is below policy or has overlapping charts` );
		if ( ! Number.isFinite( level.nonBlackPixelPercent ) || level.nonBlackPixelPercent < report.qualityGate.minNonBlackPixelPercent ) throw new Error( `LOD${level.level} atlas has black gutter risk` );
		if ( ! Number.isFinite( level.darkFaceCentroidPercent ) || level.darkFaceCentroidPercent > report.qualityGate.maxDarkFaceCentroidPercent ) throw new Error( `LOD${level.level} bake has excessive dark face-centre samples` );
		if ( ! Number.isInteger( level.runtimeTextureSize ) || ! [ 256, 512, 1024, 2048, 4096 ].includes( level.runtimeTextureSize ) ) throw new Error( `LOD${level.level} has an unsupported runtime texture size` );
		if ( ! Number.isInteger( level.islandCount ) || level.islandCount < 1 || ! level.islandAreaTexels2?.p50 || ! level.islandBboxWidthTexels?.p50 ) throw new Error( `LOD${level.level} report is missing UV island distribution metrics` );
		if ( level.runtimeBakeMarginPixels < 2 ) throw new Error( `LOD${level.level} runtime bake margin is below two texels` );
	}
}

function validateMeshAuditReport( report ) {
	if ( report.protocol !== 'elsemesh.capture-mesh-audit/1' ) throw new Error( 'Expected a version 1 capture mesh audit report' );
	if ( typeof report.repairEnabled !== 'boolean' || ! report.thresholds || ! report.summary || ! Array.isArray( report.objects ) ) throw new Error( 'Mesh audit report is incomplete' );
	if ( report.repairEnabled && ( ! report.derivedOutput || ! Array.isArray( report.repairs ) ) ) throw new Error( 'Repair-enabled package requires derived output and repair records' );
	if ( report.summary.patchedAreaM2 > report.thresholds.maxTotalPatchedAreaM2 ) throw new Error( 'Mesh repair report exceeds total patch area budget' );
	if ( ( report.nonManifoldRegression?.edges ?? 0 ) > 0 || ( report.nonManifoldRegression?.vertices ?? 0 ) > 0 ) throw new Error( 'Mesh repair report contains a non-manifold regression' );
	const patched = report.objects.flatMap( object => object.holes ?? [] ).filter( hole => hole.action === 'patched' );
	if ( report.summary.patchedCount !== patched.length ) throw new Error( 'Mesh repair report patched-hole count does not match hole actions' );
	if ( report.repairEnabled && patched.length !== report.repairs.length ) throw new Error( 'Mesh repair report is missing per-hole repair records' );
}
