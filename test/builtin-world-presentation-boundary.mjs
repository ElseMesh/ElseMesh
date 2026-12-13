import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile( new URL( '../src/App.js', import.meta.url ), 'utf8' );
const defaultWorld = await readFile( new URL( '../worlds/tidewater/default-world-package.js', import.meta.url ), 'utf8' );
const village = await readFile( new URL( '../worlds/tidewater/Village.js', import.meta.url ), 'utf8' );
const debrisRenderer = await readFile( new URL( '../src/world/Debris.js', import.meta.url ), 'utf8' );
const webglFallback = await readFile( new URL( '../src/fallback/WebGLFallback.js', import.meta.url ), 'utf8' );
const hostedReturn = app.indexOf( "if ( engine.backend === 'webgpu' && worldLink ) return this.initHostedPackageWorld( progress );" );

assert( hostedReturn >= 0, 'hosted WebGPU returns through the package-only route before built-in world initialization' );
for ( const factory of [ 'createVillage', 'createRocks', 'createReef', 'createBoatModel', 'createWhale' ] ) {
	assert( app.includes( `presentation?.${factory}` ) || app.includes( `presentation.${factory}` ), `App resolves ${factory} through the active world package` );
	assert( defaultWorld.includes( `${factory}: async` ), `the built-in world package provides ${factory}` );
}
assert.doesNotMatch( debrisRenderer, /DebrisShapes|KIND\./, 'the engine debris renderer does not import Tidewater shape IDs' );
assert.match( defaultWorld, /createDebris:[\s\S]*?import\( '\.\/tidewater\/DebrisPlacement\.js' \)[\s\S]*?isShadowCaster: debrisCastsShadow/, 'the Tidewater package provides its placer and shadow policy' );
assert.match( defaultWorld, /createWildlife:[\s\S]*?import\( '\.\/tidewater\/wildlife\/Wildlife\.js' \)/, 'the Tidewater world package provides its wildlife runtime' );
assert.match( app, /replaceWorldSourceCollisions\( this\.worldPackage\.source, this\.colliders \)/, 'the built-in WebGPU player uses source-authored collision data' );
assert.match( webglFallback, /replaceWorldSourceCollisions\( this\.defaultWorldPackage\.source, this\.app\.worldState\.colliders \)/, 'the built-in WebGL player uses the same source-authored collision data' );
assert.doesNotMatch( defaultWorld, /installGameplayColliders/, 'the built-in world no longer publishes a renderer-specific collision installer' );
assert.match( defaultWorld, /createVillage:[\s\S]*?import\( '\.\/tidewater\/Village\.js' \)/, 'the default package loads village construction from Tidewater' );
assert.match( village, /createVillageMaterialContext/, 'Tidewater creates its own village material context' );
assert.match( defaultWorld, /createBuilder:[\s\S]*?createInstancedProps/, 'the default package supplies Tidewater geometry factories to the generic debris renderer' );
assert.doesNotMatch( debrisRenderer, /from ['"].*(Props|GeoBuilder)\.js/, 'the generic debris renderer does not import Tidewater geometry content' );
assert.match( debrisRenderer, /createInstancedProps/, 'the generic debris renderer consumes world-provided geometry factories' );
assert.match( webglFallback, /replaceWorldSourceCollisions\( this\.defaultWorldPackage\.source, this\.app\.worldState\.colliders \)/, 'the WebGL built-in consumes the same source collision contract' );
assert.doesNotMatch( webglFallback, /pierWalkableHeightAt|pierStep|pierRail/, 'the engine fallback contains no Tidewater pier-collider recipe' );

console.log( 'Built-in world presentation loads only after the hosted WebGPU package-only route' );
