import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

const pages = [
	{
		file: 'index.html',
		references: [ '/legacy-compat.js', '/app-shell.css', '/src/ui/ui.css', '/src/main.js' ],
	},
	{
		file: 'public/gpu-diagnostic/index.html',
		references: [ '/gpu-diagnostic/check.css', '/gpu-diagnostic/check.js' ],
	},
];

for ( const page of pages ) {
	const html = await readFile( page.file, 'utf8' );
	assert.doesNotMatch( html, /<script\b(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?<\/script\s*>/i, `${page.file} must not contain inline scripts` );
	assert.doesNotMatch( html, /<style\b[^>]*>[\s\S]*?<\/style\s*>/i, `${page.file} must not contain inline style blocks` );
	for ( const reference of page.references ) {
		const file = reference.startsWith( '/src/' ) ? reference.slice( 1 ) : `public${reference}`;
		await access( file );
		assert.ok( html.includes( reference ), `${page.file} must load ${reference}` );
	}
}

console.log( 'website CSP entry pages use same-origin external scripts and styles' );
