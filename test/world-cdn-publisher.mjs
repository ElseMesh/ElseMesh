import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { collectWorldCDNAssets, writePublishedInventory, wranglerUploadArguments } from '../tools/publish-world-cdn-assets.mjs';
import { worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';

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
		assets: [ { id: `sha256:${generatedDigest}`, bytes: generatedBytes.length, kind: 'glb' } ],
	};
	const generatedPlan = await collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory } );
	assert.equal( generatedPlan.length, 2, 'public generated payload inventory joins owner-approved static assets at publication time' );
	assert.equal( generatedPlan[ 1 ].objectPath, `public/sha256/${generatedDigest}` );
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
	await assert.rejects( collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory: { ...generatedInventory, worldId: 'elsemesh:other-fixture' } } ), /belongs to another world/, 'generated payload inventory must match the signed manifest world' );
	await assert.rejects( collectWorldCDNAssets( publicManifest, { assetsDirectory, cdnBaseURL, generatedInventory: { ...generatedInventory, assets: [ { ...generatedInventory.assets[ 0 ], bytes: generatedBytes.length + 1 } ] } } ), /wrong file type\/size/, 'generated payload length must match the local immutable object' );
	const publishedInventoryPath = path.join( directory, 'published-cdn-assets.json' );
	await writePublishedInventory( publishedInventoryPath, publicManifest, cdnBaseURL, generatedInventory, generatedPlan );
	const publishedInventory = JSON.parse( await readFile( publishedInventoryPath, 'utf8' ) );
	assert.equal( publishedInventory.protocol, 'elsemesh.published-assets/1' );
	assert.equal( publishedInventory.manifestSignature, publicManifest.signature );
	assert.equal( publishedInventory.sourceRevision, generatedInventory.sourceRevision );
	assert.equal( publishedInventory.cacheRevision, generatedInventory.cacheRevision );
	assert.equal( publishedInventory.assets.length, 2, 'published receipt lists only objects in the upload plan' );
	console.log( 'CDN publisher validates owner-signed assets and generated public inventory before planning immutable R2 uploads' );
} finally {
	await rm( directory, { recursive: true, force: true } );
}
