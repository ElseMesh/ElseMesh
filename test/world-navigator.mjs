import assert from 'node:assert/strict';
import { brandMark, icon } from '../src/ui/icons.js';

class Element {
	constructor( tag ) {
		this.tagName = tag.toUpperCase(); this.localName = tag; this.children = []; this.style = { setProperty: ( key, value ) => { this.style[ key ] = value; } }; this.attributes = {}; this.className = '';
		this.classList = { toggle: ( name, on ) => { const names = new Set( this.className.split( /\s+/ ).filter( Boolean ) ); if ( on ) names.add( name ); else names.delete( name ); this.className = [ ...names ].join( ' ' ); } };
		this.width = 0; this.height = 0; this.clientWidth = 160;
	}
	set innerHTML( value ) {
		this._html = value;
		if ( this.className.includes( 'em-world-nav-marker' ) ) {
			this.firstChild = new Element( 'b' ); this.lastChild = new Element( 'i' ); this.append( this.firstChild, this.lastChild );
		} else if ( this.className.includes( 'em-world-nav' ) ) {
			this.view = new Element( 'div' ); this.view.className = 'em-world-nav-view';
			this.canvas = new Element( 'canvas' ); this.marks = new Element( 'div' ); this.marks.className = 'em-world-nav-marks'; this.view.append( this.canvas, this.marks ); this.append( this.view );
		}
	}
	get innerHTML() { return this._html; }
	setAttribute( key, value ) { this.attributes[ key ] = value; }
	replaceChildren( ...els ) { this.children = []; this.append( ...els ); }
	append( ...els ) { for ( const el of els ) { el.parent = this; this.children.push( el ); } }
	remove() { if ( this.parent ) this.parent.children = this.parent.children.filter( el => el !== this ); }
	querySelector( selector ) { if ( selector.includes( 'em-world-nav-view' ) ) return this.view; if ( selector === 'canvas' ) return this.canvas; if ( selector.includes( 'em-world-nav-marks' ) ) return this.marks; return null; }
	getContext() { return { drawImage: ( source ) => { this.drawnSource = source; } }; }
}

class ParsedSVGElement {
	constructor( localName, attributes = {}, children = [] ) {
		this.nodeType = 1; this.localName = localName; this.namespaceURI = 'http://www.w3.org/2000/svg';
		this.attributes = Object.entries( attributes ).map( ( [ name, value ] ) => ( { name, value } ) ); this.childNodes = children;
	}
}

const safeIconSource = '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z" fill="currentColor"/></svg>';
const unsafeIconSource = '<svg onload="run()"><script>run()</script><path d="M2 2h20v20H2z" onload="run()" fill="url(https://attacker.invalid/x)"/><foreignObject><iframe/></foreignObject></svg>';
const parsedIcons = new Map( [
	[ safeIconSource, new ParsedSVGElement( 'svg', { viewBox: '0 0 24 24', onload: 'run()' }, [ new ParsedSVGElement( 'path', { d: 'M2 2h20v20H2z', fill: 'currentColor' } ) ] ) ],
	[ unsafeIconSource, new ParsedSVGElement( 'svg', { onload: 'run()' }, [
		new ParsedSVGElement( 'script' ),
		new ParsedSVGElement( 'path', { d: 'M2 2h20v20H2z', onload: 'run()', fill: 'url(https://attacker.invalid/x)' } ),
		new ParsedSVGElement( 'foreignObject' ),
	] ) ],
] );
globalThis.DOMParser = class { parseFromString( source ) { return { documentElement: parsedIcons.get( source ) || new ParsedSVGElement( 'parsererror' ) }; } };
globalThis.document = { head: new Element( 'head' ), createElement: tag => new Element( tag ), createElementNS: ( _namespace, tag ) => new Element( tag ) };
const { WorldNavigator } = await import( '../src/ui/WorldNavigator.js' );
const parent = new Element( 'main' );
const nav = new WorldNavigator( parent, { labels: [ { text: 'N', x: 0, z: -1 }, { text: 'E', x: 1, z: 0 } ] } );
const map = new Element( 'canvas' ); map.width = map.height = 128;
nav.setMap( map, { minX: -64, maxX: 64, minZ: -64, maxZ: 64 } );
nav.update( { position: { x: 0, z: 0 }, forward: { x: 1, z: 0 }, markers: [ { id: 'keep', position: { x: 10, z: 0 }, label: 'H', highlighted: true } ] } );
assert.equal( nav.canvas.drawnSource, map, 'engine widget displays the world-supplied map canvas' );
assert.match( nav.canvas.style.transform, /rotate\(/, 'the engine rotates the supplied map to the world-supplied heading' );
assert.equal( nav.labelsDOM.map( label => label.textContent ).join( '' ), 'NE', 'the world chooses compass labels' );
assert.equal( nav.markers.size, 1, 'the engine creates markers from world data' );
assert.equal( nav.markers.get( 'keep' ).el.className.includes( 'is-hot' ), true, 'world data can highlight a marker' );
nav.update( { position: { x: 0, z: 0 }, markers: [ { id: 'safe-svg', position: { x: 1, z: 0 }, icon: safeIconSource, label: 'S', color: '#abc' } ] } );
const safeMarker = nav.markers.get( 'safe-svg' );
const safeIcon = safeMarker.icon.children[ 0 ];
assert.equal( safeIcon.localName, 'svg', 'basic world-provided SVG icons remain available' );
assert.equal( safeIcon.attributes.onload, undefined, 'world-provided SVG event handlers are discarded' );
assert.equal( safeMarker.el.style['--em-nav-marker-color'], '#abc', 'valid marker colors remain available' );
nav.update( { position: { x: 0, z: 0 }, markers: [ { id: 'unsafe-svg', position: { x: 1, z: 0 }, icon: unsafeIconSource, label: 'U', color: 'url(https://attacker.invalid/x)' } ] } );
const unsafeMarker = nav.markers.get( 'unsafe-svg' );
const unsafeIcon = unsafeMarker.icon.children[ 0 ];
assert.equal( unsafeIcon.localName, 'svg', 'unsafe inline SVG is reduced to a safe SVG container' );
assert.equal( unsafeIcon.children.length, 1, 'script and foreign SVG elements are discarded' );
assert.equal( unsafeIcon.children[ 0 ].attributes.onload, undefined, 'nested event handlers are discarded' );
assert.equal( unsafeIcon.children[ 0 ].attributes.fill, undefined, 'external SVG paint references are discarded' );
assert.equal( unsafeMarker.el.style['--em-nav-marker-color'], '#f2efe6', 'external marker paint references fall back to a safe color' );
const rawSVG = '<svg onload="run()"><script>run()</script></svg>';
const hostileClass = 'safe" onload="run()';
const builtInIcon = icon( rawSVG, hostileClass );
assert.match( builtInIcon, /<svg class="em-ico"/ );
assert.match( builtInIcon, /<circle cx="12" cy="12" r="3\.5"\/>/ );
assert.doesNotMatch( builtInIcon, /onload|<script|<svg onload/ );
const builtInBrand = brandMark( hostileClass );
assert.match( builtInBrand, /<svg class="em-mark"/ );
assert.doesNotMatch( builtInBrand, /onload/ );
assert.match( icon( 'compass', 'em-extra-icon' ), /class="em-ico em-extra-icon"/ );
nav.update( { position: { x: 0, z: 0 }, markers: [] } );
assert.equal( nav.markers.size, 0, 'markers absent from new world data are removed' );
assert.throws( () => nav.setMap( map, { minX: 0, maxX: 10, minZ: 0, maxZ: 20 } ), /same world scale/, 'map bounds must preserve the supplied raster aspect ratio' );
nav.destroy();
console.log( 'World navigation widget accepts world maps, directions, player pose, and markers' );
