import assert from 'node:assert/strict';
import { brandMark, icon } from '../src/ui/icons.js';

const rawSVG = '<svg onload="run()"><script>run()</script></svg>';
const hostileClass = 'safe" onload="run()';
const safeIcon = icon( rawSVG, hostileClass );
assert.match( safeIcon, /<svg class="em-ico"/ );
assert.match( safeIcon, /<circle cx="12" cy="12" r="3\.5"\/>/ );
assert.doesNotMatch( safeIcon, /onload|<script|<svg onload/ );

const safeBrand = brandMark( hostileClass );
assert.match( safeBrand, /<svg class="em-mark"/ );
assert.doesNotMatch( safeBrand, /onload/ );

assert.match( icon( 'compass', 'em-extra-icon' ), /class="em-ico em-extra-icon"/ );
console.log( 'built-in UI icons reject raw SVG and unsafe classes' );
