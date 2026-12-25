import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

const pale = await sharp( { create: { width: 4096, height: 4096, channels: 3, background: { r: 220, g: 214, b: 202 } } } ).png().toBuffer();

async function writeFixtureGLB( path, triangleCount ) {
	const document = new Document();
	const buffer = document.createBuffer();
	const positions = [], uvs = [], indices = [];
	for ( let triangle = 0; triangle < triangleCount; triangle ++ ) {
		const offset = positions.length / 3;
		positions.push( -0.5, 0, 0, 0.5, 0, 0, 0, 1, 0 );
		uvs.push( 0, 0, 1, 0, 0.5, 1 );
		indices.push( offset, offset + 1, offset + 2 );
	}
	const position = document.createAccessor( 'positions' ).setType( 'VEC3' ).setArray( new Float32Array( positions ) ).setBuffer( buffer );
	const texcoord = document.createAccessor( 'uvs' ).setType( 'VEC2' ).setArray( new Float32Array( uvs ) ).setBuffer( buffer );
	const index = document.createAccessor( 'indices' ).setType( 'SCALAR' ).setArray( new Uint16Array( indices ) ).setBuffer( buffer );
	const texture = document.createTexture( 'pale atlas' ).setImage( pale ).setMimeType( 'image/png' );
	const material = document.createMaterial( 'capture atlas' ).setBaseColorTexture( texture ).setMetallicFactor( 0 ).setRoughnessFactor( 1 );
	const primitive = document.createPrimitive().setAttribute( 'POSITION', position ).setAttribute( 'TEXCOORD_0', texcoord ).setIndices( index ).setMaterial( material );
	const mesh = document.createMesh( 'capture LOD' ).addPrimitive( primitive );
	const scene = document.createScene().addChild( document.createNode().setMesh( mesh ) );
	document.getRoot().setDefaultScene( scene );
	await new NodeIO().write( path, document );
}

function level( index, triangles ) {
	return {
		level: index, triangles, bytes: 1, sha256: '0'.repeat( 64 ), materials: 1,
		runtimeTextureSize: [ 4096, 2048, 1024, 256 ][ index ],
		uvTriangleAreaPercent: 60, islandCount: 6,
		islandAreaTexels2: { min: 32, p50: 256, p90: 2048, max: 4096 },
		islandBboxWidthTexels: { min: 8, p50: 16, p90: 64, max: 128 },
		islandBboxHeightTexels: { min: 8, p50: 16, p90: 64, max: 128 },
		nonBlackPixelPercentBeforeGutterFill: 75, nonBlackPixelPercent: 100,
		blackGutterPixelsFilled: 100, darkFaceCentroidPercent: 0,
		runtimeBakeMarginPixels: [ 32, 16, 8, 2 ][ index ],
	};
}

test( 'atlas packager enforces UV/gutter QA and emits tested 2K and 4K JPEG LOD0 packages', async () => {
	const folder = await mkdtemp( join( '/var/tmp', 'elsemesh-atlas-package-' ) );
	try {
		const atlas = join( folder, 'atlas' );
		await mkdir( atlas );
		for ( let lod = 0; lod < 4; lod ++ ) {
			const path = join( atlas, `lod${lod}.glb` );
			await writeFixtureGLB( path, [ 12, 6, 2, 1 ][ lod ] );
			assert.equal( ( await new NodeIO().read( path ) ).getRoot().listTextures().length, 1 );
		}
		const report = {
			protocol: 'elsemesh.capture-atlas-report/2', atlasSize: [ 4096, 4096 ],
			sourceTriangles: 40, sourceMaterials: 4, processingSourceTrianglesAfterWeld: 36, processingSourceMaterialSlots: 1,
			qualityGate: { minUvTriangleAreaPercent: 43, minNonBlackPixelPercent: 98, maxDarkFaceCentroidPercent: 1 },
			levels: [ level( 0, 12 ), level( 1, 6 ), level( 2, 2 ), level( 3, 1 ) ],
		};
		await writeFile( join( atlas, 'atlas-report.json' ), JSON.stringify( report ) );
		const manifest = {
			protocol: 'elsemesh.placeable-object/1-draft', id: 'elsemesh-object:test-atlas', title: 'Pale atlas fixture',
			source: { file: 'pale-capture.glb', rights: { status: 'public-domain', note: 'fixture' } },
			dimensionsM: [ 1, 1.8, 1 ], coordinateSystem: { forward: [ -1, 0, 0 ] },
			collision: { solid: true, boxes: [ { label: 'body', center: [ 0, 0.9, 0 ], halfExtents: [ 0.5, 0.9, 0.5 ] } ] },
		};
		const manifestPath = join( folder, 'object.json' );
		await writeFile( manifestPath, JSON.stringify( manifest ) );
		for ( const size of [ 2048, 4096 ] ) {
			const output = join( folder, `package-${size}` );
			const run = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, atlas, output, '3', String( size ) ], { encoding: 'utf8' } );
			assert.equal( run.status, 0, run.stderr );
			const packaged = JSON.parse( await readFile( join( output, 'object.json' ), 'utf8' ) );
			assert.deepEqual( packaged.lods.map( ( lod ) => lod.triangles ), [ 12, 6, 2 ] );
			assert.equal( packaged.source.processingInput.sourceTriangles, 40 );
			assert.equal( packaged.source.processingInput.processingSourceTrianglesAfterWeld, 36 );
			assert.equal( packaged.lods[ 0 ].primitives, 1 );
			assert.equal( packaged.lods[ 0 ].materials, 1 );
			assert.equal( packaged.lods[ 0 ].textureFormat, 'image/jpeg' );
			assert.deepEqual( packaged.lods[ 0 ].textureSize, [ size, size ] );
			assert.ok( packaged.lods[ 0 ].textureBytes > 0 );
			assert.equal( packaged.lods[ 0 ].textureQuality, 92 );
			assert.deepEqual( packaged.lods.map( ( lod ) => lod.textureSize[ 0 ] ), [ size, 2048, 1024 ] );
			const doc = await new NodeIO().read( join( output, 'models/lod0.glb' ) );
			assert.equal( doc.getRoot().listMeshes().flatMap( ( mesh ) => mesh.listPrimitives() ).length, 1 );
			const image = doc.getRoot().listTextures()[ 0 ].getImage();
			assert.deepEqual( [ ( await sharp( image ).metadata() ).width, ( await sharp( image ).metadata() ).height ], [ size, size ] );
			const validation = spawnSync( process.execPath, [ resolve( 'bin/validate-package.mjs' ), output ], { encoding: 'utf8' } );
			assert.equal( validation.status, 0, validation.stdout + validation.stderr );
		}
		const fourLodOutput = join( folder, 'package-four-lods' );
		const fourLodRun = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, atlas, fourLodOutput, '4', '4096' ], { encoding: 'utf8' } );
		assert.equal( fourLodRun.status, 0, fourLodRun.stderr );
		const fourLodManifest = JSON.parse( await readFile( join( fourLodOutput, 'object.json' ), 'utf8' ) );
		assert.deepEqual( fourLodManifest.lods.map( ( lod ) => lod.textureSize[ 0 ] ), [ 4096, 2048, 1024, 256 ] );
		assert.deepEqual( fourLodManifest.lods.map( ( lod ) => lod.maxScreenFraction ), [ null, 0.45, 0.18, 0.07 ] );
		assert.equal( spawnSync( process.execPath, [ resolve( 'bin/validate-package.mjs' ), fourLodOutput ], { encoding: 'utf8' } ).status, 0 );

		const meshAuditPath = join( folder, 'mesh-audit.json' );
		const meshAudit = {
			protocol: 'elsemesh.capture-mesh-audit/1', repairEnabled: true, derivedOutput: 'source-repaired.glb',
			thresholds: { maxAutoPatchDiameterM: 0.05, maxAutoPatchAreaM2: 0.002, maxTotalPatchedAreaM2: 0.004 },
			summary: { holeCount: 1, patchedCount: 1, patchedAreaM2: 0.001 },
			objects: [ { holes: [ { id: 'mesh-hole-1', action: 'patched', diameterM: 0.04, areaM2: 0.001 } ] } ],
			repairs: [ { id: 'mesh-hole-1', areaM2: 0.001 } ], atlasRebakeRequired: true,
		};
		await writeFile( meshAuditPath, JSON.stringify( meshAudit ) );
		const repairedOutput = join( folder, 'package-repair-report' );
		const repairPackage = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, atlas, repairedOutput, '3', '2048', meshAuditPath ], { encoding: 'utf8' } );
		assert.equal( repairPackage.status, 0, repairPackage.stdout + repairPackage.stderr );
		const repairedManifest = JSON.parse( await readFile( join( repairedOutput, 'object.json' ), 'utf8' ) );
		assert.equal( repairedManifest.source.processingInput.meshAudit.summary.patchedCount, 1 );
		assert.equal( spawnSync( process.execPath, [ resolve( 'bin/validate-package.mjs' ), repairedOutput, '--record-validation' ], { encoding: 'utf8' } ).status, 0 );
		const validatedRepairManifest = JSON.parse( await readFile( join( repairedOutput, 'object.json' ), 'utf8' ) );
		assert.equal( validatedRepairManifest.source.processingInput.meshAudit.validator.status, 'passed' );
		const repairedLodPath = join( repairedOutput, 'models/lod0.glb' );
		const repairedLod = await new NodeIO().read( repairedLodPath );
		const blackJpeg = await sharp( { create: { width: 2048, height: 2048, channels: 3, background: '#000000' } } ).jpeg( { quality: 92 } ).toBuffer();
		repairedLod.getRoot().listTextures()[ 0 ].setImage( blackJpeg ).setMimeType( 'image/jpeg' );
		const blackGlb = await new NodeIO().writeBinary( repairedLod );
		await writeFile( repairedLodPath, blackGlb );
		validatedRepairManifest.lods[ 0 ].bytes = blackGlb.byteLength;
		validatedRepairManifest.lods[ 0 ].assetId = `sha256:${createHash( 'sha256' ).update( blackGlb ).digest( 'hex' )}`;
		validatedRepairManifest.lods[ 0 ].textureBytes = blackJpeg.byteLength;
		await writeFile( join( repairedOutput, 'object.json' ), JSON.stringify( validatedRepairManifest ) );
		const darkMipRejected = spawnSync( process.execPath, [ resolve( 'bin/validate-package.mjs' ), repairedOutput ], { encoding: 'utf8' } );
		assert.notEqual( darkMipRejected.status, 0 );
		assert.match( darkMipRejected.stdout + darkMipRejected.stderr, /runtime texture mip has excessive dark\/black pixels/ );
		const overBudgetAuditPath = join( folder, 'mesh-audit-over-budget.json' );
		await writeFile( overBudgetAuditPath, JSON.stringify( { ...meshAudit, summary: { ...meshAudit.summary, patchedAreaM2: 0.01 } } ) );
		const overBudget = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, atlas, join( folder, 'package-over-budget' ), '3', '2048', overBudgetAuditPath ], { encoding: 'utf8' } );
		assert.notEqual( overBudget.status, 0 );
		assert.match( overBudget.stderr, /exceeds total patch area budget/ );
		const nonManifoldReportPath = join( folder, 'mesh-audit-nonmanifold-regression.json' );
		await writeFile( nonManifoldReportPath, JSON.stringify( { ...meshAudit, nonManifoldRegression: { edges: 1, vertices: 2 } } ) );
		const nonManifoldRejected = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, atlas, join( folder, 'package-nonmanifold-regression' ), '3', '2048', nonManifoldReportPath ], { encoding: 'utf8' } );
		assert.notEqual( nonManifoldRejected.status, 0 );
		assert.match( nonManifoldRejected.stderr, /non-manifold regression/ );

		const badReport = { ...report, levels: report.levels.map( ( item, index ) => index ? item : { ...item, uvTriangleAreaPercent: 12 } ) };
		const badAtlas = join( folder, 'bad-atlas' );
		await mkdir( badAtlas );
		await writeFile( join( badAtlas, 'atlas-report.json' ), JSON.stringify( badReport ) );
		const rejected = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, badAtlas, join( folder, 'bad-output' ), '3', '2048' ], { encoding: 'utf8' } );
		assert.notEqual( rejected.status, 0 );
		assert.match( rejected.stderr, /UV area utilization/ );

		const blackGutterReport = { ...report, levels: report.levels.map( ( item, index ) => index ? item : { ...item, nonBlackPixelPercent: 72 } ) };
		await writeFile( join( badAtlas, 'atlas-report.json' ), JSON.stringify( blackGutterReport ) );
		const blackRejected = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, badAtlas, join( folder, 'black-output' ), '3', '2048' ], { encoding: 'utf8' } );
		assert.notEqual( blackRejected.status, 0 );
		assert.match( blackRejected.stderr, /black gutter risk/ );

		const unsafeMarginReport = { ...report, levels: report.levels.map( ( item, index ) => index === 3 ? { ...item, runtimeBakeMarginPixels: 1 } : item ) };
		await writeFile( join( badAtlas, 'atlas-report.json' ), JSON.stringify( unsafeMarginReport ) );
		const unsafeMarginRejected = spawnSync( process.execPath, [ resolve( 'bin/package-rebaked-lods.mjs' ), manifestPath, badAtlas, join( folder, 'unsafe-margin-output' ), '4', '4096' ], { encoding: 'utf8' } );
		assert.notEqual( unsafeMarginRejected.status, 0 );
		assert.match( unsafeMarginRejected.stderr, /below two texels/ );
	} finally {
		await rm( folder, { recursive: true, force: true } );
	}
} );
