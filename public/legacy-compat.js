// Chromium 92 on Raspberry Pi lacks Object.hasOwn. Install it before the
// module graph evaluates validators that use it.
if ( ! Object.hasOwn ) Object.hasOwn = ( object, property ) => Object.prototype.hasOwnProperty.call( object, property );
