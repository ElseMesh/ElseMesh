import { icon, brandMark } from './icons.js';
import { navigationMapLayer, navigationMapPosition, normalizeNavigationHeading } from './NavigationMap.js';

// ElseMesh UI: settings panel (tabs → folders → controls), HUD, help,
// photo mode, start overlay and loader. Plain DOM, no dependencies.
// All styling lives in ui.css (class prefix `em-`).

const clamp = ( v, a, b ) => ( v < a ? a : v > b ? b : v );
const lerp = ( a, b, t ) => a + ( b - a ) * t;
const TAU = Math.PI * 2;
const ARROW_KEY_LAYOUT = '<span class="em-look-arrows" aria-label="Arrow keys"><kbd>↑</kbd><kbd>←</kbd><kbd>↓</kbd><kbd>→</kbd></span>';

let uidCounter = 0;
const uid = ( p = 'em' ) => `${ p }-${ ++ uidCounter }`;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' };
const esc = ( s ) => String( s ?? '' ).replace( /[&<>"']/g, ( c ) => ESC[ c ] );

// Tiny element factory: h( 'button', 'cls', { type: 'button', text: 'Hi' } )
function h( tag, cls, attrs ) {

	const e = document.createElement( tag );
	if ( cls ) e.className = cls;
	if ( attrs ) {

		for ( const k in attrs ) {

			const v = attrs[ k ];
			if ( v === undefined || v === null || v === false ) continue;
			if ( k === 'html' ) e.innerHTML = v;
			else if ( k === 'text' ) e.textContent = v;
			else e.setAttribute( k, v === true ? '' : String( v ) );

		}

	}

	return e;

}

const isTypingTarget = ( t ) => !! t && ( t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
	( t.tagName === 'INPUT' && ! /^(checkbox|radio|range|button|color|submit|reset)$/i.test( t.type ) ) );

const differs = ( a, b ) => ( typeof a === 'number' && typeof b === 'number' )
	? Math.abs( a - b ) > 1e-9 * Math.max( 1, Math.abs( b ) )
	: a !== b;

function decimalsOf( step ) {

	if ( ! step || ! isFinite( step ) ) return 0;
	const s = String( step );
	const e = s.indexOf( 'e-' );
	if ( e >= 0 ) return parseInt( s.slice( e + 2 ), 10 );
	const d = s.indexOf( '.' );
	return d < 0 ? 0 : s.length - d - 1;

}

const autoDecimals = ( range ) => ( range <= 1 ? 3 : range <= 10 ? 2 : range <= 100 ? 1 : 0 );

// ── colour helpers ──────────────────────────────────────────────────────────

function normHex( v ) {

	if ( typeof v === 'number' && isFinite( v ) ) return '#' + ( v & 0xffffff ).toString( 16 ).padStart( 6, '0' );
	let s = String( v ?? '' ).trim().replace( /^#/, '' ).toLowerCase();
	if ( s.length === 3 ) s = s.split( '' ).map( ( c ) => c + c ).join( '' );
	return /^[0-9a-f]{6}$/.test( s ) ? '#' + s : '#000000';

}

const hexToRgb = ( hex ) => {

	const n = parseInt( normHex( hex ).slice( 1 ), 16 );
	return [ ( n >> 16 ) & 255, ( n >> 8 ) & 255, n & 255 ];

};

const rgbToHex = ( r, g, b ) => '#' + [ r, g, b ].map( ( x ) => clamp( Math.round( x ), 0, 255 ).toString( 16 ).padStart( 2, '0' ) ).join( '' );

const mixHex = ( a, b, t ) => {

	const A = hexToRgb( a ), B = hexToRgb( b );
	return rgbToHex( lerp( A[ 0 ], B[ 0 ], t ), lerp( A[ 1 ], B[ 1 ], t ), lerp( A[ 2 ], B[ 2 ], t ) );

};

// ── time-of-day palette ─────────────────────────────────────────────────────

// [ hour, zenith, horizon ]
// The dial's sun crosses the horizon at 06:00 and 18:00.
const SKY_KEYS = [
	[ 0, '#040915', '#0b1730' ],
	[ 4.4, '#060d22', '#18244a' ],
	[ 5.3, '#18264f', '#b0616a' ],
	[ 6.1, '#35609e', '#f2a86e' ],
	[ 7.6, '#3d7cc2', '#a8d2ec' ],
	[ 12, '#2c74c6', '#c2e4f6' ],
	[ 16.3, '#3778be', '#b6daee' ],
	[ 17.4, '#3a5d9c', '#f1a25f' ],
	[ 18.1, '#262f5d', '#dc6a4e' ],
	[ 18.9, '#101a3c', '#473358' ],
	[ 19.8, '#050b1a', '#0f1b36' ],
	[ 24, '#040915', '#0b1730' ],
];

function skyAt( hour ) {

	const hh = ( ( hour % 24 ) + 24 ) % 24;
	for ( let i = 0; i < SKY_KEYS.length - 1; i ++ ) {

		const a = SKY_KEYS[ i ], b = SKY_KEYS[ i + 1 ];
		if ( hh >= a[ 0 ] && hh <= b[ 0 ] ) {

			const t = ( hh - a[ 0 ] ) / ( ( b[ 0 ] - a[ 0 ] ) || 1 );
			const s = t * t * ( 3 - 2 * t );
			return [ mixHex( a[ 1 ], b[ 1 ], s ), mixHex( a[ 2 ], b[ 2 ], s ) ];

		}

	}

	return [ SKY_KEYS[ 0 ][ 1 ], SKY_KEYS[ 0 ][ 2 ] ];

}

const PHASES = [ [ 4.8, 'Night' ], [ 5.6, 'Dawn' ], [ 6.4, 'Sunrise' ], [ 7.2, 'Golden hour' ], [ 10.5, 'Morning' ],
	[ 13.5, 'Midday' ], [ 16.8, 'Afternoon' ], [ 17.6, 'Golden hour' ], [ 18.4, 'Sunset' ], [ 19.3, 'Dusk' ], [ 24, 'Night' ] ];

const phaseAt = ( hh ) => {

	for ( const [ end, name ] of PHASES ) if ( hh < end ) return name;
	return 'Night';

};

const fmtClock = ( hours ) => {

	const m = Math.round( ( ( ( hours % 24 ) + 24 ) % 24 ) * 60 ) % 1440;
	return `${ String( Math.floor( m / 60 ) ).padStart( 2, '0' ) }:${ String( m % 60 ).padStart( 2, '0' ) }`;

};

// ── HUD helpers ─────────────────────────────────────────────────────────────

const CARDINALS = [ 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW' ];

function modeIcon( label ) {

	const s = String( label || '' ).toLowerCase();
	if ( s.includes( 'boat' ) ) return 'boat';
	if ( s.includes( 'div' ) ) return 'dive';
	if ( s.includes( 'swim' ) ) return 'swim';
	if ( s.includes( 'free' ) || s.includes( 'fly' ) ) return 'move';
	if ( s.includes( 'photo' ) ) return 'viewfinder';
	if ( s.includes( 'walk' ) || s.includes( 'run' ) ) return 'walk';
	return 'dot';

}

function callHook( fn, ...args ) {

	const list = Array.isArray( fn ) ? fn : [ fn ];
	for ( const f of list ) {

		if ( typeof f !== 'function' ) continue;
		try {

			f( ...args );

		} catch ( err ) {

			console.error( '[UI] callback failed', err );

		}

	}

}

// ════════════════════════════════════════════════════════════════════════════
// Controls
// ════════════════════════════════════════════════════════════════════════════

class Control {

	constructor( parent, opts, type ) {

		this.parent = parent;
		this.ui = parent.ui;
		this.opts = opts;
		this.type = type;
		this.label = opts.label ?? ( opts.key != null ? String( opts.key ) : '' );
		if ( opts.object && opts.key != null ) {

			this.object = opts.object;
			this.key = opts.key;

		} else {

			// no bound object: keep the value locally (`value` option)
			this.object = { value: opts.value };
			this.key = 'value';

		}

		this.onChange = opts.onChange || null;
		this.enabled = true;
		this._default = undefined;
		this._mod = false;
		this.el = h( 'div', `em-ctl em-ctl-${ type }` );
		parent._append( this.el );
		this.ui._controls.add( this );

	}

	get value() {

		return this.object[ this.key ];

	}

	set value( v ) {

		this.setValue( v );

	}

	// Writes the value to the bound object, repaints and (optionally) notifies.
	setValue( v, notify = true ) {

		this.object[ this.key ] = v;
		this.update();
		if ( notify ) this._emit();
		return this;

	}

	_emit() {

		if ( ! this.onChange ) return;
		try {

			this.onChange( this.value, this );

		} catch ( err ) {

			console.error( `[UI] onChange failed for "${ this.label }"`, err );

		}

	}

	// Re-reads the value from the bound object.
	update() {

		this._syncModified();
		return this;

	}

	reset() {

		if ( this._default === undefined || ! this.isModified() ) return this;
		this.setValue( this._default );
		this._flash();
		return this;

	}

	isModified() {

		return this._default !== undefined && differs( this.value, this._default );

	}

	setVisible( b ) {

		this.el.hidden = ! b;
		return this;

	}

	setEnabled( b ) {

		this.enabled = !! b;
		this.el.classList.toggle( 'is-disabled', ! this.enabled );
		this.el.inert = ! this.enabled;
		return this;

	}

	setLabel( text ) {

		this.label = String( text );
		if ( this.labelText ) this.labelText.textContent = this.label;
		return this;

	}

	dispose() {

		this.el.remove();
		this.ui._controls.delete( this );

	}

	_syncModified() {

		const m = this.isModified();
		if ( m !== this._mod ) {

			this._mod = m;
			this.el.classList.toggle( 'is-modified', m );

		}

	}

	_flash() {

		this.el.classList.remove( 'is-flash' );
		void this.el.offsetWidth;
		this.el.classList.add( 'is-flash' );

	}

	// Label with a reset affordance: double-click the label, or the ↺ button
	// that appears while the value differs from its default.
	_makeLabel( text, tooltip ) {

		const lab = h( 'span', 'em-label' );
		const txt = h( 'span', 'em-label-text', { text } );
		if ( tooltip ) {

			txt.dataset.tip = tooltip;
			txt.dataset.tipHint = 'Double-click to reset';

		}

		const rst = h( 'button', 'em-reset', { type: 'button', tabindex: '-1', 'aria-label': `Reset ${ text }`, 'data-tip': 'Reset to default', html: icon( 'reset' ) } );
		rst.addEventListener( 'click', ( e ) => {

			e.stopPropagation();
			this.reset();

		} );
		lab.addEventListener( 'dblclick', ( e ) => {

			e.preventDefault();
			e.stopPropagation();
			this.reset();

		} );
		lab.append( txt, rst );
		this.labelEl = lab;
		this.labelText = txt;
		return lab;

	}

	// Visible = active tab, panel open, every ancestor folder open.
	_isShown() {

		if ( this.el.hidden ) return false;
		let p = this.parent;
		while ( p ) {

			if ( p.isTab ) return p === this.ui.activeTab && this.ui._panelOpen && ! this.ui._photo;
			if ( ! p.isOpen || p.el.hidden ) return false;
			p = p.parent;

		}

		return false;

	}

}

// ── Slider ──────────────────────────────────────────────────────────────────

class SliderControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'slider' );
		let min = Number( o.min ?? 0 ), max = Number( o.max ?? 1 );
		if ( max < min ) [ min, max ] = [ max, min ];
		this.min = min;
		this.max = max;
		this.step = o.step > 0 ? Number( o.step ) : 0;
		this.log = !! o.log && min > 0;
		this.unit = o.unit || '';
		this.format = typeof o.format === 'function' ? o.format : null;
		this.onFinishChange = o.onFinishChange || null;
		this.decimals = o.decimals ?? ( this.step ? decimalsOf( this.step ) : autoDecimals( max - min ) );
		this._default = this.value;

		const head = h( 'div', 'em-row' );
		head.append( this._makeLabel( this.label, o.tooltip ) );
		this.valueEl = h( 'button', 'em-value', { type: 'button', tabindex: '-1', 'data-tip': 'Click to type a value' } );
		head.append( this.valueEl );

		this.track = h( 'div', 'em-slider', { role: 'slider', tabindex: '0', 'aria-label': this.label, 'aria-valuemin': min, 'aria-valuemax': max } );
		this.rail = h( 'div', 'em-slider-rail' );
		this.fill = h( 'div', 'em-slider-fill' );
		this.mark = h( 'div', 'em-slider-mark' );
		this.thumb = h( 'div', 'em-slider-thumb' );
		this.rail.append( this.fill, this.mark, this.thumb );
		this.track.append( this.rail );
		this.el.append( head, this.track );

		// bipolar ranges fill outward from zero
		this._t0 = ( ! this.log && min < 0 && max > 0 ) ? this._toT( 0 ) : 0;
		if ( typeof this._default === 'number' ) this.mark.style.left = `${ this._toT( this._default ) * 100 }%`;

		this._bindPointer();
		this._bindKeys();
		this.valueEl.addEventListener( 'click', () => this._edit() );
		this.update();

	}

	_toT( v ) {

		if ( typeof v !== 'number' || ! isFinite( v ) ) return 0;
		if ( this.log ) return clamp( Math.log( v / this.min ) / Math.log( this.max / this.min ), 0, 1 );
		return this.max > this.min ? clamp( ( v - this.min ) / ( this.max - this.min ), 0, 1 ) : 0;

	}

	_fromT( t ) {

		const v = this.log ? this.min * Math.pow( this.max / this.min, t ) : this.min + ( this.max - this.min ) * t;
		return this._quantize( v );

	}

	_quantize( v ) {

		v = clamp( v, this.min, this.max );
		if ( this.step ) {

			const base = this.log ? 0 : this.min;
			v = base + Math.round( ( v - base ) / this.step ) * this.step;
			v = clamp( + v.toFixed( Math.min( 12, this.decimals + 3 ) ), this.min, this.max );

		} else if ( this.log ) {

			v = + v.toPrecision( 6 );

		}

		return v;

	}

	_setFromT( t ) {

		const v = this._fromT( t );
		if ( differs( v, this.value ) ) this.setValue( v );

	}

	_num( v ) {

		if ( v == null ) return '—';
		if ( typeof v !== 'number' || ! isFinite( v ) ) return String( v );
		let d = this.decimals;
		if ( this.log && ! this.step ) {

			const a = Math.abs( v );
			d = a < 0.1 ? 4 : a < 1 ? 3 : a < 10 ? 2 : a < 100 ? 1 : 0;

		}

		let s = v.toFixed( d );
		if ( /^-0(\.0*)?$/.test( s ) ) s = s.slice( 1 );
		return s.replace( '-', '−' );

	}

	_text( v ) {

		if ( this.format ) {

			let s;
			try {

				s = this.format( v );

			} catch {

				s = this._num( v );

			}

			return esc( s );

		}

		if ( ! this.unit ) return esc( this._num( v ) );
		const tight = /^(°|%|×|x)$/.test( this.unit ) ? ' is-tight' : '';
		return `${ esc( this._num( v ) ) }<span class="em-unit${ tight }">${ esc( this.unit ) }</span>`;

	}

	update() {

		const v = this.value;
		const t = this._toT( v );
		if ( t !== this._t ) {

			this._t = t;
			const a = Math.min( t, this._t0 ), b = Math.max( t, this._t0 );
			this.fill.style.left = `${ a * 100 }%`;
			this.fill.style.width = `${ ( b - a ) * 100 }%`;
			this.thumb.style.left = `${ t * 100 }%`;

		}

		const txt = this._text( v );
		if ( txt !== this._txt ) {

			this._txt = txt;
			this.valueEl.innerHTML = txt;
			this.track.setAttribute( 'aria-valuenow', typeof v === 'number' ? v : 0 );
			this.track.setAttribute( 'aria-valuetext', this.format ? this.valueEl.textContent : `${ this._num( v ) }${ this.unit ? ' ' + this.unit : '' }` );

		}

		this._syncModified();
		return this;

	}

	// Drag: click on the rail jumps, grabbing the thumb keeps its offset,
	// holding Shift gives 10× finer control.
	_bindPointer() {

		const track = this.track;
		let baseT = 0, baseX = 0, fine = false, width = 1, id = null;

		const move = ( e ) => {

			if ( e.pointerId !== id ) return;
			const f = e.shiftKey;
			if ( f !== fine ) {

				baseT = this._dragT;
				baseX = e.clientX;
				fine = f;

			}

			const t = clamp( baseT + ( e.clientX - baseX ) / width * ( fine ? 0.1 : 1 ), 0, 1 );
			this._dragT = t;
			this._setFromT( t );

		};

		const end = ( e ) => {

			if ( e.pointerId !== id ) return;
			id = null;
			track.removeEventListener( 'pointermove', move );
			track.removeEventListener( 'pointerup', end );
			track.removeEventListener( 'pointercancel', end );
			this.el.classList.remove( 'is-dragging' );
			this.ui._dragEnd();
			if ( this.onFinishChange ) {

				try {

					this.onFinishChange( this.value, this );

				} catch ( err ) {

					console.error( err );

				}

			}

		};

		track.addEventListener( 'pointerdown', ( e ) => {

			if ( ! this.enabled || e.button !== 0 || id !== null ) return;
			e.preventDefault();
			track.focus( { preventScroll: true } );
			const r = this.rail.getBoundingClientRect();
			width = Math.max( 1, r.width );
			fine = e.shiftKey;
			const onThumb = e.target === this.thumb;
			const t = onThumb ? this._toT( this.value ) : clamp( ( e.clientX - r.left ) / width, 0, 1 );
			baseT = t;
			baseX = e.clientX;
			this._dragT = t;
			id = e.pointerId;
			try {

				track.setPointerCapture( id );

			} catch { /* pointer already released */ }

			track.addEventListener( 'pointermove', move );
			track.addEventListener( 'pointerup', end );
			track.addEventListener( 'pointercancel', end );
			this.el.classList.add( 'is-dragging' );
			this.ui._dragStart();
			if ( ! onThumb ) this._setFromT( t );

		} );

	}

	_bindKeys() {

		this.track.addEventListener( 'keydown', ( e ) => {

			if ( ! this.enabled ) return;
			let stepT = this.log || ! this.step ? 0.01 : this.step / ( this.max - this.min || 1 );
			stepT = Math.max( stepT, 0.001 ) * ( e.shiftKey ? 10 : 1 );
			switch ( e.key ) {

				case 'ArrowRight': case 'ArrowUp': this._nudge( 1, stepT ); break;
				case 'ArrowLeft': case 'ArrowDown': this._nudge( - 1, stepT ); break;
				case 'PageUp': this._nudge( 1, 0.1 ); break;
				case 'PageDown': this._nudge( - 1, 0.1 ); break;
				case 'Home': this._setFromT( 0 ); break;
				case 'End': this._setFromT( 1 ); break;
				case 'Enter': this._edit(); break;
				default: return;

			}

			e.preventDefault();
			e.stopPropagation();

		} );

	}

	// Moves by at least one representable value (log + step can otherwise stall).
	_nudge( dir, stepT ) {

		const v0 = this.value;
		let t = this._toT( v0 );
		for ( let i = 0; i < 200; i ++ ) {

			t = clamp( t + dir * stepT, 0, 1 );
			const v = this._fromT( t );
			if ( differs( v, v0 ) ) {

				this.setValue( v );
				return;

			}

			if ( t === 0 || t === 1 ) return;

		}

	}

	// Click the readout to type an exact value.
	_edit() {

		if ( ! this.enabled || this._editing ) return;
		this._editing = true;
		const v = this.value;
		const inp = h( 'input', 'em-value-input', {
			type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off', 'aria-label': this.label,
			value: typeof v === 'number' ? String( + v.toFixed( Math.max( this.decimals, 4 ) ) ) : String( v ?? '' ),
		} );
		this.valueEl.replaceWith( inp );
		inp.focus();
		inp.select();

		const finish = ( commit ) => {

			if ( ! this._editing ) return;
			this._editing = false;
			if ( commit ) {

				const n = parseFloat( inp.value.replace( ',', '.' ).replace( '−', '-' ) );
				if ( isFinite( n ) ) {

					const q = this._quantize( n );
					if ( differs( q, this.value ) ) this.setValue( q );

				}

			}

			inp.replaceWith( this.valueEl );
			this._txt = null;
			this.update();

		};

		inp.addEventListener( 'keydown', ( e ) => {

			e.stopPropagation();
			if ( e.key === 'Enter' || e.key === 'Escape' ) {

				e.preventDefault();
				finish( e.key === 'Enter' );
				this.track.focus( { preventScroll: true } );

			}

		} );
		inp.addEventListener( 'blur', () => finish( true ) );

	}

}

// ── Toggle ──────────────────────────────────────────────────────────────────

class ToggleControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'toggle' );
		this._default = !! this.value;
		this.sw = h( 'button', 'em-switch', { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': this.label } );
		this.sw.append( h( 'span', 'em-switch-knob' ) );
		this.el.append( this._makeLabel( this.label, o.tooltip ), this.sw );
		// whole row toggles; the 2nd click of a double-click is left to the reset gesture
		this.el.addEventListener( 'click', ( e ) => {

			if ( ! this.enabled || e.detail > 1 || e.target.closest( '.em-reset' ) ) return;
			this.setValue( ! this.value );

		} );
		this.update();

	}

	isModified() {

		return !! this.value !== this._default;

	}

	update() {

		const on = !! this.value;
		if ( on !== this._on ) {

			this._on = on;
			this.sw.setAttribute( 'aria-checked', String( on ) );
			this.el.classList.toggle( 'is-on', on );

		}

		this._syncModified();
		return this;

	}

}

// ── Select (segmented ≤ 4 options, dropdown otherwise) ──────────────────────

function normalizeOptions( options ) {

	if ( ! options ) return [];
	if ( Array.isArray( options ) ) {

		return options.map( ( o ) => ( o !== null && typeof o === 'object' )
			? { label: String( o.label ?? o.value ), value: 'value' in o ? o.value : o.label }
			: { label: String( o ), value: o } );

	}

	return Object.keys( options ).map( ( k ) => ( { label: k, value: options[ k ] } ) );

}

class SelectControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'select' );
		this._default = this.value;
		this._build( o.options );

	}

	_build( options ) {

		this.options = normalizeOptions( options );
		this.segmented = this.opts.segmented ?? this.options.length <= 4;
		this.el.replaceChildren();
		this.el.classList.toggle( 'is-segmented', this.segmented );
		this.el.classList.toggle( 'is-dropdown', ! this.segmented );
		this._i = undefined;
		this._mod = undefined;
		if ( this.segmented ) this._buildSegmented();
		else this._buildDropdown();
		this.update();

	}

	setOptions( options ) {

		this._build( options );
		return this;

	}

	_buildSegmented() {

		const head = h( 'div', 'em-row' );
		head.append( this._makeLabel( this.label, this.opts.tooltip ) );
		const seg = h( 'div', 'em-seg', { role: 'radiogroup', 'aria-label': this.label } );
		seg.style.setProperty( '--n', Math.max( 1, this.options.length ) );
		this.ind = h( 'span', 'em-seg-ind' );
		seg.append( this.ind );
		this.btns = this.options.map( ( opt, i ) => {

			const b = h( 'button', 'em-seg-btn', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', text: opt.label } );
			b.addEventListener( 'click', () => this._pick( i ) );
			seg.append( b );
			return b;

		} );
		seg.addEventListener( 'keydown', ( e ) => {

			const d = ( e.key === 'ArrowRight' || e.key === 'ArrowDown' ) ? 1 : ( e.key === 'ArrowLeft' || e.key === 'ArrowUp' ) ? - 1 : 0;
			if ( ! d ) return;
			e.preventDefault();
			e.stopPropagation();
			const n = this.options.length;
			const i = ( ( Math.max( 0, this._index() ) + d ) % n + n ) % n;
			this._pick( i );
			this.btns[ i ].focus();

		} );
		this.el.append( head, seg );

	}

	_buildDropdown() {

		this.btn = h( 'button', 'em-dd', { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': this.label } );
		this.btnText = h( 'span', 'em-dd-text' );
		this.btn.append( this.btnText );
		this.btn.insertAdjacentHTML( 'beforeend', icon( 'chevron-down', 'em-dd-chev' ) );
		const open = () => this.ui._openMenu( this.btn, this.options.map( ( o ) => o.label ), this._index(), ( i ) => this._pick( i ) );
		this.btn.addEventListener( 'click', () => {

			if ( this.ui._menuAnchor === this.btn ) this.ui._closeMenu();
			else open();

		} );
		this.btn.addEventListener( 'keydown', ( e ) => {

			if ( e.key !== 'ArrowDown' && e.key !== 'ArrowUp' ) return;
			e.preventDefault();
			e.stopPropagation();
			open();

		} );
		this.el.append( this._makeLabel( this.label, this.opts.tooltip ), this.btn );

	}

	_index() {

		const v = this.value;
		let i = this.options.findIndex( ( o ) => o.value === v );
		if ( i < 0 ) i = this.options.findIndex( ( o ) => String( o.value ) === String( v ) );
		return i;

	}

	_pick( i ) {

		const o = this.options[ i ];
		if ( ! o || ! this.enabled ) return;
		if ( o.value !== this.value ) this.setValue( o.value );

	}

	isModified() {

		return this.value !== this._default;

	}

	update() {

		const i = this._index();
		if ( i !== this._i ) {

			this._i = i;
			if ( this.segmented ) {

				this.btns.forEach( ( b, j ) => {

					b.setAttribute( 'aria-checked', String( j === i ) );
					b.tabIndex = j === Math.max( 0, i ) ? 0 : - 1;

				} );
				this.ind.style.setProperty( '--i', Math.max( 0, i ) );
				this.ind.hidden = i < 0;

			} else {

				this.btnText.textContent = i >= 0 ? this.options[ i ].label : String( this.value ?? '—' );

			}

		}

		this._syncModified();
		return this;

	}

}

// ── Color ───────────────────────────────────────────────────────────────────
// object[key] may be a hex string, a 0xRRGGBB number, or a THREE.Color-like
// object ({ getHexString, setHex } or plain { r, g, b } in 0..1).

class ColorControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'color' );
		this._default = this._read();
		const wrap = h( 'label', 'em-color' );
		this.hexEl = h( 'span', 'em-hex' );
		this.swatch = h( 'span', 'em-swatch' );
		this.input = h( 'input', 'em-color-input', { type: 'color', 'aria-label': this.label } );
		wrap.append( this.hexEl, this.swatch, this.input );
		this.input.addEventListener( 'input', () => {

			this._write( this.input.value );
			this.update();
			this._emit();

		} );
		this.el.append( this._makeLabel( this.label, o.tooltip ), wrap );
		this.update();

	}

	get hex() {

		return this._read();

	}

	_read() {

		const v = this.object[ this.key ];
		if ( v && typeof v === 'object' ) {

			if ( typeof v.getHexString === 'function' ) return '#' + v.getHexString();
			if ( 'r' in v ) return rgbToHex( v.r * 255, v.g * 255, v.b * 255 );

		}

		return normHex( v );

	}

	_write( hex ) {

		hex = normHex( hex );
		const v = this.object[ this.key ];
		if ( v && typeof v === 'object' ) {

			if ( typeof v.setHex === 'function' ) v.setHex( parseInt( hex.slice( 1 ), 16 ) );
			else if ( 'r' in v ) {

				const [ r, g, b ] = hexToRgb( hex );
				v.r = r / 255;
				v.g = g / 255;
				v.b = b / 255;

			}

		} else if ( typeof v === 'number' ) this.object[ this.key ] = parseInt( hex.slice( 1 ), 16 );
		else this.object[ this.key ] = hex;

	}

	// Accepts '#rrggbb', 0xrrggbb or a colour object; writes in the bound format.
	setValue( v, notify = true ) {

		if ( v && typeof v === 'object' ) {

			v = typeof v.getHexString === 'function' ? '#' + v.getHexString() : rgbToHex( v.r * 255, v.g * 255, v.b * 255 );

		}

		this._write( v );
		this.update();
		if ( notify ) this._emit();
		return this;

	}

	isModified() {

		return this._read() !== this._default;

	}

	update() {

		const hex = this._read();
		if ( hex !== this._hex ) {

			this._hex = hex;
			this.swatch.style.background = hex;
			this.hexEl.textContent = hex.slice( 1 ).toUpperCase();
			if ( this.input.value !== hex ) this.input.value = hex;

		}

		this._syncModified();
		return this;

	}

}

// ── Button ──────────────────────────────────────────────────────────────────

class ButtonControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'button' );
		const variant = o.variant === 'primary' || o.variant === 'ghost' ? o.variant : 'default';
		this.btn = h( 'button', `em-btn em-btn-${ variant }`, { type: 'button' } );
		this.btn.innerHTML = ( o.icon ? icon( o.icon ) : '' ) + `<span class="em-btn-text">${ esc( this.label ) }</span>`;
		if ( o.tooltip ) this.btn.dataset.tip = o.tooltip;
		this.btn.addEventListener( 'click', ( e ) => {

			if ( ! this.enabled ) return;
			try {

				o.onClick?.( this, e );

			} catch ( err ) {

				console.error( `[UI] button "${ this.label }" failed`, err );

			}

		} );
		this.el.append( this.btn );

	}

	setLabel( text ) {

		this.label = String( text );
		this.btn.querySelector( '.em-btn-text' ).textContent = this.label;
		return this;

	}

	update() {

		return this;

	}

}

// ── Presets (chip row) ──────────────────────────────────────────────────────

class PresetsControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'presets' );
		this.presets = o.presets || [];
		this.active = this._resolve( o.active );
		if ( o.label ) {

			const head = h( 'div', 'em-row' );
			const lab = h( 'span', 'em-label' );
			this.labelText = h( 'span', 'em-label-text', { text: o.label } );
			lab.append( this.labelText );
			head.append( lab );
			this.el.append( head );

		}

		const grid = h( 'div', 'em-presets', { role: 'radiogroup', 'aria-label': o.label || 'Presets' } );
		grid.style.setProperty( '--n', Math.min( 4, Math.max( 1, this.presets.length ) ) );
		this.chips = this.presets.map( ( p, i ) => {

			const b = h( 'button', 'em-chip', { type: 'button', role: 'radio', 'aria-checked': 'false' } );
			b.innerHTML = ( p.icon ? icon( p.icon ) : '' ) + `<span>${ esc( p.label ) }</span>`;
			if ( p.tooltip || p.description ) b.dataset.tip = p.tooltip || p.description;
			b.addEventListener( 'click', () => this.apply( i ) );
			grid.append( b );
			return b;

		} );
		this.el.append( grid );
		this.update();

	}

	_resolve( a ) {

		if ( typeof a === 'number' ) return a;
		if ( typeof a === 'string' ) return this.presets.findIndex( ( p ) => p.label === a || p.id === a );
		return - 1;

	}

	get value() {

		return this.active >= 0 ? ( this.presets[ this.active ]?.label ?? null ) : null;

	}

	set value( v ) {

		this.setActive( v );

	}

	// Runs the preset, then re-reads every control so sliders reflect it.
	apply( which ) {

		const i = typeof which === 'number' ? which : this._resolve( which );
		const p = this.presets[ i ];
		if ( ! p || ! this.enabled ) return this;
		this.active = i;
		try {

			p.apply?.( p, i );

		} catch ( err ) {

			console.error( `[UI] preset "${ p.label }" failed`, err );

		}

		this.ui.refresh();
		try {

			this.opts.onChange?.( p, i );

		} catch ( err ) {

			console.error( err );

		}

		return this;

	}

	setActive( which ) {

		this.active = this._resolve( which );
		this.update();
		return this;

	}

	reset() {

		return this;

	}

	isModified() {

		return false;

	}

	update() {

		if ( this.active !== this._a ) {

			this._a = this.active;
			this.chips.forEach( ( c, j ) => {

				c.classList.toggle( 'is-active', j === this.active );
				c.setAttribute( 'aria-checked', String( j === this.active ) );

			} );

		}

		return this;

	}

}

// ── Info (read-only live value) ─────────────────────────────────────────────

class InfoControl extends Control {

	constructor( parent, o ) {

		super( parent, o, 'info' );
		this.getter = typeof o.get === 'function' ? o.get : () => this.object[ this.key ];
		const lab = h( 'span', 'em-label' );
		this.labelText = h( 'span', 'em-label-text', { text: this.label } );
		if ( o.tooltip ) this.labelText.dataset.tip = o.tooltip;
		lab.append( this.labelText );
		this.valEl = h( 'span', 'em-info-value' );
		this.el.append( lab, this.valEl );
		this.update();

	}

	reset() {

		return this;

	}

	isModified() {

		return false;

	}

	update() {

		let v;
		try {

			v = this.getter();

		} catch {

			v = null;

		}

		if ( typeof v === 'number' ) v = Number.isInteger( v ) ? v.toLocaleString( 'en-US' ) : v.toFixed( 2 );
		const s = v == null || v === '' ? '—' : String( v );
		if ( s !== this._s ) {

			this._s = s;
			this.valEl.textContent = s;

		}

		return this;

	}

}

// ── Time of day ─────────────────────────────────────────────────────────────
// A sun-path dial: the day arc above the horizon, the night arc squashed
// below it. The sun is draggable; a 24 h sky-gradient strip gives fine control.

const TOD = { w: 300, h: 148, cx: 150, cy: 100, rx: 118, up: 74, down: 32 };

function todPoint( hours ) {

	const th = Math.PI - ( ( hours - 6 ) / 12 ) * Math.PI;
	const s = Math.sin( th );
	return { x: TOD.cx + TOD.rx * Math.cos( th ), y: TOD.cy - ( s >= 0 ? TOD.up : TOD.down ) * s, elev: s };

}

function todHours( x, y ) {

	const nx = ( x - TOD.cx ) / TOD.rx;
	const dy = TOD.cy - y;
	const ny = dy >= 0 ? dy / TOD.up : dy / TOD.down;
	const th = Math.atan2( ny, nx );
	return ( ( 6 + ( Math.PI - th ) / Math.PI * 12 ) % 24 + 24 ) % 24;

}

function todSVG( id ) {

	const { w, h, cx, cy, rx, up, down } = TOD;
	let seed = 11;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	let stars = '';
	for ( let i = 0; i < 26; i ++ ) {

		stars += `<circle cx="${ ( 6 + rnd() * ( w - 12 ) ).toFixed( 1 ) }" cy="${ ( 5 + rnd() * ( cy - 16 ) ).toFixed( 1 ) }" r="${ ( 0.45 + rnd() * 0.75 ).toFixed( 2 ) }" opacity="${ ( 0.35 + rnd() * 0.65 ).toFixed( 2 ) }"/>`;

	}

	let ticks = '';
	for ( let hr = 0; hr < 24; hr += 3 ) {

		const p = todPoint( hr );
		ticks += `<circle cx="${ p.x.toFixed( 1 ) }" cy="${ p.y.toFixed( 1 ) }" r="${ hr % 6 ? 1.1 : 1.8 }"/>`;

	}

	const labels = [ [ '06', cx - rx, cy + 13 ], [ '12', cx, cy - up - 7 ], [ '18', cx + rx, cy + 13 ], [ '00', cx, cy + down + 11 ] ]
		.map( ( [ t, x, y ] ) => `<text x="${ x }" y="${ y }">${ t }</text>` ).join( '' );

	return `<svg class="em-tod-svg" viewBox="0 0 ${ w } ${ h }" role="slider" tabindex="0" aria-label="Time of day" aria-valuemin="0" aria-valuemax="24">
		<defs>
			<linearGradient id="${ id }-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c74c6"/><stop offset="1" stop-color="#c2e4f6"/></linearGradient>
			<linearGradient id="${ id }-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d2a3a"/><stop offset="1" stop-color="#03101a"/></linearGradient>
			<radialGradient id="${ id }-glow"><stop offset="0" stop-color="#fff1d6" stop-opacity=".95"/><stop offset=".28" stop-color="#ffc98a" stop-opacity=".5"/><stop offset="1" stop-color="#ffb86b" stop-opacity="0"/></radialGradient>
			<radialGradient id="${ id }-haze"><stop offset="0" stop-color="#ffb070" stop-opacity=".8"/><stop offset="1" stop-color="#ff9a5a" stop-opacity="0"/></radialGradient>
			<linearGradient id="${ id }-glint" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdcae" stop-opacity=".9"/><stop offset="1" stop-color="#ffdcae" stop-opacity="0"/></linearGradient>
			<mask id="${ id }-moon"><circle r="5.4" fill="#fff"/><circle cx="2.7" cy="-1.9" r="4.5" fill="#000"/></mask>
			<clipPath id="${ id }-clip"><rect width="${ w }" height="${ h }" rx="10"/></clipPath>
		</defs>
		<g clip-path="url(#${ id }-clip)">
			<rect width="${ w }" height="${ cy + 1 }" fill="url(#${ id }-sky)"/>
			<g class="em-tod-stars" fill="#fff">${ stars }</g>
			<ellipse class="em-tod-haze" cx="${ cx }" cy="${ cy }" rx="96" ry="30" fill="url(#${ id }-haze)"/>
			<rect y="${ cy }" width="${ w }" height="${ h - cy }" fill="url(#${ id }-sea)"/>
			<ellipse class="em-tod-glint" cx="${ cx }" cy="${ cy + 8 }" rx="5" ry="10" fill="url(#${ id }-glint)"/>
			<line class="em-tod-horizon" x1="0" y1="${ cy + 0.5 }" x2="${ w }" y2="${ cy + 0.5 }"/>
			<path class="em-tod-path" d="M${ cx - rx } ${ cy } A${ rx } ${ up } 0 0 1 ${ cx + rx } ${ cy }"/>
			<path class="em-tod-path is-down" d="M${ cx + rx } ${ cy } A${ rx } ${ down } 0 0 1 ${ cx - rx } ${ cy }"/>
			<g class="em-tod-ticks">${ ticks }</g>
			<g class="em-tod-labels">${ labels }</g>
			<g class="em-tod-moon"><circle r="5.4" fill="#e3ecff" mask="url(#${ id }-moon)"/></g>
			<g class="em-tod-sun"><circle r="24" fill="url(#${ id }-glow)"/><circle class="em-tod-disc" r="7"/></g>
		</g>
		<text class="em-tod-phase" x="14" y="23"></text>
	</svg>`;

}

const TOD_TRACK_BG = ( () => {

	const stops = [];
	for ( let hr = 0; hr <= 24; hr ++ ) {

		const [ z, hz ] = skyAt( hr );
		stops.push( `${ mixHex( z, hz, 0.55 ) } ${ ( hr / 24 * 100 ).toFixed( 2 ) }%` );

	}

	return `linear-gradient(90deg, ${ stops.join( ', ' ) })`;

} )();

class TimeOfDayControl extends Control {

	constructor( parent, o ) {

		super( parent, Object.assign( {}, o, { label: o.label ?? 'Time of day' } ), 'time' );
		this._default = Number( this.value ) || 0;
		this.onFinishChange = o.onFinishChange || null;
		const id = uid( 'em-tod' );

		const head = h( 'div', 'em-row' );
		head.append( this._makeLabel( this.label, o.tooltip ) );
		this.valueEl = h( 'button', 'em-value em-clock', { type: 'button', tabindex: '-1', 'data-tip': 'Click to type a time' } );
		head.append( this.valueEl );

		const dial = h( 'div', 'em-tod' );
		dial.innerHTML = todSVG( id );
		this.svg = dial.firstElementChild;
		const q = ( s ) => this.svg.querySelector( s );
		this.stopZ = q( `#${ id }-sky stop:first-child` );
		this.stopH = q( `#${ id }-sky stop:last-child` );
		this.stopSea = q( `#${ id }-sea stop:first-child` );
		this.stars = q( '.em-tod-stars' );
		this.haze = q( '.em-tod-haze' );
		this.glint = q( '.em-tod-glint' );
		this.moon = q( '.em-tod-moon' );
		this.sun = q( '.em-tod-sun' );
		this.sunGlow = this.sun.firstElementChild;
		this.disc = q( '.em-tod-disc' );
		this.phase = q( '.em-tod-phase' );

		this.track = h( 'div', 'em-tod-track' );
		this.bar = h( 'div', 'em-tod-bar' );
		this.bar.style.background = TOD_TRACK_BG;
		this.knob = h( 'div', 'em-tod-knob' );
		const scale = h( 'div', 'em-tod-scale', { 'aria-hidden': 'true' } );
		scale.innerHTML = [ 0, 6, 12, 18, 24 ].map( ( hh ) => `<span style="left:${ hh / 24 * 100 }%">${ String( hh ).padStart( 2, '0' ) }</span>` ).join( '' );
		this.track.append( this.bar, this.knob, scale );

		this.el.append( head, dial, this.track );
		this._bind();
		this.update();

	}

	_set( hh ) {

		if ( differs( hh, Number( this.value ) ) ) this.setValue( hh );

	}

	_bind() {

		const svg = this.svg;
		const snap = ( hh, e ) => ( e.shiftKey ? Math.round( hh * 4 ) / 4 : Math.round( hh * 60 ) / 60 );
		const fromDial = ( e ) => {

			const r = svg.getBoundingClientRect();
			const hh = snap( todHours( ( e.clientX - r.left ) / r.width * TOD.w, ( e.clientY - r.top ) / r.height * TOD.h ), e );
			return hh >= 24 ? 0 : hh;

		};

		const fromTrack = ( e ) => {

			const r = this.bar.getBoundingClientRect();
			const hh = snap( clamp( ( e.clientX - r.left ) / Math.max( 1, r.width ), 0, 1 ) * 24, e );
			return Math.min( hh, 24 - 1 / 60 );

		};

		this._dragOn( svg, fromDial );
		this._dragOn( this.track, fromTrack );

		svg.addEventListener( 'keydown', ( e ) => {

			const step = e.shiftKey ? 1 : 0.25;
			let d = 0;
			switch ( e.key ) {

				case 'ArrowRight': case 'ArrowUp': d = step; break;
				case 'ArrowLeft': case 'ArrowDown': d = - step; break;
				case 'PageUp': d = 3; break;
				case 'PageDown': d = - 3; break;
				case 'Enter': this._edit(); break;
				default: return;

			}

			e.preventDefault();
			e.stopPropagation();
			if ( d ) this._set( ( ( ( Number( this.value ) || 0 ) + d ) % 24 + 24 ) % 24 );

		} );
		this.valueEl.addEventListener( 'click', () => this._edit() );

	}

	_dragOn( el, map ) {

		let id = null;
		el.addEventListener( 'pointerdown', ( e ) => {

			if ( ! this.enabled || e.button !== 0 || id !== null ) return;
			e.preventDefault();
			this.svg.focus( { preventScroll: true } );
			id = e.pointerId;
			try {

				el.setPointerCapture( id );

			} catch { /* ignore */ }

			this.el.classList.add( 'is-dragging' );
			this.ui._dragStart();
			this._set( map( e ) );

		} );
		el.addEventListener( 'pointermove', ( e ) => {

			if ( e.pointerId === id ) this._set( map( e ) );

		} );
		const end = ( e ) => {

			if ( e.pointerId !== id ) return;
			id = null;
			this.el.classList.remove( 'is-dragging' );
			this.ui._dragEnd();
			if ( this.onFinishChange ) {

				try {

					this.onFinishChange( this.value, this );

				} catch ( err ) {

					console.error( err );

				}

			}

		};

		el.addEventListener( 'pointerup', end );
		el.addEventListener( 'pointercancel', end );

	}

	// Type "14:30" or decimal hours "14.5".
	_edit() {

		if ( ! this.enabled || this._editing ) return;
		this._editing = true;
		const inp = h( 'input', 'em-value-input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': this.label, value: fmtClock( Number( this.value ) || 0 ) } );
		this.valueEl.replaceWith( inp );
		inp.focus();
		inp.select();
		const finish = ( commit ) => {

			if ( ! this._editing ) return;
			this._editing = false;
			if ( commit ) {

				const s = inp.value.trim();
				const m = /^(\d{1,2})\s*[:h]\s*(\d{1,2})$/i.exec( s );
				const hh = m ? Number( m[ 1 ] ) + Number( m[ 2 ] ) / 60 : parseFloat( s.replace( ',', '.' ) );
				if ( isFinite( hh ) ) this._set( ( ( hh % 24 ) + 24 ) % 24 );

			}

			inp.replaceWith( this.valueEl );
			this._h = null;
			this.update();

		};

		inp.addEventListener( 'keydown', ( e ) => {

			e.stopPropagation();
			if ( e.key === 'Enter' || e.key === 'Escape' ) {

				e.preventDefault();
				finish( e.key === 'Enter' );
				this.svg.focus( { preventScroll: true } );

			}

		} );
		inp.addEventListener( 'blur', () => finish( true ) );

	}

	isModified() {

		return differs( Number( this.value ) || 0, this._default );

	}

	update() {

		const v = Number( this.value );
		const hrs = isFinite( v ) ? ( ( v % 24 ) + 24 ) % 24 : 0;
		if ( hrs !== this._h ) {

			this._h = hrs;
			this._paint( hrs );

		}

		this._syncModified();
		return this;

	}

	_paint( hrs ) {

		const p = todPoint( hrs );
		const e = p.elev;
		const [ zen, hor ] = skyAt( hrs );
		const f = ( n ) => n.toFixed( 2 );
		this.stopZ.setAttribute( 'stop-color', zen );
		this.stopH.setAttribute( 'stop-color', hor );
		this.stopSea.setAttribute( 'stop-color', mixHex( hor, '#04121c', 0.72 ) );

		this.sun.setAttribute( 'transform', `translate(${ f( p.x ) } ${ f( p.y ) })` );
		this.disc.setAttribute( 'fill', e < 0 ? '#ffd2a0' : mixHex( '#ffe2b4', '#fff8ec', clamp( e * 2.2, 0, 1 ) ) );
		this.sunGlow.setAttribute( 'opacity', clamp( ( e + 0.12 ) / 0.25, 0.2, 1 ).toFixed( 3 ) );
		this.el.classList.toggle( 'is-night', e < - 0.02 );

		const night = clamp( ( 0.08 - e ) / 0.3, 0, 1 );
		this.stars.setAttribute( 'opacity', night.toFixed( 3 ) );
		const m = todPoint( hrs + 12 );
		this.moon.setAttribute( 'transform', `translate(${ f( m.x ) } ${ f( m.y ) })` );
		this.moon.setAttribute( 'opacity', ( night * 0.95 ).toFixed( 3 ) );

		const low = e > - 0.25 ? Math.pow( 1 - Math.min( 1, Math.abs( e ) / 0.6 ), 2 ) : 0;
		this.haze.setAttribute( 'cx', f( p.x ) );
		this.haze.setAttribute( 'opacity', ( low * 0.85 ).toFixed( 3 ) );

		// reflection streak on the water, strongest for a low sun
		const gry = 6 + ( 1 - clamp( e, 0, 1 ) ) * 16;
		this.glint.setAttribute( 'cx', f( p.x ) );
		this.glint.setAttribute( 'cy', f( TOD.cy + gry * 0.95 ) );
		this.glint.setAttribute( 'rx', f( 2.5 + ( 1 - clamp( e, 0, 1 ) ) * 3 ) );
		this.glint.setAttribute( 'ry', f( gry ) );
		this.glint.setAttribute( 'opacity', e > 0 ? ( 0.85 * Math.pow( 1 - e, 1.5 ) ).toFixed( 3 ) : '0' );

		const clock = fmtClock( hrs );
		const phase = phaseAt( hrs );
		this.valueEl.textContent = clock;
		this.phase.textContent = phase;
		this.knob.style.left = `${ ( hrs / 24 ) * 100 }%`;
		this.svg.setAttribute( 'aria-valuenow', hrs.toFixed( 2 ) );
		this.svg.setAttribute( 'aria-valuetext', `${ clock }, ${ phase }` );

	}

}

// ════════════════════════════════════════════════════════════════════════════
// Containers: Tab → Folder (nestable) → controls
// ════════════════════════════════════════════════════════════════════════════

class Container {

	constructor( ui, parent = null ) {

		this.ui = ui;
		this.parent = parent;
		this.children = [];
		this.body = null;

	}

	_append( el ) {

		this.body.append( el );

	}

	_add( c ) {

		this.children.push( c );
		return c;

	}

	addFolder( label, opts ) {

		return this._add( new Folder( this, label, opts ) );

	}

	addSlider( o ) {

		return this._add( new SliderControl( this, o ) );

	}

	addToggle( o ) {

		return this._add( new ToggleControl( this, o ) );

	}

	addSelect( o ) {

		return this._add( new SelectControl( this, o ) );

	}

	addColor( o ) {

		return this._add( new ColorControl( this, o ) );

	}

	addButton( o ) {

		return this._add( new ButtonControl( this, o ) );

	}

	addPresets( o ) {

		return this._add( new PresetsControl( this, o ) );

	}

	addTimeOfDay( o ) {

		return this._add( new TimeOfDayControl( this, o ) );

	}

	addInfo( o ) {

		return this._add( new InfoControl( this, o ) );

	}

	// All controls below this container, depth first.
	controls() {

		const out = [];
		for ( const c of this.children ) {

			if ( c instanceof Container ) out.push( ...c.controls() );
			else out.push( c );

		}

		return out;

	}

	refresh() {

		for ( const c of this.controls() ) c.update();
		return this;

	}

	// Resets every control below this container to its default.
	reset() {

		for ( const c of this.controls() ) c.reset();
		return this;

	}

}

class Folder extends Container {

	constructor( parent, label, { icon: iconName, open = true, tooltip } = {} ) {

		super( parent.ui, parent );
		this.label = String( label ?? '' );
		this.isOpen = true;
		this.el = h( 'section', 'em-folder' + ( parent instanceof Folder ? ' is-nested' : '' ) );
		const bodyId = uid( 'em-fb' );
		this.head = h( 'button', 'em-folder-head', { type: 'button', 'aria-expanded': 'true', 'aria-controls': bodyId } );
		this.head.innerHTML = ( iconName ? icon( iconName, 'em-folder-ico' ) : '' ) +
			`<span class="em-folder-title">${ esc( this.label ) }</span>` + icon( 'chevron-down', 'em-folder-chev' );
		if ( tooltip ) this.head.dataset.tip = tooltip;
		this.wrap = h( 'div', 'em-folder-wrap', { id: bodyId } );
		this.body = h( 'div', 'em-folder-body' );
		this.wrap.append( this.body );
		this.el.append( this.head, this.wrap );
		parent._append( this.el );
		this.head.addEventListener( 'click', () => this.toggle() );
		this.setOpen( open );

	}

	setOpen( b ) {

		this.isOpen = !! b;
		this.el.classList.toggle( 'is-open', this.isOpen );
		this.head.setAttribute( 'aria-expanded', String( this.isOpen ) );
		this.wrap.inert = ! this.isOpen;
		if ( this.isOpen ) this.refresh();
		return this;

	}

	open() {

		return this.setOpen( true );

	}

	close() {

		return this.setOpen( false );

	}

	toggle() {

		return this.setOpen( ! this.isOpen );

	}

	setVisible( b ) {

		this.el.hidden = ! b;
		return this;

	}

	setLabel( text ) {

		this.label = String( text );
		this.head.querySelector( '.em-folder-title' ).textContent = this.label;
		return this;

	}

}

class Tab extends Container {

	constructor( ui, id, label, iconName ) {

		super( ui, null );
		this.isTab = true;
		this.isOpen = true;
		this.id = id;
		this.label = String( label );
		this.iconName = iconName;
		this._scroll = 0;
		const pageId = uid( 'em-page' ), tabId = uid( 'em-tab' );
		this.page = h( 'div', 'em-page', { role: 'tabpanel', id: pageId, 'aria-labelledby': tabId, hidden: true } );
		this.body = this.page;
		this.btn = h( 'button', 'em-tab', { type: 'button', role: 'tab', id: tabId, 'aria-selected': 'false', 'aria-controls': pageId, tabindex: '-1', 'data-tip': this.label } );
		this.btn.innerHTML = icon( iconName ) + `<span class="em-tab-label">${ esc( this.label ) }</span>`;
		this.railBtn = h( 'button', 'em-rail-btn', { type: 'button', 'aria-label': this.label, 'data-tip': this.label, 'data-tip-side': 'left' } );
		this.railBtn.innerHTML = icon( iconName );
		this.btn.addEventListener( 'click', () => ui.selectTab( id ) );
		this.railBtn.addEventListener( 'click', () => {

			ui.selectTab( id );
			ui.togglePanel( true );

		} );

	}

	get el() {

		return this.page;

	}

	select() {

		this.ui.selectTab( this.id );
		return this;

	}

	setVisible( b ) {

		this.btn.hidden = ! b;
		this.railBtn.hidden = ! b;
		if ( ! b && this.ui.activeTab === this ) {

			const next = [ ...this.ui.tabs.values() ].find( ( t ) => t !== this && ! t.btn.hidden );
			if ( next ) this.ui.selectTab( next.id );

		}

		return this;

	}

}

// ════════════════════════════════════════════════════════════════════════════
// UI
// ════════════════════════════════════════════════════════════════════════════

const NAV_KEYS = new Set( [ 'Space', 'Enter', 'NumpadEnter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Tab' ] );

export class UI {

	constructor( container = document.body ) {

		this.container = container || document.body;
		this.tabs = new Map();
		this.activeTab = null;
		this._controls = new Set();
		this._panelOpen = false;
		this._photo = false;
		this._help = false;
		this._start = false;
		this._startDismissed = false;
		this._overUI = false;
		this._drag = 0;
		this._menu = null;
		this._menuAnchor = null;
		this._toasts = [];
		this._spark = [];
		this._sparkAcc = { gapSum: 0, gapCount: 0, cpuSum: 0, cpuCount: 0, gpuSum: 0, gpuCount: 0 };
		this._sparkT = 0;
		this._statsT = 0;
		this._lvl = 'good';
		this._lastAct = performance.now();
		this._idle = false;
		this._ac = new AbortController();

		// Hooks: assign a function (or an array of functions).
		this.onPhotoMode = null; // ( on ) photo mode entered / left (P key or setPhotoMode)
		this.onPanelInteract = null; // ( event ) pointerdown on the settings panel or rail
		this.onPanelToggle = null; // ( open )
		this.onHelpToggle = null; // ( open )
		this.worldExperience = null;
		this.connectionDiagnosticsProvider = null;
		this.connectionRetryHandler = null;
		// Opening the panel exits pointer lock so the cursor can reach it.
		this.releasePointerOnPanel = true;

		// index.html ships a temporary FPS counter; the HUD replaces it.
		document.getElementById( 'fps' )?.remove();

		this.root = h( 'div', 'em-root', { 'data-panel': 'closed' } );
		this._buildHUD();
		this._buildPanel();
		this._buildHelp();
		this._buildStart();
		this.loaderDiagnosticsButton = document.querySelector( '#loader .loader-diagnostics-button' );
		this.loaderDiagnosticsButton?.addEventListener( 'click', () => this.#downloadConnectionDiagnostics() );
		this.tipEl = h( 'div', 'em-tip', { role: 'tooltip', 'aria-hidden': 'true' } );
		this.root.append( this.tipEl );
		this.container.append( this.root );

		this._bindGlobal();
		this._timer = setInterval( () => this._tick(), 250 );

	}

	// ── builders ────────────────────────────────────────────────────────────

	_buildHUD() {

		const hud = this.hud = h( 'div', 'em-hud' );

		// top-left: frame rate, then brand + traversal mode
		const tl = h( 'div', 'em-tl' );
		const stats = this.statsEl = h( 'div', 'em-stats em-glass', { 'data-level': 'good', 'aria-hidden': 'true' } );
		stats.innerHTML = `
			<div class="em-stats-main"><span class="em-fps">--</span><span class="em-fps-unit">fps</span></div>
			<canvas class="em-spark"></canvas>
			<div class="em-stats-sub">
				<span class="em-kv em-kv-gap"><span class="em-k" title="Smoothed elapsed time between successive app-frame updates, including browser scheduling pauses">gap</span><span class="em-v em-ms">--</span></span>
				<span class="em-kv em-kv-cpu" hidden><span class="em-k" title="Browser-side CPU time for a frame">cpu</span><span class="em-v em-cpu">--</span></span>
				<span class="em-kv em-kv-gpu" hidden><span class="em-k" title="Measured GPU execution time">gpu</span><span class="em-v em-gpu">--</span></span>
			</div>`;
		this.fpsEl = stats.querySelector( '.em-fps' );
		this.msEl = stats.querySelector( '.em-ms' );
		this.cpuEl = stats.querySelector( '.em-cpu' );
		this.cpuKv = stats.querySelector( '.em-kv-cpu' );
		this.gpuEl = stats.querySelector( '.em-gpu' );
		this.gpuKv = stats.querySelector( '.em-kv-gpu' );
		this.sparkEl = stats.querySelector( '.em-spark' );

		const brand = h( 'div', 'em-brand' );
		brand.innerHTML = `${ brandMark() }<span class="em-brand-name">ELSEMESH</span>`;
		this.modeEl = h( 'div', 'em-mode is-empty', { role: 'status' } );
		this.modeIco = h( 'span', 'em-mode-ico' );
		this.modeText = h( 'span', 'em-mode-text' );
		this.modeEl.append( this.modeIco, this.modeText );
		brand.append( this.modeEl );
		tl.append( stats, brand );

		// top-centre: notifications
		this.toastsEl = h( 'div', 'em-toasts', { 'aria-live': 'polite' } );

		// bottom-centre: interaction prompt
		this.promptEl = h( 'div', 'em-prompt em-glass', { 'aria-live': 'polite' } );
		this.promptKey = h( 'kbd', 'em-prompt-key' );
		this.promptText = h( 'span', 'em-prompt-text' );
		this.promptEl.append( this.promptKey, this.promptText );

		// bottom-left: boat instruments
		this.boatEl = this._buildBoat();

		// left: depth sounder
		this.depthEl = h( 'div', 'em-depth em-glass', { 'aria-hidden': 'true' } );
		this.depthEl.innerHTML = `
			<canvas class="em-depth-tape"></canvas>
			<span class="em-depth-mark"></span>
			<div class="em-depth-read">
				<div class="em-depth-line"><span class="em-depth-num">0.0</span><span class="em-unit">m</span></div>
				<span class="em-g-lab">Depth</span>
			</div>`;
		this.depthCanvas = this.depthEl.querySelector( '.em-depth-tape' );
		this.depthNum = this.depthEl.querySelector( '.em-depth-num' );
		this.navigationEl = this._buildNavigation();

		hud.append( tl, this.toastsEl, this.promptEl, this.boatEl, this.depthEl, this.navigationEl );

		// the one element that survives photo mode
		this.photoHint = h( 'div', 'em-photo-hint' );
		this.photoHint.innerHTML = '<kbd>P</kbd><span>Exit photo mode</span>';

		this.root.append( hud, this.photoHint );

	}

	_buildNavigation() {

		const el = h( 'div', 'em-navigation', { 'aria-hidden': 'true' } );
		const map = this.navigationMap = h( 'div', 'em-nav-map' );
		this.navigationMapImage = h( 'img', 'em-nav-map-image', { alt: '', draggable: 'false' } );
		this.navigationMapMarker = h( 'span', 'em-nav-player', { 'aria-hidden': 'true' } );
		map.append( this.navigationMapImage, this.navigationMapMarker );

		const compass = this.navigationCompass = h( 'div', 'em-nav-compass' );
		compass.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="em-nav-ring" cx="50" cy="50" r="47"/><g class="em-nav-card"><text class="em-nav-n" x="50" y="13">N</text><text class="em-nav-e" x="87" y="53">E</text><text class="em-nav-s" x="50" y="93">S</text><text class="em-nav-w" x="13" y="53">W</text></g><path class="em-nav-pointer" d="M50 17 44 34 50 30 56 34Z"/></svg><div class="em-nav-readout"><span class="em-nav-degrees">000°</span><span class="em-nav-cardinal">N</span></div>`;
		this.navigationCard = compass.querySelector( '.em-nav-card' );
		this.navigationLabels = [ '.em-nav-n', '.em-nav-e', '.em-nav-s', '.em-nav-w' ].map( selector => compass.querySelector( selector ) );
		this.navigationDegrees = compass.querySelector( '.em-nav-degrees' );
		this.navigationCardinal = compass.querySelector( '.em-nav-cardinal' );
		el.append( map, compass );
		return el;

	}

	setNavigationHUD( { navigation, theme, position, heading = 0, avatarHeading = heading } = {} ) {

		const compass = navigation?.compass;
		const map = navigation?.map;
		const activeMap = navigationMapLayer( map, position?.y );
		const visible = !! ( compass || activeMap );
		this.navigationEl.classList.toggle( 'is-on', visible );
		this.navigationEl.setAttribute( 'aria-hidden', visible ? 'false' : 'true' );
		if ( ! visible ) {
			this.navigationMap.hidden = true;
			this.navigationCompass.hidden = true;
			this.navigationMapImage.removeAttribute( 'src' );
			return;
		}

		if ( navigation !== this._navigationConfig || theme !== this._navigationTheme ) {
			this._navigationConfig = navigation;
			this._navigationTheme = theme;
			this.navigationCompass.hidden = ! compass;
			this.navigationLabels.forEach( ( label, index ) => { label.textContent = compass ? compass[ [ 'north', 'east', 'south', 'west' ][ index ] ] : ''; } );
			const colors = theme?.colors || {};
			this.navigationEl.style.setProperty( '--em-nav-bg', colors.background || '#11131a' );
			this.navigationEl.style.setProperty( '--em-nav-surface', colors.surface || '#20212a' );
			this.navigationEl.style.setProperty( '--em-nav-accent', colors.accent || '#5fe3d4' );
			this.navigationEl.style.setProperty( '--em-nav-text', colors.text || '#eef6f8' );
			this.navigationEl.style.setProperty( '--em-nav-muted', colors.muted || '#a8b7bd' );
			this.navigationEl.style.setProperty( '--em-nav-border', colors.border || '#627178' );
		}
		this.navigationMap.hidden = ! activeMap;
		if ( activeMap ) {
			this.navigationMapImage.alt = activeMap.alt;
		} else this.navigationMapImage.removeAttribute( 'src' );

		const degrees = normalizeNavigationHeading( heading );
		const mapDegrees = normalizeNavigationHeading( map?.headingSource === 'avatar' ? avatarHeading : heading );
		if ( compass ) {
			this.navigationCard.setAttribute( 'transform', `rotate(${ - degrees } 50 50)` );
			this.navigationDegrees.textContent = `${ String( Math.round( degrees ) % 360 ).padStart( 3, '0' ) }°`;
			this.navigationCardinal.textContent = compass[ [ 'north', 'east', 'south', 'west' ][ Math.round( degrees / 90 ) % 4 ] ];
		}
		if ( activeMap ) {
			const headingUp = map?.orientation !== 'north-up';
			const zoom = map?.zoom ?? 1;
			const projected = navigationMapPosition( activeMap.bounds, position, this.navigationMapImage.naturalWidth || 1, this.navigationMapImage.naturalHeight || 1 );
			const markerVisible = !! projected?.visible;
			if ( headingUp && ! markerVisible ) {
				this.navigationMap.hidden = true;
				this.navigationMapImage.removeAttribute( 'src' );
				return;
			}
			if ( this.navigationMapImage.getAttribute( 'src' ) !== activeMap.src ) this.navigationMapImage.setAttribute( 'src', activeMap.src );
			this.navigationMapMarker.hidden = ! markerVisible;
			if ( headingUp ) {
				this.navigationMapImage.style.right = 'auto';
				this.navigationMapImage.style.bottom = 'auto';
				this.navigationMapImage.style.width = `${ ( zoom * 100 ).toFixed( 2 ) }%`;
				this.navigationMapImage.style.height = `${ ( zoom * 100 ).toFixed( 2 ) }%`;
				this.navigationMapImage.style.left = `${ ( 50 - projected.x * zoom * 100 ).toFixed( 2 ) }%`;
				this.navigationMapImage.style.top = `${ ( 50 - projected.y * zoom * 100 ).toFixed( 2 ) }%`;
				this.navigationMapImage.style.transformOrigin = `${ ( projected.x * 100 ).toFixed( 2 ) }% ${ ( projected.y * 100 ).toFixed( 2 ) }%`;
				this.navigationMapImage.style.transform = `rotate(${ - mapDegrees }deg)`;
				this.navigationMapMarker.style.left = '50%';
				this.navigationMapMarker.style.top = '50%';
				this.navigationMapMarker.style.transform = 'translate(-50%, -50%)';
			} else {
				this.navigationMapImage.style.right = '0';
				this.navigationMapImage.style.bottom = '0';
				this.navigationMapImage.style.width = '100%';
				this.navigationMapImage.style.height = '100%';
				this.navigationMapImage.style.left = '0';
				this.navigationMapImage.style.top = '0';
				this.navigationMapImage.style.transformOrigin = '50% 50%';
				this.navigationMapImage.style.transform = 'none';
			}
			if ( markerVisible && ! headingUp ) {
				this.navigationMapMarker.style.left = `${ ( projected.x * 100 ).toFixed( 2 ) }%`;
				this.navigationMapMarker.style.top = `${ ( projected.y * 100 ).toFixed( 2 ) }%`;
				this.navigationMapMarker.style.transform = `translate(-50%, -50%) rotate(${ mapDegrees }deg)`;
			}
		}

	}

	_buildBoat() {

		const el = h( 'div', 'em-boat em-glass', { 'aria-hidden': 'true' } );
		const P = ( cx, r, deg ) => {

			const a = deg * Math.PI / 180;
			return [ ( cx + r * Math.cos( a ) ).toFixed( 2 ), ( cx + r * Math.sin( a ) ).toFixed( 2 ) ];

		};

		// RPM arc: 270° sweep from 135° (lower left) clockwise to 45° (lower right)
		const ARC = 'M24.64 95.36A50 50 0 1 1 95.36 95.36';
		let ticks = '';
		for ( let i = 0; i <= 10; i ++ ) {

			const maj = i % 5 === 0;
			const [ x1, y1 ] = P( 60, maj ? 37.5 : 40.5, 135 + 27 * i );
			const [ x2, y2 ] = P( 60, 44, 135 + 27 * i );
			ticks += `<line class="${ maj ? 'maj' : '' }" x1="${ x1 }" y1="${ y1 }" x2="${ x2 }" y2="${ y2 }"/>`;

		}

		// compass card: ticks every 10°, cardinal letters every 90°
		let card = '';
		for ( let d = 0; d < 360; d += 10 ) {

			const maj = d % 30 === 0;
			const [ x1, y1 ] = P( 50, maj ? 37 : 40, d - 90 );
			const [ x2, y2 ] = P( 50, 44, d - 90 );
			card += `<line class="${ maj ? 'maj' : 'min' }" x1="${ x1 }" y1="${ y1 }" x2="${ x2 }" y2="${ y2 }"/>`;

		}

		for ( const [ t, d ] of [ [ 'N', 0 ], [ 'E', 90 ], [ 'S', 180 ], [ 'W', 270 ] ] ) {

			const [ x, y ] = P( 50, 29, d - 90 );
			card += `<text class="${ t === 'N' ? 'is-n' : '' }" x="${ x }" y="${ y }" transform="rotate(${ d } ${ x } ${ y })">${ t }</text>`;

		}

		const gid = uid( 'em-rpm' );
		el.innerHTML = `
			<div class="em-thr">
				<div class="em-thr-bar"><span class="em-thr-pos"></span><span class="em-thr-neg"></span><span class="em-thr-zero"></span></div>
				<span class="em-thr-val">0%</span>
			</div>
			<div class="em-dial">
				<svg viewBox="0 0 120 120">
					<defs><linearGradient id="${ gid }" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#3fc0d6"/><stop offset=".62" stop-color="#5fe3d4"/><stop offset="1" stop-color="#ffb86b"/></linearGradient></defs>
					<path class="em-dial-bg" d="${ ARC }"/>
					<path class="em-dial-red" d="${ ARC }" pathLength="100" stroke-dasharray="14 100" stroke-dashoffset="-86"/>
					<path class="em-dial-val" d="${ ARC }" pathLength="100" stroke-dasharray="0 100" stroke="url(#${ gid })"/>
					<g class="em-dial-ticks">${ ticks }</g>
					<circle class="em-dial-head" r="3" cx="24.64" cy="95.36"/>
					<text class="em-dial-rpm" x="60" y="105">rpm 0%</text>
				</svg>
				<div class="em-dial-center"><span class="em-speed">0.0</span><span class="em-g-unit">knots</span></div>
			</div>
			<div class="em-compass">
				<svg viewBox="0 0 100 100">
					<circle class="em-compass-ring" cx="50" cy="50" r="47"/>
					<g class="em-compass-card">${ card }</g>
					<path class="em-lubber" d="M45.5 1.5h9L50 8.5z"/>
				</svg>
				<div class="em-hdg"><span class="em-hdg-num">000°</span><span class="em-hdg-card">N</span></div>
			</div>`;
		this.bThrPos = el.querySelector( '.em-thr-pos' );
		this.bThrNeg = el.querySelector( '.em-thr-neg' );
		this.bThrText = el.querySelector( '.em-thr-val' );
		this.bArc = el.querySelector( '.em-dial-val' );
		this.bHead = el.querySelector( '.em-dial-head' );
		this.bRpmText = el.querySelector( '.em-dial-rpm' );
		this.bSpeed = el.querySelector( '.em-speed' );
		this.bCard = el.querySelector( '.em-compass-card' );
		this.bHdgText = el.querySelector( '.em-hdg-num' );
		this.bHdgCard = el.querySelector( '.em-hdg-card' );
		return el;

	}

	_buildPanel() {

		const panel = this.panel = h( 'aside', 'em-panel em-glass em-interactive', { 'aria-label': 'Settings' } );
		panel.inert = true;

		const head = h( 'header', 'em-panel-head' );
		head.append( h( 'div', 'em-panel-title', { text: 'Settings' } ) );
		const actions = h( 'div', 'em-panel-actions' );
		const action = ( name, tip, fn ) => {

			const b = h( 'button', 'em-icon-btn', { type: 'button', 'aria-label': tip, 'data-tip': tip, html: icon( name ) } );
			b.addEventListener( 'click', fn );
			actions.append( b );
			return b;

		};

		action( 'viewfinder', 'Photo mode (P)', () => this.setPhotoMode( true ) );
		action( 'help', 'Controls (F1)', () => this.toggleHelp() );
		this.connectionDiagnosticsButton = action( 'info', 'Download connection report', () => this.#downloadConnectionDiagnostics() );
		this.connectionDiagnosticsButton.hidden = true;
		action( 'chevrons-right', 'Collapse (H)', () => this.togglePanel( false ) );
		head.append( actions );

		this.tabBar = h( 'div', 'em-tabs', { role: 'tablist', 'aria-label': 'Settings sections' } );
		this.tabBar.addEventListener( 'keydown', ( e ) => {

			const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? - 1 : 0;
			if ( ! d ) return;
			e.preventDefault();
			e.stopPropagation();
			const list = [ ...this.tabs.values() ].filter( ( t ) => ! t.btn.hidden );
			const i = list.indexOf( this.activeTab );
			const next = list[ ( i + d + list.length ) % list.length ];
			if ( next ) {

				this.selectTab( next.id );
				next.btn.focus();

			}

		} );

		this.pages = h( 'div', 'em-pages' );

		const foot = h( 'footer', 'em-panel-foot' );
		foot.innerHTML = '<span><kbd>H</kbd>Hide</span><span><kbd>F1</kbd>Controls</span><span><kbd>P</kbd>Photo mode</span>';
		panel.append( head, this.tabBar, this.pages, foot );

		// collapsed state: a slim rail of tab icons
		const rail = this.rail = h( 'nav', 'em-rail em-glass em-interactive', { 'aria-label': 'Settings' } );
		const open = h( 'button', 'em-rail-btn em-rail-open', { type: 'button', 'aria-label': 'Open settings', 'data-tip': 'Settings (H)', 'data-tip-side': 'left', html: icon( 'sliders' ) } );
		open.addEventListener( 'click', () => this.togglePanel( true ) );
		this.railTabs = h( 'div', 'em-rail-tabs' );
		const help = h( 'button', 'em-rail-btn', { type: 'button', 'aria-label': 'Controls', 'data-tip': 'Controls (F1)', 'data-tip-side': 'left', html: icon( 'help' ) } );
		help.addEventListener( 'click', () => this.toggleHelp() );
		rail.append( open, h( 'span', 'em-rail-sep' ), this.railTabs, h( 'span', 'em-rail-sep' ), help );

		this.root.append( rail, panel );

	}

	setConnectionDiagnosticsProvider( provider ) {
		this.connectionDiagnosticsProvider = typeof provider === 'function' ? provider : null;
		if ( this.connectionDiagnosticsButton ) this.connectionDiagnosticsButton.hidden = ! this.connectionDiagnosticsProvider;
		if ( this.loaderDiagnosticsButton ) this.loaderDiagnosticsButton.hidden = ! this.connectionDiagnosticsProvider;
	}

	setConnectionRetryHandler( handler ) {
		this.connectionRetryHandler = typeof handler === 'function' ? handler : null;
	}

	#downloadConnectionDiagnostics() {
		let report;
		try { report = this.connectionDiagnosticsProvider?.(); } catch { report = null; }
		if ( ! report ) {
			this.toast( 'Connection report is not available yet' );
			return;
		}
		const loaderState = this._loaderState();
		const diagnosticReport = {
			...report,
			loader: {
				status: loaderState.status || null,
				percentText: loaderState.pct?.textContent || null,
				elapsedText: loaderState.time?.textContent || null,
				detailDone: loaderState.detailDone,
				detailTotal: loaderState.detailTotal,
				detailIdleMs: Math.round( performance.now() - loaderState.lastProgressAt ),
				stageAgeMs: Math.round( performance.now() - loaderState.stageT ),
				visibility: document.visibilityState,
				maxVisibleFrameGapMs: loaderState.maxVisibleFrameGapMs,
				longTasks: { count: loaderState.longTaskCount, maxDurationMs: loaderState.longTaskMaxMs },
				progressHistory: loaderState.progressHistory.map( entry => ( { ...entry } ) ),
			},
		};
		const blob = new Blob( [ `${JSON.stringify( diagnosticReport, null, 2 )}\n` ], { type: 'application/json' } );
		const url = URL.createObjectURL( blob );
		const link = document.createElement( 'a' );
		link.href = url;
		link.download = 'elsemesh-connection-diagnostics.json';
		link.click();
		setTimeout( () => URL.revokeObjectURL( url ), 1000 );
		this.toast( 'Connection report downloaded' );
	}

	_buildHelp() {

		const k = ( ...keys ) => keys.map( ( x ) => `<kbd>${ x }</kbd>` ).join( '' );
		const row = ( keys, text ) => `<div class="em-help-row"><span class="em-keys">${ keys }</span><span class="em-help-text">${ text }</span></div>`;
		const wasd = '<span class="em-wasd"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span>';
		const mouse = `<kbd class="em-kbd-ico" aria-label="Mouse">${ icon( 'mouse' ) }</kbd>`;

		const el = this.helpEl = h( 'div', 'em-help em-interactive', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'em-help-title', hidden: true } );
		el.innerHTML = `
			<div class="em-help-card em-glass">
				<header class="em-help-head">
					<div>
						<h2 id="em-help-title">Controls</h2>
						<p>Click the view to capture the mouse. Esc releases it.</p>
						<p class="em-help-touch-hint">On a touch screen, use the left stick to move and the right stick to look. Tap an action prompt to interact.</p>
					</div>
					<button type="button" class="em-icon-btn em-help-close" aria-label="Close" data-tip="Close (F1)">${ icon( 'close' ) }</button>
				</header>
				<div class="em-help-grid">
					<section>
						<h3>Move</h3>
						${ row( wasd, 'Move' ) }
						${ row( ARROW_KEY_LAYOUT, 'Look around' ) }
						${ row( mouse, 'Look around<small>Click to capture</small>' ) }
						${ row( k( 'Shift' ), 'Sprint' ) }
						${ row( k( 'Space' ), 'Jump' ) }
						${ row( k( 'C' ), 'Crouch' ) }
					</section>
					<section>
						<h3>Interact</h3>
						${ row( k( 'E' ), 'Interact' ) }
						${ row( k( 'F' ), 'Free camera' ) }
						${ row( k( 'T' ), 'Pause time' ) }
						${ row( k( 'L' ), 'Flashlight' ) }
						${ row( k( 'M' ), 'Mute' ) }
					</section>
					<section>
						<h3>Interface</h3>
						${ row( k( 'H' ), 'Settings panel' ) }
						${ row( k( 'P' ), 'Photo mode<small>Hides all interface</small>' ) }
						${ row( k( 'F1' ) + k( '?' ), 'This sheet' ) }
						${ row( k( 'Esc' ), 'Release the mouse' ) }
					</section>
				</div>
				<div class="em-help-guide">
					<span><b>This ThruHold:</b> <span class="em-help-world-guide"></span></span>
				</div>
			</div>`;
		el.querySelector( '.em-help-close' ).addEventListener( 'click', () => this.toggleHelp( false ) );
		el.addEventListener( 'click', ( e ) => {

			if ( e.target === el ) this.toggleHelp( false );

		} );
		this.root.append( el );
		this._updateWorldGuide();

	}

	_updateWorldGuide() {

		const guide = this.helpEl?.querySelector( '.em-help-world-guide' );
		if ( ! guide ) return;
		guide.textContent = this.worldExperience?.tagline || this.worldExperience?.tips?.[ 0 ] || 'Activities and controls are provided by this ThruHold.';

	}

	_buildStart() {

		const el = this.startEl = h( 'div', 'em-start em-interactive', { hidden: true } );
		el.innerHTML = `
			<div class="em-start-inner">
				${ brandMark( 'em-start-mark' ) }
				<div class="em-start-title">ELSEMESH</div>
				<button type="button" class="em-start-cta"><span class="em-start-pulse" aria-hidden="true"></span>${ icon( 'mouse' ) }<span>Tap or click to explore</span></button>
				<div class="em-start-touch-hint">Left stick moves · right stick looks · tap action prompts</div>
				<div class="em-start-keys">
					<span><span class="em-wasd"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span>Move</span>
					<span><span class="em-look-inputs">${ ARROW_KEY_LAYOUT }<kbd class="em-kbd-ico">${ icon( 'mouse' ) }</kbd></span>Look</span>
					<span><kbd>E</kbd>Interact</span>
					<span><kbd>H</kbd>Settings</span>
					<span><kbd>F1</kbd>All controls</span>
				</div>
			</div>`;
		this.root.append( el );
	}

	// ── global wiring ───────────────────────────────────────────────────────

	_bindGlobal() {

		const signal = this._ac.signal;
		for ( const el of [ this.panel, this.rail, this.helpEl, this.startEl ] ) this._isolate( el );

		const interact = ( e ) => {

			this._activity();
			callHook( this.onPanelInteract, e );

		};

		this.panel.addEventListener( 'pointerdown', interact );
		this.rail.addEventListener( 'pointerdown', interact );

		// Mouse-activated buttons give focus back so Space/Enter reach the game again.
		for ( const el of [ this.panel, this.rail, this.helpEl ] ) {

			el.addEventListener( 'click', ( e ) => {

				if ( e.detail === 0 ) return;
				const b = e.target.closest?.( 'button' );
				if ( b && ! b.classList.contains( 'em-dd' ) ) b.blur();

			} );

		}

		window.addEventListener( 'keydown', ( e ) => {

			this._activity();
			this._onKey( e );

		}, { signal } );

		// any input (mouse-look included) keeps the HUD awake
		window.addEventListener( 'wheel', () => this._activity(), { passive: true, signal } );
		document.addEventListener( 'pointermove', ( e ) => {

			const locked = !! document.pointerLockElement;
			this._overUI = ! locked && !! e.target?.closest?.( '.em-interactive' );
			this._activity();
			if ( this._photo && ! locked ) this._pokePhotoHint();

		}, { passive: true, signal } );

		document.addEventListener( 'pointerdown', ( e ) => {

			const inUI = !! e.target?.closest?.( '.em-interactive' );
			this._overUI = inUI && ! document.pointerLockElement;
			if ( this._menu && ! this._menu.contains( e.target ) && ! this._menuAnchor?.contains( e.target ) ) this._closeMenu();
			if ( ! inUI ) {

				const a = document.activeElement;
				if ( a && a !== document.body && this.root.contains( a ) ) a.blur();

			}

			this._hideTip();

		}, { capture: true, signal } );

		document.addEventListener( 'pointerout', ( e ) => {

			if ( ! e.relatedTarget ) this._overUI = false;

		}, { signal } );

		document.addEventListener( 'pointerlockchange', () => {

			const locked = !! document.pointerLockElement;
			this.root.classList.toggle( 'is-locked', locked );
			if ( locked ) {

				this._overUI = false;
				this._closeMenu();
				this._hideTip();
				const a = document.activeElement;
				if ( a && this.root.contains( a ) ) a.blur();

			} else {

				this._activity();

			}

		}, { signal } );

		window.addEventListener( 'resize', () => {

			this._closeMenu();
			this._hideTip();
			if ( this._spark.length ) this._drawSpark();

		}, { signal } );

		window.addEventListener( 'blur', () => {

			this._overUI = false;
			this._hideTip();

		}, { signal } );

		this.pages.addEventListener( 'scroll', () => {

			this._closeMenu();
			this._hideTip();

		}, { passive: true } );

		this.root.addEventListener( 'pointerover', ( e ) => this._tipOver( e ) );
		this.root.addEventListener( 'pointerout', ( e ) => this._tipOut( e ) );

	}

	// Keeps UI pointer/wheel/keyboard input away from the canvas and the game.
	_isolate( el ) {

		const stop = ( e ) => e.stopPropagation();
		for ( const t of [ 'pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'touchstart' ] ) el.addEventListener( t, stop, { passive: true } );
		el.addEventListener( 'contextmenu', ( e ) => {

			e.stopPropagation();
			if ( ! isTypingTarget( e.target ) ) e.preventDefault();

		} );
		el.addEventListener( 'keydown', ( e ) => {

			if ( NAV_KEYS.has( e.code ) && e.target !== el.ownerDocument.body ) e.stopPropagation();

		} );

	}

	_onKey( e ) {

		if ( isTypingTarget( e.target ) || e.ctrlKey || e.metaKey || e.altKey ) return;

		if ( e.code === 'F1' || e.key === '?' ) {

			e.preventDefault();
			if ( ! e.repeat ) {

				if ( this._photo ) this.setPhotoMode( false );
				this.toggleHelp();

			}

			return;

		}

		if ( e.code === 'Escape' ) {

			if ( this._menu ) this._closeMenu( true );
			else if ( this._help ) this.toggleHelp( false );
			return;

		}

		if ( e.repeat || this._start ) return;

		if ( e.code === 'KeyH' ) {

			if ( this._photo ) this.setPhotoMode( false );
			this.togglePanel();

		} else if ( e.code === 'KeyP' ) {

			this.setPhotoMode( ! this._photo );

		}

	}

	_tick() {

		// keep visible controls in sync with their objects; refreshes info rows ~4 Hz
		if ( this._panelOpen && ! this._photo ) {

			for ( const c of this._controls ) if ( c._isShown() ) c.update();

		}

		// the HUD recedes after a few seconds without any input
		const idle = performance.now() - this._lastAct > 5000;
		if ( idle !== this._idle ) {

			this._idle = idle;
			this.root.classList.toggle( 'is-idle', idle );

		}

	}

	_activity() {

		this._lastAct = performance.now();
		if ( this._idle ) {

			this._idle = false;
			this.root.classList.remove( 'is-idle' );

		}

	}

	_dragStart() {

		this._drag ++;
		this.root.classList.add( 'is-dragging' );
		this._hideTip();

	}

	_dragEnd() {

		this._drag = Math.max( 0, this._drag - 1 );
		if ( ! this._drag ) this.root.classList.remove( 'is-dragging' );

	}

	// ── tooltips ────────────────────────────────────────────────────────────

	_tipOver( e ) {

		const t = e.target.closest?.( '[data-tip]' );
		if ( t === this._tipT ) return;
		this._hideTip();
		if ( ! t || this._drag || document.pointerLockElement ) return;
		this._tipT = t;
		this._tipTimer = setTimeout( () => this._showTip( t ), t.closest( '.em-rail' ) ? 220 : 520 );

	}

	_tipOut( e ) {

		if ( this._tipT && ! this._tipT.contains( e.relatedTarget ) ) this._hideTip();

	}

	_showTip( t ) {

		if ( ! t.isConnected || ( t.classList.contains( 'em-tab' ) && t.classList.contains( 'is-active' ) ) ) return;
		const tip = this.tipEl;
		tip.innerHTML = esc( t.dataset.tip ) + ( t.dataset.tipHint ? `<small>${ esc( t.dataset.tipHint ) }</small>` : '' );
		tip.classList.add( 'is-on' );
		const r = t.getBoundingClientRect(), tr = tip.getBoundingClientRect();
		const left = t.dataset.tipSide === 'left';
		let x, y;
		if ( left ) {

			x = r.left - tr.width - 10;
			y = r.top + r.height / 2 - tr.height / 2;

		} else {

			x = r.left + r.width / 2 - tr.width / 2;
			y = r.top - tr.height - 8;
			if ( y < 8 ) y = r.bottom + 8;

		}

		x = clamp( x, 8, window.innerWidth - tr.width - 8 );
		y = clamp( y, 8, window.innerHeight - tr.height - 8 );
		tip.style.transform = `translate(${ Math.round( x ) }px, ${ Math.round( y ) }px)`;

	}

	_hideTip() {

		clearTimeout( this._tipTimer );
		this._tipT = null;
		this.tipEl.classList.remove( 'is-on' );

	}

	// ── dropdown menu (shared) ──────────────────────────────────────────────

	_openMenu( anchor, labels, index, onPick ) {

		this._closeMenu();
		const menu = h( 'div', 'em-menu em-interactive', { role: 'listbox' } );
		labels.forEach( ( text, i ) => {

			const it = h( 'button', 'em-menu-item', { type: 'button', role: 'option', 'aria-selected': String( i === index ), tabindex: '-1' } );
			it.innerHTML = `<span>${ esc( text ) }</span>${ i === index ? icon( 'check' ) : '' }`;
			it.addEventListener( 'click', ( e ) => {

				onPick( i );
				this._closeMenu( e.detail === 0 );

			} );
			menu.append( it );

		} );
		menu.addEventListener( 'keydown', ( e ) => {

			const items = [ ...menu.children ];
			let j = items.indexOf( document.activeElement );
			switch ( e.key ) {

				case 'ArrowDown': j = Math.min( items.length - 1, j + 1 ); break;
				case 'ArrowUp': j = Math.max( 0, j - 1 ); break;
				case 'Home': j = 0; break;
				case 'End': j = items.length - 1; break;
				case 'Escape': case 'Tab':
					e.preventDefault();
					e.stopPropagation();
					this._closeMenu( true );
					return;
				default: return;

			}

			e.preventDefault();
			e.stopPropagation();
			items[ j ]?.focus();

		} );
		this._isolate( menu );
		this.root.append( menu );

		const r = anchor.getBoundingClientRect();
		menu.style.minWidth = `${ Math.round( r.width ) }px`;
		const mh = menu.offsetHeight, mw = menu.offsetWidth;
		let top = r.bottom + 6;
		if ( top + mh > window.innerHeight - 8 ) top = Math.max( 8, r.top - 6 - mh );
		const left = clamp( r.right - mw, 8, window.innerWidth - mw - 8 );
		menu.style.top = `${ Math.round( top ) }px`;
		menu.style.left = `${ Math.round( left ) }px`;
		anchor.setAttribute( 'aria-expanded', 'true' );
		this._menu = menu;
		this._menuAnchor = anchor;
		void menu.offsetWidth;
		menu.classList.add( 'is-on' );
		const sel = menu.children[ Math.max( 0, index ) ];
		if ( sel ) {

			menu.scrollTop = Math.max( 0, sel.offsetTop - ( menu.clientHeight - sel.offsetHeight ) / 2 );
			sel.focus( { preventScroll: true } );

		}

	}

	_closeMenu( refocus = false ) {

		if ( ! this._menu ) return;
		const anchor = this._menuAnchor;
		this._menu.remove();
		this._menu = null;
		this._menuAnchor = null;
		anchor?.setAttribute( 'aria-expanded', 'false' );
		if ( refocus ) anchor?.focus( { preventScroll: true } );

	}

	// ── panel & tabs ────────────────────────────────────────────────────────

	addTab( id, label, iconName ) {

		id = String( id );
		if ( this.tabs.has( id ) ) return this.tabs.get( id );
		const tab = new Tab( this, id, label ?? id, iconName ?? id );
		this.tabs.set( id, tab );
		this.tabBar.append( tab.btn );
		this.railTabs.append( tab.railBtn );
		this.pages.append( tab.page );
		let saved = null;
		try {

			saved = localStorage.getItem( 'elsemesh.ui.tab' );

		} catch { /* storage unavailable */ }

		if ( ! this.activeTab || saved === id ) this.selectTab( id, false );
		return tab;

	}

	getTab( id ) {

		return this.tabs.get( String( id ) ) || null;

	}

	selectTab( id, remember = true ) {

		const tab = this.tabs.get( String( id ) );
		if ( ! tab ) return null;
		const prev = this.activeTab;
		if ( prev === tab ) return tab;
		if ( prev ) {

			prev._scroll = this.pages.scrollTop;
			prev.btn.setAttribute( 'aria-selected', 'false' );
			prev.btn.tabIndex = - 1;
			prev.btn.classList.remove( 'is-active' );
			prev.railBtn.classList.remove( 'is-active' );
			prev.page.hidden = true;

		}

		tab.btn.setAttribute( 'aria-selected', 'true' );
		tab.btn.tabIndex = 0;
		tab.btn.classList.add( 'is-active' );
		tab.railBtn.classList.add( 'is-active' );
		tab.page.hidden = false;
		this.activeTab = tab;
		this.pages.scrollTop = tab._scroll || 0;
		tab.refresh();
		this._closeMenu();
		this._hideTip();

		// keep the active tab visible when the strip overflows
		const bar = this.tabBar, b = tab.btn;
		requestAnimationFrame( () => {

			if ( b.offsetLeft < bar.scrollLeft ) bar.scrollLeft = b.offsetLeft - 4;
			else if ( b.offsetLeft + b.offsetWidth > bar.scrollLeft + bar.clientWidth ) bar.scrollLeft = b.offsetLeft + b.offsetWidth - bar.clientWidth + 4;

		} );

		if ( remember ) {

			try {

				localStorage.setItem( 'elsemesh.ui.tab', tab.id );

			} catch { /* storage unavailable */ }

		}

		return tab;

	}

	// Re-reads every control from its bound object (e.g. after applying a preset).
	refresh() {

		for ( const c of this._controls ) c.update();
		return this;

	}

	resetAll() {

		for ( const c of this._controls ) c.reset();
		return this;

	}

	togglePanel( force ) {

		const open = force === undefined ? ! this._panelOpen : !! force;
		if ( open === this._panelOpen ) return open;
		this._panelOpen = open;
		this.root.dataset.panel = open ? 'open' : 'closed';
		this.panel.inert = ! open;
		this.rail.inert = open;
		this._overUI = false;
		this._closeMenu();
		this._hideTip();
		if ( open ) {

			this.activeTab?.refresh();
			if ( this.releasePointerOnPanel && document.pointerLockElement ) document.exitPointerLock?.();

		} else {

			const a = document.activeElement;
			if ( a && this.panel.contains( a ) ) a.blur();

		}

		this._activity();
		callHook( this.onPanelToggle, open );
		return open;

	}

	get panelOpen() {

		return this._panelOpen;

	}

	// ── HUD ─────────────────────────────────────────────────────────────────

	setMode( label ) {

		label = label == null ? '' : String( label );
		if ( label === this._mode ) return;
		this._mode = label;
		this.modeEl.classList.toggle( 'is-empty', ! label );
		this.modeText.textContent = label;
		const ic = modeIcon( label );
		if ( ic !== this._modeIc ) {

			this._modeIc = ic;
			this.modeIco.innerHTML = icon( ic );

		}

		this.modeEl.classList.remove( 'is-bump' );
		void this.modeEl.offsetWidth;
		this.modeEl.classList.add( 'is-bump' );
		this._activity();

	}

	// setPrompt( 'E', 'Take the helm' ) shows it; setPrompt( null ) hides it.
	setPrompt( key, text ) {

		const on = key != null && key !== '';
		if ( on ) {

			const k = String( key ), t = text == null ? '' : String( text );
			if ( k !== this._pKey || t !== this._pText ) {

				this._pKey = k;
				this._pText = t;
				const touchAction = k === 'E' && window.matchMedia?.( '(pointer: coarse)' ).matches;
				const promptKeyLabel = touchAction ? 'Tap' : k;
				this.promptKey.textContent = promptKeyLabel;
				this.promptKey.classList.toggle( 'is-wide', promptKeyLabel.length > 1 );
				this.promptText.textContent = t;
				this.promptEl.classList.toggle( 'is-touch-action', touchAction );
				this.promptEl.classList.toggle( 'em-interactive', touchAction );
				this.promptEl.setAttribute( 'role', touchAction ? 'button' : 'status' );
				this.promptEl.setAttribute( 'aria-label', touchAction ? `Tap to ${ t.toLowerCase() }` : t );
				this.promptEl.classList.remove( 'is-bump' );
				void this.promptEl.offsetWidth;
				this.promptEl.classList.add( 'is-bump' );

			}

		}

		if ( on !== !! this._pOn ) {

			this._pOn = on;
			this.promptEl.classList.toggle( 'is-on', on );
			if ( on ) this._activity();

		}

	}

	setBoatGauges( g = {} ) {

		const vis = !! g.visible;
		if ( vis !== !! this._boatOn ) {

			this._boatOn = vis;
			this.boatEl.classList.toggle( 'is-on', vis );

		}

		if ( ! vis ) return;

		const spd = Math.abs( Number( g.speedKnots ) || 0 ).toFixed( 1 );
		if ( spd !== this._bSpd ) {

			this._bSpd = spd;
			this.bSpeed.textContent = spd;

		}

		const rpm = clamp( Number( g.rpm ) || 0, 0, 1 );
		const rq = Math.round( rpm * 1000 );
		if ( rq !== this._bRpm ) {

			this._bRpm = rq;
			this.bArc.setAttribute( 'stroke-dasharray', `${ ( rpm * 100 ).toFixed( 2 ) } 100` );
			const a = ( 135 + 270 * rpm ) * Math.PI / 180;
			this.bHead.setAttribute( 'cx', ( 60 + 50 * Math.cos( a ) ).toFixed( 2 ) );
			this.bHead.setAttribute( 'cy', ( 60 + 50 * Math.sin( a ) ).toFixed( 2 ) );
			this.boatEl.classList.toggle( 'is-redline', rpm > 0.86 );
			this.bRpmText.textContent = `rpm ${ Math.round( rpm * 100 ) }%`;

		}

		const thr = clamp( Number( g.throttle ) || 0, - 1, 1 );
		const tq = Math.round( thr * 100 );
		if ( tq !== this._bThr ) {

			this._bThr = tq;
			this.bThrPos.style.transform = `scaleY(${ Math.max( 0, thr ).toFixed( 3 ) })`;
			this.bThrNeg.style.transform = `scaleY(${ Math.max( 0, - thr ).toFixed( 3 ) })`;
			this.bThrText.textContent = tq === 0 ? '0%' : `${ tq > 0 ? '+' : '−' }${ Math.abs( tq ) }%`;
			this.boatEl.classList.toggle( 'is-reverse', tq < 0 );

		}

		const hdg = ( ( ( Number( g.heading ) || 0 ) % 360 ) + 360 ) % 360;
		const hq = Math.round( hdg * 10 );
		if ( hq !== this._bHdg ) {

			this._bHdg = hq;
			this.bCard.setAttribute( 'transform', `rotate(${ ( - hdg ).toFixed( 1 ) } 50 50)` );
			this.bHdgText.textContent = `${ String( Math.round( hdg ) % 360 ).padStart( 3, '0' ) }°`;
			this.bHdgCard.textContent = CARDINALS[ Math.round( hdg / 45 ) % 8 ];

		}

	}

	setDepth( d = {} ) {

		const vis = !! d.visible;
		if ( vis !== !! this._depthOn ) {

			this._depthOn = vis;
			this.depthEl.classList.toggle( 'is-on', vis );
			this._depthDrawn = null;

		}

		if ( ! vis ) return;
		const m = Math.max( 0, Number( d.meters ) || 0 );
		const s = m.toFixed( 1 );
		if ( s !== this._depthTxt ) {

			this._depthTxt = s;
			this.depthNum.textContent = s;

		}

		if ( this._depthDrawn == null || Math.abs( m - this._depthDrawn ) > 0.004 ) {

			this._depthDrawn = m;
			this._drawDepth( m );

		}

	}

	_ctx2d( c ) {

		const w = c.clientWidth, hh = c.clientHeight;
		if ( ! w || ! hh ) return null;
		const dpr = Math.min( 2, window.devicePixelRatio || 1 );
		const W = Math.round( w * dpr ), H = Math.round( hh * dpr );
		if ( c.width !== W || c.height !== H ) {

			c.width = W;
			c.height = H;

		}

		const g = c.getContext( '2d' );
		g.setTransform( dpr, 0, 0, dpr, 0, 0 );
		g.clearRect( 0, 0, w, hh );
		return { g, w, h: hh };

	}

	// Sounding tape: 14 m window centred on the current depth, fading at the ends.
	_drawDepth( m ) {

		const ctx = this._ctx2d( this.depthCanvas );
		if ( ! ctx ) return;
		const { g, w, h: hh } = ctx;
		const span = 14, ppm = hh / span, cy = hh / 2;
		const fade = ( y, p = 1.6 ) => Math.pow( 1 - Math.min( 1, Math.abs( y - cy ) / cy ), p );
		g.font = `500 ${ Math.max( 8, hh / 21 ).toFixed( 1 ) }px "JetBrains Mono", ui-monospace, monospace`;
		g.textAlign = 'right';
		g.textBaseline = 'middle';
		g.lineWidth = 1;

		const d0 = Math.max( 0, Math.floor( m - span / 2 ) ), d1 = Math.ceil( m + span / 2 );
		for ( let d = d0; d <= d1; d += 0.5 ) {

			const y = Math.round( cy + ( d - m ) * ppm ) + 0.5;
			const a = fade( y );
			if ( a <= 0.01 ) continue;
			const whole = d % 1 === 0, major = d % 5 === 0;
			const len = major ? w * 0.42 : whole ? w * 0.22 : w * 0.11;
			g.strokeStyle = `rgba(190, 238, 244, ${ ( major ? 0.9 : whole ? 0.5 : 0.28 ) * a })`;
			g.beginPath();
			g.moveTo( w - len, y );
			g.lineTo( w, y );
			g.stroke();
			if ( major ) {

				g.fillStyle = `rgba(222, 246, 250, ${ 0.85 * a })`;
				g.fillText( String( d ), w - len - 4, y );

			}

		}

		// the surface, drawn as a small swell line
		const ys = cy - m * ppm;
		if ( ys >= - 4 ) {

			g.strokeStyle = `rgba(95, 227, 212, ${ 0.95 * fade( ys, 1.2 ) })`;
			g.lineWidth = 1.5;
			g.beginPath();
			for ( let x = 0; x <= w; x += 2 ) {

				const y = ys + Math.sin( x * 0.45 ) * 1.4;
				if ( x ) g.lineTo( x, y );
				else g.moveTo( x, y );

			}

			g.stroke();

		}

	}

	setStats( s = {} ) {

		const num = ( v ) => ( typeof v === 'number' && isFinite( v ) ? v : NaN );
		let fps = num( s.fps ), frameMs = num( s.frameMs );
		const cpuMs = num( s.cpuMs );
		const gpuMs = num( s.gpuMs );
		if ( ! ( fps > 0 ) && frameMs > 0 ) fps = 1000 / frameMs;
		if ( ! ( frameMs > 0 ) && fps > 0 ) frameMs = 1000 / fps;

		// Average each 100 ms bucket. The gap readout is updated from the same
		// smoothed bucket value as the chart so both show the same measurement.
		const now = performance.now();
		if ( frameMs > 0 ) { this._sparkAcc.gapSum += frameMs; this._sparkAcc.gapCount ++; }
		if ( cpuMs >= 0 ) { this._sparkAcc.cpuSum += cpuMs; this._sparkAcc.cpuCount ++; }
		if ( gpuMs >= 0 ) { this._sparkAcc.gpuSum += gpuMs; this._sparkAcc.gpuCount ++; }
		if ( now - this._sparkT >= 100 && this._sparkAcc.gapCount > 0 ) {

			this._sparkT = now;
			const gapRaw = this._sparkAcc.gapSum / this._sparkAcc.gapCount;
			const recentGaps = [ ...this._spark.slice( - 2 ).map( sample => sample.gapRaw ), gapRaw ];
			const gap = recentGaps.reduce( ( sum, value ) => sum + value, 0 ) / recentGaps.length;
			this._spark.push( {
				gapRaw,
				gap,
				cpu: this._sparkAcc.cpuCount ? this._sparkAcc.cpuSum / this._sparkAcc.cpuCount : null,
				gpu: this._sparkAcc.gpuCount ? this._sparkAcc.gpuSum / this._sparkAcc.gpuCount : null,
			} );
			if ( this._spark.length > 60 ) this._spark.shift();
			this._sparkAcc = { gapSum: 0, gapCount: 0, cpuSum: 0, cpuCount: 0, gpuSum: 0, gpuCount: 0 };
			this.msEl.textContent = `${ gap.toFixed( 1 ) } ms`;
			this._drawSpark();

		}

		if ( now - this._statsT < 250 ) return;
		this._statsT = now;
		if ( fps > 0 ) {

			const f = String( Math.round( fps ) );
			if ( f !== this._fpsTxt ) {

				this._fpsTxt = f;
				this.fpsEl.textContent = f;

			}

			const lvl = fps >= 50 ? 'good' : fps >= 30 ? 'warn' : 'bad';
			if ( lvl !== this._lvl ) {

				this._lvl = lvl;
				this.statsEl.dataset.level = lvl;

			}

		}

		const hasCpu = cpuMs >= 0;
		if ( this.cpuKv.hidden === hasCpu ) this.cpuKv.hidden = ! hasCpu;
		if ( hasCpu ) this.cpuEl.textContent = `${ cpuMs.toFixed( 1 ) } ms`;
		const hasGpu = gpuMs >= 0;
		if ( this.gpuKv.hidden === hasGpu ) this.gpuKv.hidden = ! hasGpu;
		if ( hasGpu ) this.gpuEl.textContent = `${ gpuMs.toFixed( 1 ) } ms`;

	}

	_drawSpark() {

		const ctx = this._ctx2d( this.sparkEl );
		if ( ! ctx ) return;
		const { g, w, h: hh } = ctx;
		const data = this._spark;
		// Keep the same frame-time scale in WebGL and WebGPU. Autoscaling to the
		// worst recent frame makes a consistently slow GPU trace fill the chart,
		// hiding variation and making the two renderers hard to compare.
		const top = 200;
		const Y = ( ms ) => hh - 1.5 - ( Math.min( ms, top ) / top ) * ( hh - 4 );
		const X = ( i ) => w - 2 - ( data.length - 1 - i ) * ( ( w - 4 ) / 59 );

		// 60 fps reference
		g.strokeStyle = 'rgba(200, 230, 240, 0.18)';
		g.lineWidth = 1;
		g.setLineDash( [ 2, 3 ] );
		g.beginPath();
		const yr = Math.round( Y( 1000 / 60 ) ) + 0.5;
		g.moveTo( 0, yr );
		g.lineTo( w, yr );
		const thirtyFpsY = Math.round( Y( 1000 / 30 ) ) + 0.5;
		g.moveTo( 0, thirtyFpsY );
		g.lineTo( w, thirtyFpsY );
		g.stroke();
		g.setLineDash( [] );
		if ( data.length < 2 ) return;
		const smoothed = ( key ) => data.map( ( _, i ) => {

			const values = data.slice( Math.max( 0, i - 2 ), i + 1 )
				.map( sample => sample[ key ] )
				.filter( Number.isFinite );
			return values.length ? values.reduce( ( sum, value ) => sum + value, 0 ) / values.length : null;

		} );
		const gap = smoothed( 'gap' );
		const gapRgb = this._lvl === 'bad' ? '255, 122, 133' : this._lvl === 'warn' ? '255, 184, 107' : '95, 227, 212';
		const trace = ( values ) => {

			g.beginPath();
			let last = - 1;
			values.forEach( ( value, i ) => {

				if ( value === null ) { last = - 1; return; }
				if ( last < 0 ) g.moveTo( X( i ), Y( value ) );
				else g.lineTo( X( i ), Y( value ) );
				last = i;

			} );

		};

		// Keep the frame-gap trace prominent, status-colored, and softly filled as
		// in the WebGL HUD. CPU and GPU remain visible as supporting traces.
		trace( gap );
		g.lineTo( X( data.length - 1 ), hh );
		g.lineTo( X( 0 ), hh );
		g.closePath();
		const gradient = g.createLinearGradient( 0, 0, 0, hh );
		gradient.addColorStop( 0, `rgba(${ gapRgb }, 0.08)` );
		gradient.addColorStop( 1, `rgba(${ gapRgb }, 0)` );
		g.fillStyle = gradient;
		g.fill();
		trace( gap );
		g.strokeStyle = `rgba(${ gapRgb }, 0.98)`;
		g.lineWidth = 1.5;
		g.lineJoin = 'round';
		g.stroke();

		for ( const { key, rgb } of [
			{ key: 'cpu', rgb: '255, 184, 107' },
			{ key: 'gpu', rgb: '176, 156, 255' },
		] ) {

			const traceData = smoothed( key );
			trace( traceData );
			g.strokeStyle = `rgba(${ rgb }, 0.95)`;
			g.globalAlpha = 0.65;
			g.lineWidth = 1;
			g.lineJoin = 'round';
			g.stroke();
			g.globalAlpha = 1;

		}

		const latest = gap.findLastIndex( value => value !== null );
		if ( latest >= 0 ) {

			g.fillStyle = `rgb(${ gapRgb })`;
			g.beginPath();
			g.arc( X( latest ), Y( gap[ latest ] ), 1.8, 0, TAU );
			g.fill();

		}

	}

	// Brief notification. Returns a function that dismisses it early.
	toast( text, ms = 2500 ) {

		text = String( text ?? '' );
		if ( ! text ) return () => {};

		// repeated message: restart its timer instead of stacking duplicates
		const same = this._toasts.find( ( t ) => t.text === text && ! t.leaving );
		if ( same ) {

			clearTimeout( same.timer );
			same.timer = setTimeout( same.dismiss, ms );
			same.bar.style.setProperty( '--life', `${ ms }ms` );
			same.bar.style.animation = 'none';
			void same.bar.offsetWidth;
			same.bar.style.animation = '';
			same.el.classList.remove( 'is-bump' );
			void same.el.offsetWidth;
			same.el.classList.add( 'is-bump' );
			return same.dismiss;

		}

		const el = h( 'div', 'em-toast em-glass', { role: 'status' } );
		const bar = h( 'span', 'em-toast-bar' );
		bar.style.setProperty( '--life', `${ ms }ms` );
		el.append( h( 'span', 'em-toast-dot' ), h( 'span', 'em-toast-text', { text } ), bar );
		this.toastsEl.append( el );
		void el.offsetWidth;
		el.classList.add( 'is-in' );

		const t = { text, el, bar, timer: 0, leaving: false };
		t.dismiss = () => {

			if ( t.leaving ) return;
			t.leaving = true;
			clearTimeout( t.timer );
			el.style.setProperty( '--h', `${ el.offsetHeight }px` );
			el.classList.remove( 'is-in' );
			el.classList.add( 'is-out' );
			const i = this._toasts.indexOf( t );
			if ( i >= 0 ) this._toasts.splice( i, 1 );
			setTimeout( () => el.remove(), 360 );

		};

		t.timer = setTimeout( t.dismiss, ms );
		this._toasts.push( t );
		while ( this._toasts.length > 4 ) this._toasts[ 0 ].dismiss();
		return t.dismiss;

	}

	// ── overlays ────────────────────────────────────────────────────────────

	toggleHelp( force ) {

		const open = force === undefined ? ! this._help : !! force;
		if ( open === this._help ) return open;
		this._help = open;
		const el = this.helpEl;
		clearTimeout( this._helpT );
		if ( open ) {

			this._closeMenu();
			this._hideTip();
			el.hidden = false;
			void el.offsetWidth;
			el.classList.add( 'is-on' );
			if ( ! document.pointerLockElement ) el.querySelector( '.em-help-close' )?.focus( { preventScroll: true } );

		} else {

			el.classList.remove( 'is-on' );
			const a = document.activeElement;
			if ( a && el.contains( a ) ) a.blur();
			this._helpT = setTimeout( () => {

				if ( ! this._help ) el.hidden = true;

			}, 280 );

		}

		this._activity();
		callHook( this.onHelpToggle, open );
		return open;

	}

	get helpOpen() {

		return this._help;

	}

	setPhotoMode( on ) {

		on = !! on;
		if ( on === this._photo ) return;
		this._photo = on;
		this.root.classList.toggle( 'is-photo', on );
		if ( on ) {

			this.toggleHelp( false );
			this._closeMenu();
			this._hideTip();
			const a = document.activeElement;
			if ( a && this.root.contains( a ) ) a.blur();
			this._pokePhotoHint();

		} else {

			clearTimeout( this._photoT );
			this.photoHint.classList.remove( 'is-on' );
			this._activity();

		}

		this._overUI = false;
		callHook( this.onPhotoMode, on );

	}

	get photoMode() {

		return this._photo;

	}

	// The photo-mode hint shows briefly, then gets out of the shot.
	_pokePhotoHint() {

		if ( ! this._photo ) return;
		this.photoHint.classList.add( 'is-on' );
		clearTimeout( this._photoT );
		this._photoT = setTimeout( () => this.photoHint.classList.remove( 'is-on' ), 2400 );

	}

	// Resolves on the first click (or Enter / Space). onStart runs inside that
	// user gesture, so it may call requestPointerLock().
	showStartOverlay( onStart ) {

		if ( this._startPromise ) return this._startPromise;
		const el = this.startEl;
		this._start = true;
		this._startDismissed = false;
		this.root.classList.add( 'is-starting' );
		el.hidden = false;
		void el.offsetWidth;
		el.classList.add( 'is-on' );

		this._startPromise = new Promise( ( resolve ) => {

			const go = ( e ) => {

				if ( e.type === 'click' && e.target.closest?.( 'button, input, form, a' ) && ! e.target.closest( '.em-start-cta' ) ) return;
				if ( e.type === 'keydown' && e.target.closest?.( 'button, input, form, a' ) && ! e.target.closest( '.em-start-cta' ) ) return;

				if ( e.type === 'keydown' ) {

					if ( e.key !== 'Enter' && e.code !== 'Space' ) return;
					e.preventDefault();
					e.stopPropagation();

				}

				el.removeEventListener( 'click', go );
				window.removeEventListener( 'keydown', go, true );
				this._start = false;
				this._startDismissed = true;
				this._startPromise = null;
				this.root.classList.remove( 'is-starting' );
				el.classList.remove( 'is-on' );
				const a = document.activeElement;
				if ( a && el.contains( a ) ) a.blur();
				setTimeout( () => {

					if ( ! this._start ) el.hidden = true;

				}, 700 );
				this._overUI = false;
				this._activity();
				callHook( onStart );
				resolve();

			};

			el.addEventListener( 'click', go );
			window.addEventListener( 'keydown', go, true );

		} );

		return this._startPromise;

	}

	// ── loader (static markup in index.html) ────────────────────────────────
	//
	// setLoading( p, status, until ): a stage starts at progress p (0..1). While it runs the bar creeps
	// towards `until` (default p + 0.05) without reaching it, so a long stage never looks frozen while
	// scripts run. setLoadingDetail( done, total ): sub-progress of the current stage (e.g. pipelines
	// compiled / total), mapped between p and `until`. setLoadingError( message ).

	setLoadingPresentation( title, experience ) {
		this.worldExperience = experience || null;
		this._updateWorldGuide();

		const L = document.getElementById( 'loader' );
		if ( ! L ) return;
		if ( ! experience ) {
			L.classList.add( 'loader-world-pending' );
			return;
		}
		L.classList.remove( 'loader-world-pending' );
		const setText = ( selector, value ) => { const element = L.querySelector( selector ); if ( element ) element.textContent = value; };
		setText( '.loader-kicker', title || 'ThruHold' );
		setText( '.loader-title', experience.genre );
		setText( '.loader-tagline', experience.tagline );
		setText( '.loader-note', experience.loadingNote );
		const logo = experience.theme?.logo;
		const picture = L.querySelector( '.loader-picture' );
		const art = L.querySelector( '.loader-art' );
		if ( picture && art ) {
			picture.hidden = !! experience.theme && ! logo;
			if ( logo ) { art.src = logo.src; art.alt = logo.alt; }
		}
		const colorVariables = {
			background: '--world-loader-background', surface: '--world-loader-surface', accent: '--world-loader-accent',
			text: '--world-loader-text', muted: '--world-loader-muted', button: '--world-loader-button',
			buttonText: '--world-loader-button-text', border: '--world-loader-border',
		};
		for ( const [ key, property ] of Object.entries( colorVariables ) ) {
			const color = experience.theme?.colors?.[ key ];
			if ( color ) L.style.setProperty( property, color );
			else L.style.removeProperty( property );
		}
		L.setAttribute( 'aria-label', `Loading ${ title || 'ThruHold' }` );
		document.title = `${ title || 'ThruHold' } — ElseMesh`;
		const list = L.querySelector( '.loader-tip-list' );
		if ( list ) list.replaceChildren( ...experience.tips.map( ( tip, index ) => {
			const item = document.createElement( 'p' );
			item.className = 'loader-tip';
			item.textContent = tip;
			item.style.animationDuration = `${ experience.tips.length * 6 }s`;
			item.style.animationDelay = `${ - 0.8 - index * 6 }s`;
			return item;
		} ) );

	}

	setLoading( progress01, status, until ) {

		const L = document.getElementById( 'loader' );
		if ( ! L ) return;
		const ld = this._loaderState();
		if ( typeof progress01 === 'number' && isFinite( progress01 ) ) {

			const p = clamp( progress01, 0, 1 );
			ld.from = Math.max( p, ld.shown );
			ld.until = clamp( typeof until === 'number' ? until : p + 0.05, ld.from, p >= 1 ? 1 : 0.995 );
			ld.stageT = performance.now();
			ld.tau = typeof until === 'number' ? 40000 : 6000;
			ld.detail = - 1;
			ld.detailDone = null;
			ld.detailTotal = null;
			ld.lastProgressAt = performance.now();
			ld.progressHistory.push( { atMs: Math.round( ld.lastProgressAt - ld.t0 ), kind: 'stage', progress: Math.round( p * 1000 ) / 1000, until: Math.round( ld.until * 1000 ) / 1000 } );
			if ( ld.progressHistory.length > 48 ) ld.progressHistory.shift();
			if ( p >= 1 ) ld.shown = 1;

		}

		if ( status != null ) {

			ld.status = String( status );
			if ( ld.statusEl ) ld.statusEl.textContent = ld.status;
			L.classList.toggle( 'is-compiling', /shader/i.test( ld.status ) );

		}

		this._loaderPaint();

	}

	setLoadingDetail( done, total, status = null ) {

		const ld = this._loaderState();
		if ( ! ( total > 0 ) ) return;
		ld.detail = clamp( done / total, 0, 1 );
		ld.detailDone = done;
		ld.detailTotal = total;
		ld.lastProgressAt = performance.now();
		ld.progressHistory.push( { atMs: Math.round( ld.lastProgressAt - ld.t0 ), kind: 'detail', done, total } );
		if ( ld.progressHistory.length > 48 ) ld.progressHistory.shift();
		if ( status != null ) ld.status = String( status );
		if ( ld.statusEl ) ld.statusEl.textContent = `${ ld.status.replace( /…$/, '' ) } · ${ done } / ${ total }`;
		this._loaderPaint();

	}

	requestLocalNetworkAccess( attempt ) {

		const panel = document.querySelector( '#loader .loader-connection-help' );
		if ( typeof attempt !== 'function' ) return Promise.resolve( null );
		if ( ! panel ) return Promise.resolve().then( () => attempt() );
		panel.replaceChildren();
		panel.hidden = false;
		panel.classList.add( 'is-network-permission-prompt' );
		panel.setAttribute( 'role', 'dialog' );
		panel.setAttribute( 'aria-modal', 'true' );
		const heading = document.createElement( 'h2' );
		heading.id = 'loader-local-network-title';
		heading.textContent = 'Try ZeroTier first';
		panel.setAttribute( 'aria-labelledby', heading.id );
		const explanation = document.createElement( 'p' );
		explanation.textContent = 'Your browser may ask whether elsemesh.org can access your local network. Allowing it lets ElseMesh verify this world’s signed provider record over its ZeroTier address before sending the invite credential. If that route cannot connect, ElseMesh will try the available public gateway, WebRTC, and resolver routes.';
		const tryButton = document.createElement( 'button' );
		tryButton.type = 'button';
		tryButton.textContent = 'Try ZeroTier route';
		panel.append( heading, explanation, tryButton );

		return new Promise( ( resolve, reject ) => {
			const attemptController = new AbortController();
			let attemptStarted = false, settled = false;
			const keyboard = event => {
				if ( event.key === 'Tab' ) {
					event.preventDefault();
					tryButton.focus();
				}
			};
			panel.addEventListener( 'keydown', keyboard );
			const reset = () => {
				panel.removeEventListener( 'keydown', keyboard );
				panel.hidden = true;
				panel.classList.remove( 'is-network-permission-prompt' );
				panel.setAttribute( 'role', 'region' );
				panel.removeAttribute( 'aria-modal' );
				panel.removeAttribute( 'aria-labelledby' );
				panel.replaceChildren();
			};
			const finish = ( value ) => {
				if ( settled ) return;
				settled = true;
				if ( value === null && attemptStarted ) attemptController.abort( new DOMException( 'ZeroTier route attempt cancelled', 'AbortError' ) );
				reset();
				resolve( value );
			};
			const fail = error => {
				if ( settled ) return;
				settled = true;
				reset();
				reject( error );
			};
			tryButton.addEventListener( 'click', () => {
				tryButton.disabled = true;
				attemptStarted = true;
				tryButton.textContent = 'Waiting for browser permission…';
				let result;
				try { result = attempt( attemptController.signal ); }
				catch ( error ) {
					fail( error );
					return;
				}
				Promise.resolve( result ).then( finish, fail );
			}, { once: true } );
			tryButton.focus();
		} );

	}

	setLoadingError( message, connectionHelp = null ) {

		const L = document.getElementById( 'loader' );
		if ( ! L ) return;
		const ld = this._loaderState();
		L.classList.add( 'em-error' );
		L.classList.remove( 'is-compiling' );
		ld.status = String( message );
		if ( ld.statusEl ) ld.statusEl.textContent = ld.status;
		ld.stopped = true;
		const panel = L.querySelector( '.loader-connection-help' );
		if ( panel ) {
			panel.replaceChildren();
			panel.classList.remove( 'is-network-permission-prompt' );
			panel.setAttribute( 'role', 'region' );
			panel.removeAttribute( 'aria-modal' );
			panel.removeAttribute( 'aria-labelledby' );
			panel.hidden = true;
			const networkId = connectionHelp?.zeroTierNetworkId;
			if ( /^[0-9a-f]{16}$/.test( networkId || '' ) ) {
				const heading = document.createElement( 'h2' );
				heading.textContent = connectionHelp.localNetworkAccessState === 'denied' ? 'Local network access is blocked' : connectionHelp.localNetworkAccessState === 'unavailable' ? 'The private route could not be reached' : connectionHelp.reason === 'WEBRTC_UNSUPPORTED' ? 'This browser cannot connect to the world' : connectionHelp.reason === 'PUBLIC_PATH_UNAVAILABLE' ? 'Could not connect over this world’s public route' : 'Could not establish a direct connection';
				const explanation = document.createElement( 'p' );
				explanation.textContent = connectionHelp.localNetworkAccessState === 'denied'
					? 'The browser blocked ElseMesh from reaching this world’s private address. Allow local network access for elsemesh.org in the browser’s site settings. On Android, also enable Chrome’s Local network permission in Android settings. Then reopen the invite, or use a network that permits direct UDP or the public route.'
					: connectionHelp.localNetworkAccessState === 'unavailable'
						? 'The browser or network could not complete its permission-checked request to the private ZeroTier address. Allow local network access for elsemesh.org in site settings. On Android, also enable Chrome’s Local network permission in Android settings. Then retry, try a current Chromium browser, or use the public route.'
					: connectionHelp.reason === 'DIRECT_DATA_CHANNEL_REQUIRED'
						? 'This signed world gateway carries connection setup only, so ElseMesh will not send asset bytes through it. The asset needs a direct WebRTC path or a working CDN. Try a network that permits direct UDP, or join the shared ElseMesh ZeroTier network.'
					: connectionHelp.reason === 'WEBRTC_UNSUPPORTED'
					? 'This connection requires WebRTC, which this browser does not provide. Try a current version of Chrome, Firefox, or Edge.'
					: connectionHelp.reason === 'PUBLIC_PATH_UNAVAILABLE'
						? 'The browser could not reach this world over its public route. The host may be offline, or the route may be blocked. The resolver also advertised a private ZeroTier gateway; joining ElseMesh’s shared network may provide another path.'
						: 'The direct UDP connection to the world could not be established. This can result from the browser network, firewall, NAT, or host configuration. Joining ElseMesh’s shared ZeroTier network may provide another path; networks that allow direct UDP do not need ZeroTier, and the same shared network works across participating worlds.';
				const idRow = document.createElement( 'div' );
				idRow.className = 'loader-connection-id';
				const idLabel = document.createElement( 'span' );
				idLabel.textContent = 'Network ID';
				const idCode = document.createElement( 'code' );
				idCode.textContent = networkId;
				const copyButton = document.createElement( 'button' );
				copyButton.type = 'button';
				copyButton.textContent = 'Copy ID';
				copyButton.addEventListener( 'click', async () => {
					try {
						await navigator.clipboard.writeText( networkId );
						copyButton.textContent = 'Copied';
					} catch {
						copyButton.textContent = 'Select ID to copy';
					}
				} );
				idRow.append( idLabel, idCode, copyButton );

				const steps = document.createElement( 'ol' );
				const linux = document.createElement( 'li' );
				linux.textContent = 'Linux: install ZeroTier One, then run sudo zerotier-cli join ';
				const linuxCode = document.createElement( 'code' );
				linuxCode.textContent = networkId;
				linux.append( linuxCode );
				const windows = document.createElement( 'li' );
				windows.textContent = 'Windows: install ZeroTier One, open its tray menu, choose “Join New Network”, and paste the ID.';
				const android = document.createElement( 'li' );
				android.textContent = 'Android: install the ZeroTier app, add a network using this ID, and approve its VPN prompt.';
				steps.append( linux, windows, android );

				const approval = document.createElement( 'p' );
				approval.textContent = 'The ElseMesh ZeroTier network administrator may need to authorize your device. This is the shared ElseMesh network, so you only need to join it once. If the browser asks to access the local network, allow it. Then return here and retry.';
				const links = document.createElement( 'p' );
				links.className = 'loader-connection-links';
				const desktopLink = document.createElement( 'a' );
				desktopLink.href = 'https://docs.zerotier.com/start/';
				desktopLink.target = '_blank';
				desktopLink.rel = 'noopener noreferrer';
				desktopLink.textContent = 'Linux and Windows setup';
				const androidLink = document.createElement( 'a' );
				androidLink.href = 'https://docs.zerotier.com/faq/android-install/';
				androidLink.target = '_blank';
				androidLink.rel = 'noopener noreferrer';
				androidLink.textContent = 'Android app';
				links.append( desktopLink, document.createTextNode( ' · ' ), androidLink );

				const retry = document.createElement( 'button' );
				retry.type = 'button';
				retry.className = 'loader-connection-retry';
				retry.textContent = 'Retry connection';
				retry.addEventListener( 'click', () => this.connectionRetryHandler ? this.connectionRetryHandler() : globalThis.location?.reload() );
				const report = this.connectionDiagnosticsProvider ? document.createElement( 'button' ) : null;
				if ( report ) {
					report.type = 'button';
					report.className = 'loader-connection-report';
					report.textContent = 'Download connection report';
					report.addEventListener( 'click', () => this.#downloadConnectionDiagnostics() );
				}
				panel.append( heading, explanation, idRow, steps, approval, links, ...( report ? [ report ] : [] ), retry );
				panel.hidden = false;
			}
		}

	}

	_loaderState() {

		if ( this._ld ) return this._ld;
		const L = document.getElementById( 'loader' );
		const q = ( sel ) => L && L.querySelector( sel );
		const ld = this._ld = {
			from: 0, until: 0.05, shown: 0, stageT: performance.now(), tau: 6000, detail: - 1, detailDone: null, detailTotal: null, status: '',
			t0: performance.now(), stopped: false,
			lastProgressAt: performance.now(), lastFrameAt: null, maxVisibleFrameGapMs: 0,
			longTaskCount: 0, longTaskMaxMs: 0, progressHistory: [],
			fill: q( '.loader-fill' ), pct: q( '.loader-pct' ), time: q( '.loader-time' ), statusEl: q( '.loader-status' ),
		};
		if ( typeof PerformanceObserver === 'function' ) {
			try {
				const observer = new PerformanceObserver( list => {
					for ( const entry of list.getEntries() ) {
						ld.longTaskCount ++;
						ld.longTaskMaxMs = Math.max( ld.longTaskMaxMs, Math.round( entry.duration ) );
					}
				} );
				observer.observe( { type: 'longtask', buffered: true } );
				ld.longTaskObserver = observer;
			} catch { /* Long Task Timing is optional and not exposed by every browser. */ }
		}
		// eased bar + elapsed clock while scripts run (the CSS glint and tips keep moving when they don't)
		const tick = () => {

			if ( ld.stopped ) return;
			const now = performance.now();
			if ( ld.lastFrameAt !== null && document.visibilityState === 'visible' ) ld.maxVisibleFrameGapMs = Math.max( ld.maxVisibleFrameGapMs, Math.round( now - ld.lastFrameAt ) );
			ld.lastFrameAt = now;
			this._loaderPaint();
			ld.raf = requestAnimationFrame( tick );

		};

		ld.raf = requestAnimationFrame( tick );
		return ld;

	}

	_loaderPaint() {

		const ld = this._ld;
		if ( ! ld ) return;
		const now = performance.now();
		const goal = ld.detail >= 0
			? ld.from + ( ld.until - ld.from ) * ld.detail
			: ld.from + ( ld.until - ld.from ) * ( 1 - Math.exp( - ( now - ld.stageT ) / ld.tau ) );
		const dt = Math.min( 0.1, ( now - ( ld.lastT || now ) ) / 1000 );
		ld.lastT = now;
		// ease toward the goal; a jump after a blocked stretch settles in ~0.3 s instead of snapping
		ld.shown += ( Math.max( goal, ld.shown ) - ld.shown ) * ( dt > 0 ? 1 - Math.exp( - dt * 9 ) : 0 );
		if ( ld.fill ) ld.fill.style.transform = `scaleX(${ Math.max( 0.02, ld.shown ).toFixed( 4 ) })`;
		if ( ld.pct ) ld.pct.textContent = Math.floor( ld.shown * 100 ) + '%';
		if ( ld.time ) {

			const s = Math.floor( ( now - ld.t0 ) / 1000 );
			ld.time.textContent = Math.floor( s / 60 ) + ':' + String( s % 60 ).padStart( 2, '0' );

		}

	}

	// Fades the loader out; the returned promise resolves once it is gone.
	async hideLoader() {

		const L = document.getElementById( 'loader' );
		if ( ! L ) return Promise.resolve();
		if ( this._loaderGone ) return this._loaderGone;
		this.setLoading( 1, 'Ready' );
		// Let the completed percentage reach a rendered frame before hiding the
		// loading screen. Otherwise long hosted-world preparation can appear to
		// jump from its last slowly advancing stage (for example 17%) straight
		// into the world without ever painting the final 100% state.
		await new Promise( resolve => requestAnimationFrame( () => setTimeout( resolve, 300 ) ) );
		L.classList.remove( 'is-compiling' );
		L.classList.add( 'em-hidden' );
		this._loaderGone = new Promise( ( resolve ) => setTimeout( () => {

			if ( this._ld ) {

				this._ld.stopped = true;
				cancelAnimationFrame( this._ld.raf );

			}

			L.style.display = 'none';
			resolve();

		}, 920 ) );
		return this._loaderGone;

	}

	// ── state ───────────────────────────────────────────────────────────────

	// True while the cursor is over the panel, rail, menus or a modal overlay,
	// or while a UI control is being dragged. Use it to skip pointer-lock clicks.
	get isPointerOverUI() {

		if ( this._drag > 0 || this._start || this._help ) return true;
		if ( document.pointerLockElement ) return false;
		return this._overUI;

	}

	dispose() {

		clearInterval( this._timer );
		this._ac.abort();
		for ( const t of this._toasts ) clearTimeout( t.timer );
		this._closeMenu();
		this.root.remove();
		this._controls.clear();
		this.tabs.clear();

	}

	// ── demo ────────────────────────────────────────────────────────────────

	// Fills every tab with sample controls of every type and animates the HUD,
	// so the look can be reviewed without the simulation. Returns stop().
	static demo( ui ) {

		const colorLike = ( hex ) => ( {
			r: 0, g: 0, b: 0,
			setHex( v ) {

				this.r = ( ( v >> 16 ) & 255 ) / 255;
				this.g = ( ( v >> 8 ) & 255 ) / 255;
				this.b = ( v & 255 ) / 255;
				return this;

			},
			getHexString() {

				return [ this.r, this.g, this.b ].map( ( x ) => Math.round( x * 255 ).toString( 16 ).padStart( 2, '0' ) ).join( '' );

			},
		} ).setHex( hex );

		const s = {
			windSpeed: 8, windDir: 210, choppiness: 1.1, swell: 0.35, fetch: 240,
			deepColor: '#04283a', scatter: colorLike( 0x2fa39b ), turbidity: 0.18, clarity: 22,
			foam: true, foamAmount: 0.45, foamDecay: 0.92, whitecaps: 0.4,
			shoreFoam: true, shoreBreak: 1.2, wetSand: 0.7, sand: '#d9c29a', caustics: 0.8, causticScale: 1.4,
			time: 17.4, timeScale: 60, advance: false, clouds: 0.35, fog: 0.0012, exposure: 0,
			camMode: 'third', fov: 62, lens: 'standard', sensitivity: 1, smoothing: 0.18, invertY: false,
			bloom: true, bloomStrength: 0.55, godRays: true, grade: 'filmic', vignette: 0.25, grain: 0.1, dof: false, focus: 12, lensDirt: false,
			quality: 'high', renderScale: 1, fftSize: 256, shadows: true, shadowRes: 2048,
		};
		const live = { fps: 60, frameMs: 16.7, gpuMs: 7.4 };
		const SEA = {
			Calm: { windSpeed: 2.5, choppiness: 0.6, swell: 0.12, foamAmount: 0.08, whitecaps: 0 },
			Breezy: { windSpeed: 8, choppiness: 1.1, swell: 0.35, foamAmount: 0.45, whitecaps: 0.4 },
			Choppy: { windSpeed: 14, choppiness: 1.5, swell: 0.55, foamAmount: 0.7, whitecaps: 0.75 },
			Storm: { windSpeed: 26, choppiness: 1.9, swell: 0.9, foamAmount: 1, whitecaps: 1 },
		};
		const log = ( name ) => ( v ) => console.debug( `[UI demo] ${ name }`, v );

		// Ocean
		const ocean = ui.addTab( 'ocean', 'Ocean', 'ocean' );
		const sea = ocean.addFolder( 'Sea state', { icon: 'wind' } );
		sea.addPresets( {
			label: 'Conditions', active: 'Breezy',
			presets: Object.keys( SEA ).map( ( k ) => ( { label: k, icon: k.toLowerCase(), apply: () => Object.assign( s, SEA[ k ] ) } ) ),
		} );
		sea.addSlider( { label: 'Wind speed', object: s, key: 'windSpeed', min: 0, max: 30, step: 0.1, unit: 'm/s', tooltip: 'Wind 10 m above the sea. Drives wave height and whitecaps.', onChange: log( 'windSpeed' ) } );
		sea.addSlider( { label: 'Wind direction', object: s, key: 'windDir', min: 0, max: 360, step: 1, unit: '°' } );
		sea.addSlider( { label: 'Choppiness', object: s, key: 'choppiness', min: 0, max: 2, step: 0.01 } );
		sea.addSlider( { label: 'Swell', object: s, key: 'swell', min: 0, max: 1, step: 0.01 } );
		sea.addSlider( { label: 'Fetch', object: s, key: 'fetch', min: 1, max: 2000, log: true, unit: 'km', tooltip: 'Distance the wind has blown over open water.' } );
		const water = ocean.addFolder( 'Water', { icon: 'droplet' } );
		water.addColor( { label: 'Deep color', object: s, key: 'deepColor', onChange: log( 'deepColor' ) } );
		water.addColor( { label: 'Scattering', object: s, key: 'scatter' } );
		water.addSlider( { label: 'Turbidity', object: s, key: 'turbidity', min: 0, max: 1, step: 0.01 } );
		water.addSlider( { label: 'Visibility', object: s, key: 'clarity', min: 1, max: 60, step: 0.5, unit: 'm' } );
		const foam = ocean.addFolder( 'Foam', { icon: 'foam', open: false } );
		const foamCtl = [];
		foam.addToggle( { label: 'Foam', object: s, key: 'foam', onChange: ( v ) => foamCtl.forEach( ( c ) => c.setEnabled( v ) ) } );
		foamCtl.push( foam.addSlider( { label: 'Coverage', object: s, key: 'foamAmount', min: 0, max: 1, step: 0.01 } ) );
		foamCtl.push( foam.addSlider( { label: 'Persistence', object: s, key: 'foamDecay', min: 0.5, max: 0.999, step: 0.001 } ) );
		const caps = foam.addFolder( 'Whitecaps', { open: false } );
		foamCtl.push( caps.addSlider( { label: 'Amount', object: s, key: 'whitecaps', min: 0, max: 1, step: 0.01 } ) );

		// Shore
		const shore = ui.addTab( 'shore', 'Shore', 'shore' );
		const surf = shore.addFolder( 'Surf', { icon: 'wave' } );
		surf.addToggle( { label: 'Shore foam', object: s, key: 'shoreFoam' } );
		surf.addSlider( { label: 'Breaking waves', object: s, key: 'shoreBreak', min: 0, max: 2, step: 0.05 } );
		const beach = shore.addFolder( 'Beach', { icon: 'palm' } );
		beach.addColor( { label: 'Sand', object: s, key: 'sand' } );
		beach.addSlider( { label: 'Wet sand', object: s, key: 'wetSand', min: 0, max: 1, step: 0.01 } );
		const light = shore.addFolder( 'Caustics', { icon: 'sun', open: false } );
		light.addSlider( { label: 'Intensity', object: s, key: 'caustics', min: 0, max: 2, step: 0.01 } );
		light.addSlider( { label: 'Scale', object: s, key: 'causticScale', min: 0.25, max: 4, log: true } );

		// Sky
		const sky = ui.addTab( 'sky', 'Sky', 'sky' );
		const sun = sky.addFolder( 'Sun', { icon: 'clock' } );
		sun.addTimeOfDay( { object: s, key: 'time', onChange: log( 'time' ) } );
		let scale = null;
		sun.addToggle( { label: 'Advance time', object: s, key: 'advance', onChange: ( v ) => scale.setVisible( v ) } );
		scale = sun.addSlider( { label: 'Time scale', object: s, key: 'timeScale', min: 1, max: 3600, log: true, unit: '×' } ).setVisible( false );
		const atmo = sky.addFolder( 'Atmosphere', { icon: 'cloud' } );
		atmo.addSlider( { label: 'Cloud cover', object: s, key: 'clouds', min: 0, max: 1, step: 0.01, format: ( v ) => `${ Math.round( v * 100 ) }%` } );
		atmo.addSlider( { label: 'Fog density', object: s, key: 'fog', min: 0.0001, max: 0.02, log: true } );
		atmo.addSlider( { label: 'Exposure', object: s, key: 'exposure', min: - 3, max: 3, step: 0.1, unit: 'EV' } );

		// Camera
		const cam = ui.addTab( 'camera', 'Camera', 'camera' );
		const view = cam.addFolder( 'View', { icon: 'camera' } );
		view.addSelect( { label: 'Boat camera', object: s, key: 'camMode', options: [ { label: '1st person', value: 'first' }, { label: '3rd person', value: 'third' }, { label: 'Free', value: 'free' } ] } );
		view.addSlider( { label: 'Field of view', object: s, key: 'fov', min: 30, max: 110, step: 1, unit: '°' } );
		view.addSelect( { label: 'Lens', object: s, key: 'lens', options: { 'Ultra wide 14 mm': 'uw', 'Wide 24 mm': 'wide', 'Standard 35 mm': 'standard', 'Portrait 85 mm': 'portrait', 'Telephoto 200 mm': 'tele' } } );
		const mouse = cam.addFolder( 'Mouse', { icon: 'mouse' } );
		mouse.addSlider( { label: 'Sensitivity', object: s, key: 'sensitivity', min: 0.1, max: 4, log: true, unit: '×' } );
		mouse.addSlider( { label: 'Smoothing', object: s, key: 'smoothing', min: 0, max: 0.5, step: 0.01, unit: 's' } );
		mouse.addToggle( { label: 'Invert vertical look', object: s, key: 'invertY' } );

		// Effects
		const fx = ui.addTab( 'effects', 'Effects', 'effects' );
		const post = fx.addFolder( 'Post-processing', { icon: 'sparkles' } );
		post.addToggle( { label: 'Bloom', object: s, key: 'bloom' } );
		post.addSlider( { label: 'Bloom strength', object: s, key: 'bloomStrength', min: 0, max: 2, step: 0.01 } );
		post.addToggle( { label: 'Sun shafts', object: s, key: 'godRays' } );
		post.addSelect( { label: 'Color grade', object: s, key: 'grade', options: { Neutral: 'neutral', Filmic: 'filmic', 'Golden hour': 'golden', Overcast: 'overcast', Tropical: 'tropical', Noir: 'noir' } } );
		post.addSlider( { label: 'Vignette', object: s, key: 'vignette', min: 0, max: 1, step: 0.01 } );
		post.addSlider( { label: 'Film grain', object: s, key: 'grain', min: 0, max: 0.5, step: 0.01 } );
		const lens = fx.addFolder( 'Lens', { icon: 'viewfinder', open: false } );
		lens.addToggle( { label: 'Depth of field', object: s, key: 'dof' } );
		lens.addSlider( { label: 'Focus distance', object: s, key: 'focus', min: 0.5, max: 500, log: true, unit: 'm' } );
		lens.addToggle( { label: 'Lens dirt', object: s, key: 'lensDirt' } );

		// Performance
		const perf = ui.addTab( 'performance', 'Performance', 'performance' );
		const stats = perf.addFolder( 'Live', { icon: 'gauge' } );
		stats.addInfo( { label: 'Frame rate', get: () => `${ live.fps.toFixed( 0 ) } fps` } );
		stats.addInfo( { label: 'Frame time', get: () => `${ live.frameMs.toFixed( 2 ) } ms` } );
		stats.addInfo( { label: 'GPU time', get: () => `${ live.gpuMs.toFixed( 2 ) } ms` } );
		stats.addInfo( { label: 'Significant wave height', get: () => `${ ( 0.0246 * s.windSpeed * s.windSpeed ).toFixed( 2 ) } m` } );
		stats.addInfo( { label: 'Render size', get: () => `${ Math.round( window.innerWidth * s.renderScale ) } × ${ Math.round( window.innerHeight * s.renderScale ) }` } );
		const quality = perf.addFolder( 'Quality', { icon: 'layers' } );
		quality.addSelect( { label: 'Preset', object: s, key: 'quality', options: { Low: 'low', Medium: 'medium', High: 'high', Ultra: 'ultra' } } );
		quality.addSlider( { label: 'Render scale', object: s, key: 'renderScale', min: 0.5, max: 2, step: 0.05, format: ( v ) => `${ Math.round( v * 100 ) }%` } );
		quality.addSelect( { label: 'Wave resolution', object: s, key: 'fftSize', options: [ 64, 128, 256, 512, 1024 ] } );
		let shadowRes = null;
		quality.addToggle( { label: 'Shadows', object: s, key: 'shadows', onChange: ( v ) => shadowRes.setEnabled( v ) } );
		shadowRes = quality.addSelect( { label: 'Shadow map', object: s, key: 'shadowRes', options: [ 1024, 2048, 4096 ] } );
		quality.addButton( { label: 'Apply recommended', icon: 'check', variant: 'primary', onClick: () => {

			Object.assign( s, { quality: 'high', renderScale: 1, fftSize: 256, shadows: true, shadowRes: 2048 } );
			shadowRes.setEnabled( true );
			ui.refresh();
			ui.toast( 'Recommended settings applied' );

		} } );
		quality.addButton( { label: 'Log settings to console', icon: 'info', onClick: () => console.table( s ) } );
		quality.addButton( { label: 'Reset all settings', icon: 'reset', variant: 'ghost', onClick: () => {

			ui.resetAll();
			ui.toast( 'All settings reset' );

		} } );

		// HUD: cycle through traversal modes so every contextual element shows up
		const MODES = [
			[ 'Boat · 3rd person', 'E', 'Leave boat' ],
			[ 'Boat · 1st person', 'V', 'Third-person camera' ],
			[ 'Walking', null, null ],
			[ 'Swimming', 'Space', 'Swim up' ],
			[ 'Diving', null, null ],
			[ 'Free camera', 'F', 'Leave free camera' ],
		];
		let mode = 0, next = 8, raf = 0;
		ui.setMode( MODES[ 0 ][ 0 ] );
		ui.setPrompt( MODES[ 0 ][ 1 ], MODES[ 0 ][ 2 ] );
		const t0 = performance.now();
		const loop = ( now ) => {

			// rAF timestamps can precede t0 by a frame
			const t = Math.max( 0, ( now - t0 ) / 1000 );
			if ( t >= next ) {

				mode = ( mode + 1 ) % MODES.length;
				next = t + 8;
				ui.setMode( MODES[ mode ][ 0 ] );
				ui.setPrompt( MODES[ mode ][ 1 ], MODES[ mode ][ 2 ] );

			}

			live.fps = 60 - Math.abs( Math.sin( t * 0.7 ) ) * 4 - ( Math.random() < 0.015 ? 22 : 0 );
			live.frameMs = 1000 / live.fps;
			live.gpuMs = live.frameMs * ( 0.55 + Math.sin( t * 0.3 ) * 0.05 );
			ui.setStats( live );

			const boat = MODES[ mode ][ 0 ].startsWith( 'Boat' );
			const thr = clamp( Math.sin( t * 0.35 ) * 0.65 + 0.35, - 1, 1 );
			ui.setBoatGauges( { visible: boat, speedKnots: Math.max( 0, thr ) * 26, rpm: clamp( 0.1 + Math.abs( thr ) * 0.9, 0, 1 ), throttle: thr, heading: ( 200 + t * 9 ) % 360 } );
			ui.setDepth( { visible: MODES[ mode ][ 0 ] === 'Diving', meters: 7 + Math.sin( t * 0.45 ) * 5 } );
			raf = requestAnimationFrame( loop );

		};

		raf = requestAnimationFrame( loop );
		ui.togglePanel( true );
		ui.toast( 'UI demo: every control is filled with sample data' );
		setTimeout( () => ui.toast( 'Press H to hide the panel, F1 for controls', 4000 ), 1200 );

		return () => {

			cancelAnimationFrame( raf );
			ui.setBoatGauges( { visible: false } );
			ui.setDepth( { visible: false } );
			ui.setPrompt( null );

		};

	}

}
