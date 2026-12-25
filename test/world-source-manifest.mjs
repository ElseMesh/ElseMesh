import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateWorldAssets, validateWorldComponents } from '../src/network/WorldConnector.js';
import { worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';
import { createWorldSource, isValidWorldCollisionCompound, validateWorldSource, WORLD_SOURCE_PROTOCOL } from '../src/network/WorldSource.js';
import { GENERIC_WORLD_EXPERIENCE } from '../src/network/WorldExperience.js';
import { movementProfileSelection, validateWorldRequirements } from '../src/network/WorldRules.js';
import { registerWorldComponent } from '../src/network/WorldComponentRegistry.js';
registerWorldComponent( 'elsemesh.fixture-vehicle/1', { vehicle: true, complexityTriangles: 1 } );

const temporaryRoot = process.env.PREFIX ? path.join( process.env.PREFIX, 'tmp' ) : '/var/tmp';
const root = await mkdtemp( path.join( temporaryRoot, 'elsemesh-generic-manifest-' ) );

const cylinderCompound = { cylinders: [ { center: [ 0, 0, 0 ], radius: 0.5, halfHeight: 1 } ] };
assert( isValidWorldCollisionCompound( cylinderCompound, [ 1, 1, 1 ] ), 'compound collision validates vertical cylinders' );
assert.equal( isValidWorldCollisionCompound( cylinderCompound, [ 1, 1, 2 ] ), false, 'compound cylinders reject non-uniform horizontal scale' );

try {
	const assetsPath = path.join( root, 'assets' );
	await mkdir( assetsPath );
	const bytes = Buffer.from( 'world-owned opaque component data' );
	const assetId = `sha256:${createHash( 'sha256' ).update( bytes ).digest( 'hex' )}`;
	await writeFile( path.join( assetsPath, assetId.slice( 'sha256:'.length ) ), bytes );
	const unselectedBytes = Buffer.from( 'world-owned asset not selected for CDN' );
	const unselectedAssetId = `sha256:${createHash( 'sha256' ).update( unselectedBytes ).digest( 'hex' )}`;
	await writeFile( path.join( assetsPath, unselectedAssetId.slice( 'sha256:'.length ) ), unselectedBytes );
	const source = createWorldSource( { worldId: 'elsemesh:generic-manifest-test', title: 'Generic manifest test' } );
	source.updatedAt = '2026-10-01T12:00:00Z';
	source.avatarOptions = [ { id: 'traveler', profileId: 'elsemesh.avatar.stock-male/1', label: 'Traveler', palette: { shirt: '#aabbcc' } } ];
	source.entryPointActionLabel = 'Enter';
	source.entryPointPrompt = 'Choose a start';
	source.entryPoints = [ { id: 'start', label: 'Start here', position: [ 1, 2, 3 ], yaw: 0, avatarOptionId: 'traveler' } ];
	source.rules.requiredFeatures = [ 'elsemesh.static-glb/1' ];
	const oldSource = {
		...source,
		rules: { ...source.rules, requiredFeatures: [ 'elsemesh.portal-preview-static/1', 'elsemesh.portal-handoff/1' ] },
		objects: [
			{ id: 'elsemesh-object:old-placeholder', kind: 'asset-instance', label: 'Old placeholder', assetId, priority: 'portal-preview', transform: { position: [ 0, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: false, shape: 'none' } },
			{ id: 'elsemesh-object:old-main', kind: 'asset-instance', label: 'Main object', assetId, priority: 'visible', replacesObjectId: 'elsemesh-object:old-placeholder', transform: { position: [ 0, 0, 0 ], yaw: 0 }, scale: [ 1, 1, 1 ], collision: { enabled: false, shape: 'none' } },
		],
	};
	assert.throws( () => validateWorldSource( oldSource, { allowUnregisteredBehaviors: true } ), /Retired portal-preview feature|Unsupported world object field/, 'source validators reject the pre-release portal-preview schema' );
	const oldPrioritySource = { ...oldSource, rules: { ...oldSource.rules, requiredFeatures: [ 'elsemesh.portal-handoff/1' ] } };
	assert.throws( () => validateWorldSource( oldPrioritySource, { allowUnregisteredBehaviors: true } ), /Invalid or duplicate object record/, 'source validation rejects the retired priority token' );
	const oldReplacementSource = { ...oldPrioritySource, objects: oldPrioritySource.objects.map( object => ( { ...object, priority: 'visible' } ) ) };
	assert.throws( () => validateWorldSource( oldReplacementSource, { allowUnregisteredBehaviors: true } ), /Unsupported world object field/, 'source validation rejects the retired replacement relation' );
	const oldSourcePath = path.join( root, 'old-world-source.json' );
	const oldManifestPath = path.join( root, 'old-world-manifest.json' );
	await writeFile( oldSourcePath, JSON.stringify( oldSource ) );
	assert.throws( () => execFileSync( process.execPath, [ 'tools/world-source-to-manifest.mjs', '--source', oldSourcePath, '--owner', 'owner-peer', '--assets', assetsPath, '--out', oldManifestPath ], { stdio: 'pipe' } ), error => /Retired portal-preview feature|Unsupported world object field/.test( error.stderr.toString() ), 'the publishing converter rejects rather than migrates legacy source' );
	assert.equal( await readFile( oldSourcePath, 'utf8' ), JSON.stringify( oldSource ), 'rejected conversion leaves owner source unchanged' );
	source.rules.avatarPolicy = { allowedProfiles: [ 'elsemesh.avatar.stock-male/1' ] };
	source.rules.vehiclePolicy = { enabled: true, maxSpeed: 8, maxCombinedComplexity: 50000, allowedCombinations: [ { avatarProfileId: 'elsemesh.avatar.stock-male/1', vehicleType: 'elsemesh.downeast-boat/1' } ] };
	source.rules.movementProfiles = { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 0.45, maxWalkableSlopeDegrees: 34 } }, vehicles: { 'elsemesh.downeast-boat/1': { stepHeightMeters: 0.3, maxWalkableSlopeDegrees: 24 } } };
	source.experience = { ...GENERIC_WORLD_EXPERIENCE, behaviors: { 'elsemesh.fixture-world-behavior/1': { ownerData: true } } };
	source.components = [ {
		id: 'elsemesh-component:opaque-fixture',
		type: 'elsemesh.static-glb/1',
		priority: 'visible',
		streamingBounds: { center: [ 0, 0, 0 ], radius: 8, maxDistanceMeters: 24 },
		assets: [ { assetId, kind: 'example-binary/1' } ],
		data: { ownerDefined: { nested: [ 1, true, 'opaque' ] } },
	} ];
	source.components.push( {
		...source.components[ 0 ],
		id: 'elsemesh-component:unselected-fixture',
		assets: [ { assetId: unselectedAssetId, kind: 'example-binary/1' } ],
	} );
	assert.equal( WORLD_SOURCE_PROTOCOL, 'elsemesh.world-source/1' );
	for ( const protocol of [ 'elsemesh.world-source/2', 'elsemesh.world-source/3' ] ) assert.throws( () => validateWorldSource( { ...source, protocol } ), /Unsupported world source format/, `pre-release protocol ${protocol} is not accepted` );
	assert.throws( () => validateWorldSource( source ), /does not support required world behavior/, 'runtime source validation requires an installed behavior provider' );
	assert.doesNotThrow( () => validateWorldSource( source, { allowUnregisteredBehaviors: true } ), 'source packaging can preserve a syntactically valid external behavior without executing or importing it' );
	assert.throws( () => validateWorldSource( { ...source, components: [ { ...source.components[ 0 ], data: [] } ] }, { allowUnregisteredBehaviors: true } ), /component envelope/ );
	assert.throws( () => validateWorldSource( { ...source, components: [ { ...source.components[ 0 ], extra: true } ] }, { allowUnregisteredBehaviors: true } ), /component envelope/ );

	await writeFile( path.join( root, 'world-source.json' ), JSON.stringify( source ) );
	const outputs = [ 'first.json', 'second.json' ];
	for ( const output of outputs ) execFileSync( process.execPath, [
		'tools/world-source-to-manifest.mjs', '--source', path.join( root, 'world-source.json' ),
		'--owner', 'owner-peer', '--assets', assetsPath, '--out', path.join( root, output ),
	], { stdio: 'pipe' } );
	const [ first, second ] = await Promise.all( outputs.map( output => readFile( path.join( root, output ) ) ) );
	assert.deepEqual( first, second, 'generic manifest conversion is byte deterministic' );
	const manifest = JSON.parse( first );
	assert.equal( manifest.discoverable, false, 'a new world remains outside public discovery unless the owner explicitly opts in' );
	assert.deepEqual( manifest.components, source.components, 'component envelope and opaque data survive conversion unchanged' );
	assert.deepEqual( manifest.avatarOptions, source.avatarOptions, 'world-authored registered avatar options survive source-to-manifest conversion' );
	assert.deepEqual( manifest.entryPoints, source.entryPoints, 'entry points retain their selected avatar option reference' );
	assert.equal( manifest.entryPointPrompt, source.entryPointPrompt );
	assert.equal( manifest.entryPointActionLabel, source.entryPointActionLabel );
	assert.deepEqual( manifest.assets, [
		{ id: assetId, bytes: bytes.length, kind: 'example-binary/1', priority: 'visible' },
		{ id: unselectedAssetId, bytes: unselectedBytes.length, kind: 'example-binary/1', priority: 'visible' },
	], 'asset inventory derives only from generic references' );
	const cdnOutput = path.join( root, 'cdn.json' );
	assert.throws( () => execFileSync( process.execPath, [
		'tools/world-source-to-manifest.mjs', '--source', path.join( root, 'world-source.json' ),
		'--owner', 'owner-peer', '--assets', assetsPath, '--out', cdnOutput, '--cdn-base-url', 'https://assets.example.net/shared-content',
	], { stdio: 'pipe' } ), error => error.stderr.toString().includes( 'Private asset delivery cannot set --cdn-base-url' ), 'private asset delivery is the default and blocks accidental public publication' );
	source.contentDelivery = { mode: 'hybrid', publicAssetIds: [ assetId ] };
	await writeFile( path.join( root, 'world-source.json' ), JSON.stringify( source ) );
	execFileSync( process.execPath, [
		'tools/world-source-to-manifest.mjs', '--source', path.join( root, 'world-source.json' ),
		'--owner', 'owner-peer', '--assets', assetsPath, '--out', cdnOutput, '--cdn-base-url', 'https://assets.example.net/shared-content',
	], { stdio: 'pipe' } );
	const cdnManifest = JSON.parse( await readFile( cdnOutput, 'utf8' ) );
	assert.equal( cdnManifest.contentDelivery, 'hybrid' );
	assert.equal( cdnManifest.cdnBaseURL, 'https://assets.example.net/shared-content', 'the owner-signed manifest carries the canonical CDN base for eligible derived content' );
	assert.equal( cdnManifest.assets.find( asset => asset.id === assetId ).cdnURL, worldAssetCDNURL( 'https://assets.example.net/shared-content', assetId ), 'opted-in worlds emit the same digest URL for shared bytes' );
	assert.equal( cdnManifest.assets.find( asset => asset.id === unselectedAssetId ).cdnURL, undefined, 'hybrid delivery leaves unselected assets without a public CDN URL' );
	assert.doesNotThrow( () => validateWorldAssets( cdnManifest.assets, cdnManifest.contentDelivery ) );
	assert.throws( () => validateWorldAssets( [ { ...cdnManifest.assets[ 0 ], cdnURL: `https://assets.example.net/shared-content/sha256/${'f'.repeat( 64 )}` } ] ), /invalid asset/, 'manifest validation binds the CDN URL to the signed content ID' );
	const publicOutput = path.join( root, 'public.json' );
	source.contentDelivery = { mode: 'public', publicAssetIds: [] };
	await writeFile( path.join( root, 'world-source.json' ), JSON.stringify( source ) );
	execFileSync( process.execPath, [ 'tools/world-source-to-manifest.mjs', '--source', path.join( root, 'world-source.json' ), '--owner', 'owner-peer', '--assets', assetsPath, '--out', publicOutput, '--cdn-base-url', 'https://assets.example.net/shared-content' ], { stdio: 'pipe' } );
	const publicManifest = JSON.parse( await readFile( publicOutput, 'utf8' ) );
	assert.equal( publicManifest.contentDelivery, 'public' );
	assert.equal( publicManifest.cdnBaseURL, 'https://assets.example.net/shared-content' );
	assert( publicManifest.assets.every( asset => asset.cdnURL ), 'public mode marks every world asset for CDN publication' );
	assert.doesNotThrow( () => validateWorldAssets( publicManifest.assets, publicManifest.contentDelivery ) );
	assert.doesNotThrow( () => validateWorldRequirements( manifest ) );
	assert.deepEqual( movementProfileSelection( { components: [ { type: 'elsemesh.fixture-vehicle/1' } ] }, 'elsemesh.avatar.stock-male/1' ), { avatarProfileId: 'elsemesh.avatar.stock-male/1', vehicleType: 'elsemesh.fixture-vehicle/1' }, 'renderer clients select the same authored profile for a single world vehicle type' );
	assert.equal( movementProfileSelection( { components: [ { type: 'elsemesh.fixture-vehicle/1' } ] }, 'elsemesh.avatar.stock-male/1', 'elsemesh.other-vehicle/1' ).vehicleType, null, 'an undeclared vehicle never receives a movement profile' );
	assert.deepEqual( manifest.rules.avatarPolicy, source.rules.avatarPolicy, 'avatar allowlist survives deterministic manifest conversion' );
	assert.deepEqual( manifest.rules.vehiclePolicy, source.rules.vehiclePolicy, 'vehicle pair moderation survives deterministic manifest conversion' );
	assert.deepEqual( manifest.rules.movementProfiles, source.rules.movementProfiles, 'avatar and vehicle step capabilities survive deterministic manifest conversion' );
	assert.throws( () => validateWorldSource( { ...source, rules: { ...source.rules, avatarPolicy: { allowedProfiles: [ 'elsemesh.avatar.stock-male/1', 'elsemesh.avatar.stock-male/1' ] } } }, { allowUnregisteredBehaviors: true } ), /avatar policy/, 'source rejects duplicate avatar profile rules' );
	assert.throws( () => validateWorldRequirements( { ...manifest, rules: { ...manifest.rules, vehiclePolicy: { ...manifest.rules.vehiclePolicy, allowedCombinations: [ ...manifest.rules.vehiclePolicy.allowedCombinations, ...manifest.rules.vehiclePolicy.allowedCombinations ] } } } ), /duplicate/, 'manifest rejects duplicate avatar and vehicle pairs' );
	assert.throws( () => validateWorldRequirements( { ...manifest, rules: { ...manifest.rules, movementProfiles: { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 1.6 } } } } } ), /movement profile/, 'manifest rejects excessive avatar step capability' );
	const verticalSlopeManifest = { ...manifest, rules: { ...manifest.rules, movementProfiles: { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 0.4, maxWalkableSlopeDegrees: 90 } } } } };
	assert.throws( () => validateWorldRequirements( verticalSlopeManifest ), /movement profile/, 'manifest rejects a vertical walkable-slope limit' );
	assert.throws( () => validateWorldRequirements( { ...manifest, rules: { ...manifest.rules, movementProfiles: { avatars: { 'elsemesh.avatar.stock-male/1': { stepHeightMeters: 0.4, extra: true } } } } } ), /movement profile/, 'manifest rejects undeclared movement capability fields' );
	assert.doesNotThrow( () => validateWorldComponents( manifest.components, manifest.rules, new Set(), manifest.assets, manifest.objects ) );
	console.log( 'ok generic source-to-manifest conversion' );
} finally {
	await rm( root, { recursive: true, force: true } );
}
