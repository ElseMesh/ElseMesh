#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const DEFAULT_PORT = 45467;
const assetPathPattern = /^\/sha256\/([a-f0-9]{64})$/;

export function parseWorldCDNAssetServerOptions( argv ) {
	const options = {};
	for ( let index = 0; index < argv.length; index ++ ) {
		const argument = argv[ index ];
		if ( ! [ '--root', '--origin', '--port' ].includes( argument ) || ! argv[ index + 1 ] || argv[ index + 1 ].startsWith( '--' ) ) throw new Error( `Invalid or incomplete option: ${argument}` );
		const key = argument.slice( 2 );
		if ( options[ key ] !== undefined ) throw new Error( `Duplicate option: ${argument}` );
		options[ key ] = argv[ ++ index ];
	}
	if ( ! options.root || ! options.origin ) throw new Error( 'Usage: node tools/serve-world-cdn-assets.mjs --root DIR --origin https://elsemesh.org [--port PORT]' );
	options.root = path.resolve( options.root );
	const port = options.port === undefined ? DEFAULT_PORT : Number( options.port );
	if ( ! Number.isInteger( port ) || port < 1 || port > 65535 ) throw new Error( '--port must be an integer from 1 to 65535' );
	options.port = port;
	let origin;
	try { origin = new URL( options.origin ); } catch { throw new Error( '--origin must be an HTTPS origin' ); }
	if ( origin.protocol !== 'https:' || ! origin.hostname || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ) throw new Error( '--origin must be an HTTPS origin without a path, credentials, query, or fragment' );
	options.origin = origin.origin;
	return options;
}

function setPublicHeaders( response, allowedOrigin ) {
	response.setHeader( 'Access-Control-Allow-Origin', allowedOrigin );
	response.setHeader( 'Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS' );
	response.setHeader( 'Access-Control-Max-Age', '86400' );
	response.setHeader( 'Cache-Control', CACHE_CONTROL );
	response.setHeader( 'Content-Type', 'application/octet-stream' );
	response.setHeader( 'Cross-Origin-Resource-Policy', 'cross-origin' );
	response.setHeader( 'Vary', 'Origin' );
	response.setHeader( 'X-Content-Type-Options', 'nosniff' );
}

function sendNotFound( response ) {
	response.writeHead( 404, { 'Cache-Control': 'no-store', 'Content-Length': '0' } );
	response.end();
}

async function serveAsset( rootDirectory, digest, request, response, allowedOrigin ) {
	const digestDirectory = path.join( rootDirectory, 'sha256' );
	let directoryInfo;
	try { directoryInfo = await lstat( digestDirectory ); } catch { return sendNotFound( response ); }
	if ( ! directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() ) return sendNotFound( response );

	const filename = path.join( digestDirectory, digest );
	let fileInfo;
	try { fileInfo = await lstat( filename ); } catch { return sendNotFound( response ); }
	if ( ! fileInfo.isFile() || fileInfo.isSymbolicLink() ) return sendNotFound( response );

	setPublicHeaders( response, allowedOrigin );
	response.setHeader( 'Content-Length', String( fileInfo.size ) );
	response.writeHead( 200 );
	if ( request.method === 'HEAD' ) {
		response.end();
		return;
	}
	const stream = createReadStream( filename );
	stream.on( 'error', () => response.destroy() );
	stream.pipe( response );
}

export async function createWorldCDNAssetServer( { root, origin } ) {
	const rootDirectory = path.resolve( root );
	const rootInfo = await lstat( rootDirectory );
	if ( ! rootInfo.isDirectory() || rootInfo.isSymbolicLink() ) throw new Error( 'Static asset root must be a real directory, not a symlink' );
	const realRootDirectory = await realpath( rootDirectory );

	let parsedOrigin;
	try { parsedOrigin = new URL( origin ); } catch { throw new Error( 'Static asset CORS origin is invalid' ); }
	if ( parsedOrigin.protocol !== 'https:' || ! parsedOrigin.hostname || parsedOrigin.pathname !== '/' || parsedOrigin.search || parsedOrigin.hash || parsedOrigin.username || parsedOrigin.password ) throw new Error( 'Static asset CORS origin must be an HTTPS origin' );
	const allowedOrigin = parsedOrigin.origin;

	const server = createServer( ( request, response ) => {
		let requestURL;
		try { requestURL = new URL( request.url ?? '/', 'http://localhost' ); } catch { return sendNotFound( response ); }
		const match = assetPathPattern.exec( requestURL.pathname );
		if ( ! match || requestURL.search || requestURL.hash ) return sendNotFound( response );
		if ( ! [ 'GET', 'HEAD', 'OPTIONS' ].includes( request.method ?? '' ) ) {
			response.writeHead( 405, { Allow: 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store', 'Content-Length': '0' } );
			response.end();
			return;
		}
		if ( request.method === 'OPTIONS' ) {
			if ( request.headers.origin !== allowedOrigin ) {
				response.writeHead( 403, { 'Cache-Control': 'no-store', 'Content-Length': '0' } );
				response.end();
				return;
			}
			setPublicHeaders( response, allowedOrigin );
			response.writeHead( 204, { 'Content-Length': '0' } );
			response.end();
			return;
		}
		void serveAsset( realRootDirectory, match[ 1 ], request, response, allowedOrigin ).catch( () => {
			if ( ! response.headersSent ) sendNotFound( response );
			else response.destroy();
		} );
	} );
	server.requestTimeout = 30_000;
	server.headersTimeout = 10_000;
	return server;
}

async function main() {
	const options = parseWorldCDNAssetServerOptions( process.argv.slice( 2 ) );
	const server = await createWorldCDNAssetServer( options );
	server.once( 'error', error => {
		console.error( `Static asset origin failed: ${error.message}` );
		process.exitCode = 1;
	} );
	server.listen( options.port, '127.0.0.1', () => {
		console.log( `Static asset origin listening on 127.0.0.1:${options.port}` );
	} );
	const stop = () => server.close();
	process.once( 'SIGINT', stop );
	process.once( 'SIGTERM', stop );
}

if ( process.argv[ 1 ] && path.resolve( process.argv[ 1 ] ) === fileURLToPath( import.meta.url ) ) {
	main().catch( error => { console.error( error.message ); process.exitCode = 1; } );
}
