import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectWorldCDNAssets, publishWorldCDNAssetsToDirectory, validateCloudflarePagesAssetPlan, wranglerPagesDeployArguments, wranglerUploadArguments } from '../tools/publish-world-cdn-assets.mjs';
import { worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';
import { localMeshLODAssetID } from '../src/network/LocalRegionStaticModels.js';

function base58( bytes ) {
	const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
	let value = 0n;
	for ( const byte of bytes ) value = value * 256n + BigInt( byte );
	let encoded = '';
	while ( value > 0n ) { encoded = alphabet[ Number( value % 58n ) ] + encoded; value /= 58n; }
	for ( const byte of bytes ) { if ( byte !== 0 ) break; encoded = `1${encoded}`; }
	return encoded;
}

function canonicalJSON( value ) {
	if ( Array.isArray( value ) ) return `[${value.map( canonicalJSON ).join( ',' )}]`;
	if ( value && typeof value === 'object' ) return `{${Object.keys( value ).sort().map( key => `${JSON.stringify( key )}:${canonicalJSON( value[ key ] )}` ).join( ',' )}}`;
	return JSON.stringify( value );
}

const root = process.env.PREFIX ? path.join( process.env.PREFIX, 'tmp' ) : '/var/tmp';
const directory = await mkdtemp( path.join( root, 'elsemesh-cdn-publisher-' ) );
try {
	const assetsDirectory = path.join( directory, 'assets' );
	await mkdir( assetsDirectory );
	const bytes = Buffer.from( 'owner opted-in public asset' );
	const digest = createHash( 'sha256' ).update( bytes ).digest( 'hex' );
	const assetID = `sha256:${digest}`;
	await writeFile( path.join( assetsDirectory, digest ), bytes );
	const cdnBaseURL = 'https://assets.example.net/public';
	const { publicKey: key, privateKey } = generateKeyPairSync( 'ed25519' );
	const rawKey = key.export( { type: 'spki', format: 'der' } ).subarray( -32 );
	const protobufKey = Buffer.concat( [ Buffer.from( [ 8, 1, 18, 32 ] ), rawKey ] );
	const publicKey = protobufKey.toString( 'base64' );
	const signer = base58( Buffer.concat( [ Buffer.from( [ 0, protobufKey.length ] ), protobufKey ] ) );
	const payload = {
		protocol: 'elsemesh.world/1', worldId: 'elsemesh:cdn-publisher-fixture', ownerPeerId: signer, contentDelivery: 'hybrid', cdnBaseURL,
		assets: [
			{ id: assetID, bytes: bytes.length, kind: 'glb', priority: 'visible', cdnURL: worldAssetCDNURL( cdnBaseURL, assetID ) },
			{ id: `sha256:${'a'.repeat( 64 )}`, bytes: 2, kind: 'glb', priority: 'background' },
		],
	};
	const unsigned = { protocol: 'elsemesh.world/1', signer, publicKey, payload };
	const manifest = { ...unsigned, signature: signBytes( null, Buffer.from( canonicalJSON( unsigned ) ), privateKey ).toString( 'base64' ) };
	const plan = await collectWorldCDNAssets( manifest, { assetsDirectory, cdnBaseURL } );
	assert.equal( plan.length, 1, 'only signed assets with an explicit public CDN URL are selected' );
	assert.deepEqual( { objectPath: plan[ 0 ].objectPath, contentType: plan[ 0 ].contentType, cacheControl: plan[ 0 ].cacheControl }, {
		objectPath: `public/sha256/${digest}`,
		contentType: 'model/gltf-binary',
		cacheControl: 'public, max-age=31536000, immutable',
	} );
	assert.deepEqual( wranglerUploadArguments( 'shared-world-assets', plan[ 0 ] ), [
		'r2', 'object', 'put', `shared-world-assets/public/sha256/${digest}`, '--file', path.join( assetsDirectory, digest ), '--remote',
		'--content-type', 'model/gltf-binary', '--cache-control', 'public, max-age=31536000, immutable',
	], 'upload command targets the digest key and sets immutable CDN metadata' );
	await assert.rejects( collectWorldCDNAssets( { ...manifest, signature: Buffer.alloc( 64 ).toString( 'base64' ) }, { assetsDirectory, cdnBaseURL } ), /signature/i, 'publisher rejects an altered owner signature' );
	const changedBase = 'https://other.example.net/public';
	await assert.rejects( collectWorldCDNAssets( manifest, { assetsDirectory, cdnBaseURL: changedBase } ), /shared CDN base URL/, 'publisher refuses to upload a URL signed for a different public location' );
	const generatedBytes = Buffer.from( 'generated cell payload' );
	const generatedDigest = createHash( 'sha256' ).update( generatedBytes ).digest( 'hex' );
	const generatedMeshSourceID = localMeshLODAssetID( '/Game/Selected Mesh', '', 0 );
	await writeFile( path.join( assetsDirectory, generatedDigest ), generatedBytes );
	const publicPayload = {
		...payload,
		contentDelivery: 'public',
		assets: [ { id: assetID, bytes: bytes.length, kind: 'glb', priority: 'visible', cdnURL: worldAssetCDNURL( cdnBaseURL, assetID ) } ],
	};
	const publicUnsigned = { ...unsigned, payload: publicPayload };
	const publicManifest = { ...publicUnsigned, signature: signBytes( null, Buffer.from( canonicalJSON( publicUnsigned ) ), privateKey ).toString( 'base64' ) };
	const generatedInventory = {
		protocol: 'elsemesh.generated-assets/1', worldId: publicPayload.worldId, sourceRevision: 'provider-revision-fixture', cacheRevision: 'provider-revision-fixture:converter',
		assets: [ { id: `sha256:${generatedDigest}`, bytes: generatedBytes.length, kind: 'glb', sourceIds: [ generatedMeshSourceID ] } ],
	};
	const generatedPlan = await collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory } );
	assert.equal( generatedPlan.length, 2, 'public generated payload inventory joins owner-approved static assets at publication time' );
	assert.equal( generatedPlan[ 1 ].objectPath, `public/sha256/${generatedDigest}` );
	await assert.rejects( collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory: {
		...generatedInventory, assets: [ { ...generatedInventory.assets[ 0 ], sourceIds: [ 'local-mesh-lod:%2fGame::0' ] } ],
	} } ), /invalid asset reference/, 'generated source aliases must use canonical encoded local-mesh IDs' );
	assert.doesNotThrow( () => validateCloudflarePagesAssetPlan( generatedPlan ), 'small immutable assets fit the Pages plan' );
	assert.throws( () => validateCloudflarePagesAssetPlan( [ { id: 'fixture', bytes: 25 * 1024 * 1024 + 1 } ] ), /25 MiB per-file limit/ );
	assert.throws( () => validateCloudflarePagesAssetPlan( Array.from( { length: 20_000 }, () => ( { bytes: 1 } ) ) ), /20,000-file limit including _headers/ );
	const hybridPlan = await collectWorldCDNAssets( manifest, { assetsDirectory, cdnBaseURL, generatedInventory } );
	assert.equal( hybridPlan.length, 1, 'hybrid mode does not publish generated payloads outside the signed asset allowlist' );
	const hybridPublicPayload = {
		...payload,
		assets: [
			payload.assets[ 0 ],
			{ id: `sha256:${generatedDigest}`, bytes: generatedBytes.length, kind: 'glb', priority: 'visible', cdnURL: worldAssetCDNURL( cdnBaseURL, `sha256:${generatedDigest}` ) },
			payload.assets[ 1 ],
		],
	};
	const hybridUnsigned = { ...unsigned, payload: hybridPublicPayload };
	const hybridManifest = { ...hybridUnsigned, signature: signBytes( null, Buffer.from( canonicalJSON( hybridUnsigned ) ), privateKey ).toString( 'base64' ) };
	const hybridGeneratedPlan = await collectWorldCDNAssets( hybridManifest, { assetsDirectory, cdnBaseURL, generatedInventory } );
	assert.equal( hybridGeneratedPlan.length, 2, 'hybrid mode publishes a generated payload only when the owner signed it into the allowlist' );
	assert.deepEqual( hybridGeneratedPlan.find( asset => asset.id === `sha256:${generatedDigest}` )?.sourceIds, [ generatedMeshSourceID ], 'hybrid publication preserves aliases only for the signed allow-listed object' );
	await assert.rejects( collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory: { ...generatedInventory, worldId: 'elsemesh:other-fixture' } } ), /belongs to another world/, 'generated payload inventory must match the signed manifest world' );
	await assert.rejects( collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory: { ...generatedInventory, assets: [ { ...generatedInventory.assets[ 0 ], bytes: generatedBytes.length + 1 } ] } } ), /wrong file type\/size/, 'generated payload length must match the local immutable object' );
	const manifestPath = path.join( directory, 'world.signed.json' );
	const generatedInventoryPath = path.join( directory, 'generated-assets.json' );
	await writeFile( manifestPath, JSON.stringify( publicManifest ) );
	await writeFile( generatedInventoryPath, JSON.stringify( generatedInventory ) );
	const publisherScript = fileURLToPath( new URL( '../tools/publish-world-cdn-assets.mjs', import.meta.url ) );
	const successWrangler = path.join( directory, 'wrangler-success' );
	await writeFile( successWrangler, '#!/usr/bin/env node\nprocess.exit( 0 );\n', { mode: 0o700 } );
	const implicitRemotePublish = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--bucket', 'shared-world-assets', '--cdn-base-url', cdnBaseURL, '--publish',
	], { encoding: 'utf8', env: { ...process.env, ELSEMESH_WRANGLER: successWrangler } } );
	assert.notEqual( implicitRemotePublish.status, 0, 'remote publication refuses ambient Wrangler selection' );
	assert.match( implicitRemotePublish.stderr, /explicit --wrangler path controlled by the world operator/, 'remote publication explains the required operator-controlled tool path' );
	const implicitPagesPublish = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--output-dir', path.join( directory, 'implicit-pages'), '--cdn-base-url', cdnBaseURL,
		'--publish', '--cloudflare-pages', '--pages-project', 'elsemesh-cdn-fixture',
	], { encoding: 'utf8', env: { ...process.env, ELSEMESH_WRANGLER: successWrangler } } );
	assert.notEqual( implicitPagesPublish.status, 0, 'Pages publication refuses ambient Wrangler selection' );
	assert.match( implicitPagesPublish.stderr, /explicit --wrangler path controlled by the world operator/, 'Pages publication requires the same credential boundary' );
	const publishedInventoryPath = path.join( directory, 'published-cdn-assets.json' );
	const publish = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--bucket', 'shared-world-assets', '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--published-inventory', publishedInventoryPath, '--wrangler', successWrangler,
	], { encoding: 'utf8' } );
	assert.equal( publish.status, 0, publish.stderr || publish.stdout );
	const publishedInventory = JSON.parse( await readFile( publishedInventoryPath, 'utf8' ) );
	assert.equal( publishedInventory.protocol, 'elsemesh.published-assets/1' );
	assert.equal( publishedInventory.manifestSignature, publicManifest.signature );
	assert.equal( publishedInventory.sourceRevision, generatedInventory.sourceRevision );
	assert.equal( publishedInventory.cacheRevision, generatedInventory.cacheRevision );
	assert.equal( publishedInventory.assets.length, 2, 'published receipt lists only objects in the upload plan' );
	assert.deepEqual( publishedInventory.assets.find( asset => asset.id === `sha256:${generatedDigest}` )?.sourceIds, [ generatedMeshSourceID ], 'published receipt preserves generated source-key aliases for worldd selected-cell mapping' );
	const staticDirectory = path.join( directory, 'static-origin' );
	await publishWorldCDNAssetsToDirectory( generatedPlan, staticDirectory );
	const staticAssetPath = path.join( staticDirectory, 'public', 'sha256', generatedDigest );
	assert.deepEqual( await readFile( staticAssetPath ), generatedBytes, 'static publication writes the content-addressed bytes below the signed URL path' );
	assert.equal( ( await stat( staticAssetPath ) ).mode & 0o777, 0o644, 'published static files are readable by a web server' );
	await publishWorldCDNAssetsToDirectory( generatedPlan, staticDirectory );
	await assert.rejects( publishWorldCDNAssetsToDirectory( [ { ...generatedPlan[ 0 ], objectPath: '../outside' } ], staticDirectory ), /unsafe/i, 'publication rejects path traversal' );
	const staticReceiptPath = path.join( directory, 'static-published-cdn-assets.json' );
	const publishStatic = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--output-dir', staticDirectory, '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--published-inventory', staticReceiptPath,
	], { encoding: 'utf8' } );
	assert.equal( publishStatic.status, 0, publishStatic.stderr || publishStatic.stdout );
	assert.equal( JSON.parse( await readFile( staticReceiptPath, 'utf8' ) ).assets.length, 2, 'static publication emits the same worldd receipt after staging all files' );
	const pagesDirectory = path.join( directory, 'pages-origin' );
	const pagesReceiptPath = path.join( directory, 'pages-published-cdn-assets.json' );
	const publishPages = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--output-dir', pagesDirectory, '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--cloudflare-pages', '--published-inventory', pagesReceiptPath,
	], { encoding: 'utf8' } );
	assert.equal( publishPages.status, 0, publishPages.stderr || publishPages.stdout );
	assert.equal( await readFile( path.join( pagesDirectory, '_headers' ), 'utf8' ), '/public/sha256/*\n  Cache-Control: public, max-age=31536000, immutable\n', 'Pages output applies immutable one-year caching to the signed CDN path' );
	assert.equal( JSON.parse( await readFile( pagesReceiptPath, 'utf8' ) ).assets.length, 2, 'Pages staging emits the same worldd receipt only after all assets are staged' );
	assert.deepEqual( wranglerPagesDeployArguments( pagesDirectory, 'elsemesh-cdn-fixture', 'main' ), [ 'pages', 'deploy', pagesDirectory, '--project-name', 'elsemesh-cdn-fixture', '--branch', 'main' ] );
	await assert.rejects( publishWorldCDNAssetsToDirectory( [ { ...generatedPlan[ 0 ], objectPath: `bad*/sha256/${assetID.slice( 'sha256:'.length )}` } ], path.join( directory, 'unsafe-pages-origin' ), { cloudflarePages: true } ), /segment unsafe for _headers rules/ );
	const pagesDeployArgumentsPath = path.join( directory, 'pages-deploy-arguments.json' );
	const pagesWrangler = path.join( directory, 'wrangler-pages-record-arguments' );
	await writeFile( pagesWrangler, '#!/usr/bin/env node\nconst { writeFileSync } = require( "node:fs" );\nwriteFileSync( process.env.ELSEMESH_TEST_PAGES_ARGS, JSON.stringify( process.argv.slice( 2 ) ) );\n', { mode: 0o700 } );
	const deployedPagesReceiptPath = path.join( directory, 'deployed-pages-receipt.json' );
	const deployPages = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--output-dir', pagesDirectory, '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--cloudflare-pages', '--pages-project', 'elsemesh-cdn-fixture',
		'--pages-branch', 'main', '--published-inventory', deployedPagesReceiptPath, '--wrangler', pagesWrangler,
	], { encoding: 'utf8', env: { ...process.env, ELSEMESH_TEST_PAGES_ARGS: pagesDeployArgumentsPath } } );
	assert.equal( deployPages.status, 0, deployPages.stderr || deployPages.stdout );
	assert.deepEqual( JSON.parse( await readFile( pagesDeployArgumentsPath, 'utf8' ) ), [ 'pages', 'deploy', pagesDirectory, '--project-name', 'elsemesh-cdn-fixture', '--branch', 'main' ] );
	assert.equal( JSON.parse( await readFile( deployedPagesReceiptPath, 'utf8' ) ).assets.length, 2, 'Pages receipt is written after a successful deployment command' );
	const failedPagesWrangler = path.join( directory, 'wrangler-pages-failure' );
	await writeFile( failedPagesWrangler, '#!/usr/bin/env node\nprocess.exit( 23 );\n', { mode: 0o700 } );
	const failedPagesReceiptPath = path.join( directory, 'failed-pages-receipt.json' );
	const failedPagesDeploy = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--output-dir', pagesDirectory, '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--cloudflare-pages', '--pages-project', 'elsemesh-cdn-fixture',
		'--published-inventory', failedPagesReceiptPath, '--wrangler', failedPagesWrangler,
	], { encoding: 'utf8' } );
	assert.notEqual( failedPagesDeploy.status, 0, 'a failed Pages deployment must not create a worldd publication receipt' );
	await assert.rejects( readFile( failedPagesReceiptPath ), { code: 'ENOENT' }, 'a Pages failure leaves the worldd receipt unavailable' );
	await writeFile( staticAssetPath, 'corrupted immutable content' );
	await assert.rejects( publishWorldCDNAssetsToDirectory( generatedPlan, staticDirectory ), /not the expected immutable asset/, 'static publication refuses to silently replace a corrupted digest path' );
	const failureMarker = path.join( directory, 'wrangler-first-upload-complete' );
	const failingWrangler = path.join( directory, 'wrangler-fails-second-upload' );
	await writeFile( failingWrangler, `#!/usr/bin/env node\nconst { existsSync, writeFileSync } = require( 'node:fs' );\nconst marker = process.env.ELSEMESH_TEST_UPLOAD_MARKER;\nif ( existsSync( marker ) ) process.exit( 23 );\nwriteFileSync( marker, 'uploaded-one' );\n`, { mode: 0o700 } );
	const failedReceiptPath = path.join( directory, 'failed-published-cdn-assets.json' );
	const failedPublish = spawnSync( process.execPath, [ publisherScript,
		'--manifest', manifestPath, '--assets', assetsDirectory, '--bucket', 'shared-world-assets', '--cdn-base-url', cdnBaseURL,
		'--generated-inventory', generatedInventoryPath, '--publish', '--published-inventory', failedReceiptPath, '--wrangler', failingWrangler,
	], { encoding: 'utf8', env: { ...process.env, ELSEMESH_TEST_UPLOAD_MARKER: failureMarker } } );
	assert.notEqual( failedPublish.status, 0, 'a failed R2 upload must fail the publishing command' );
	await assert.rejects( readFile( failedReceiptPath ), { code: 'ENOENT' }, 'a partial upload must not produce a worldd publication receipt' );
	console.log( 'CDN publisher validates owner-signed assets for immutable R2, static-origin, and Cloudflare Pages publication' );
} finally {
	await rm( directory, { recursive: true, force: true } );
}
