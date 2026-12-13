import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

// cpto build trees carry this marker because they intentionally do not contain
// Git metadata. Resolve the stamp from the canonical source checkout; linked
// worktrees without a marker continue to use their common Git directory.
const cwd = realpathSync( process.cwd() );
const sourceMarkerPath = resolve( cwd, '.elsemesh-source-root' );
let sourceRoot;
if ( existsSync( sourceMarkerPath ) ) {
	const sourceMarker = readFileSync( sourceMarkerPath, 'utf8' ).trim();
	if ( ! sourceMarker ) throw new Error( `ElseMesh source-root marker is empty: ${sourceMarkerPath}` );
	sourceRoot = realpathSync( resolve( cwd, sourceMarker ) );
} else {
	const commonGitDir = execFileSync( 'git', [ 'rev-parse', '--git-common-dir' ], { cwd, encoding: 'utf8' } ).trim();
	sourceRoot = dirname( realpathSync( resolve( cwd, commonGitDir ) ) );
}
const commitSha = execFileSync( 'git', [ '-C', sourceRoot, 'rev-parse', '--verify', 'HEAD' ], { encoding: 'utf8' } ).trim();
if ( ! /^[\da-f]{40}$/i.test( commitSha ) ) throw new Error( 'Git HEAD must be a full 40-character commit SHA' );
const commitShort = commitSha.slice( 0, 8 ).toLowerCase();

const basisDirectory = resolve( 'node_modules/three/examples/jsm/libs/basis' );
const basisFiles = new Map( [
	[ 'basis_transcoder.js', 'text/javascript; charset=utf-8' ],
	[ 'basis_transcoder.wasm', 'application/wasm' ],
].map( ( [ name, mimeType ] ) => [ name, { mimeType, bytes: readFileSync( resolve( basisDirectory, name ) ) } ] ) );
const aiPortalsRoot = resolve( 'worlds/ai-portals' );

function aiPortalsThreeCompatibility() {
	return {
		name: 'elsemesh-ai-portals-three-compatibility',
		enforce: 'pre',
		resolveId( source, importer ) {
			if ( ! importer ) return null;
			const cleanImporter = importer.split( '?' )[ 0 ];
			if ( cleanImporter !== aiPortalsRoot && ! cleanImporter.startsWith( `${ aiPortalsRoot }${ sep }` ) ) return null;
			if ( source === 'three' ) return resolve( 'src/compat/ai-three.js' );
			if ( source.startsWith( 'three/addons/' ) ) return resolve( aiPortalsRoot, 'vendor', source );
			return null;
		},
	};
}

function basisTranscoderAssets() {
	return {
		name: 'elsemesh-basis-transcoder-assets',
		configureServer( server ) {
			server.middlewares.use( ( request, response, next ) => {
				let pathname;
				try { pathname = new URL( request.url || '/', 'http://vite.local' ).pathname; }
				catch { return next(); }
				const entry = [ ...basisFiles ].find( ( [ name ] ) => pathname.endsWith( `/basis/${ name }` ) )?.[ 1 ];
				if ( ! entry ) return next();
				if ( request.method !== 'GET' && request.method !== 'HEAD' ) {
					response.statusCode = 405;
					response.end();
					return;
				}
				response.statusCode = 200;
				response.setHeader( 'Content-Type', entry.mimeType );
				response.setHeader( 'Content-Length', entry.bytes.byteLength );
				response.setHeader( 'Cache-Control', 'no-cache' );
				response.end( request.method === 'HEAD' ? undefined : entry.bytes );
			} );
		},
		generateBundle() {
			for ( const [ name, entry ] of basisFiles )
				this.emitFile( { type: 'asset', fileName: `basis/${ name }`, source: entry.bytes } );
		},
	};
}

function movementSupportKernelAssets() {
	const wasmPath = resolve( 'native/movement/elsemesh_movement.wasm' );
	function serveWasm( req, res, next ) {
		let pathname;
		try { pathname = new URL( req.url || '/', 'http://vite.local' ).pathname; }
		catch { return next(); }
		if ( pathname.split( '/' ).at( - 1 ) !== 'elsemesh-movement.wasm' || ! existsSync( wasmPath ) ) return next();
		if ( req.method !== 'GET' && req.method !== 'HEAD' ) {
			res.statusCode = 405;
			res.end();
			return;
		}
		const bytes = readFileSync( wasmPath );
		res.statusCode = 200;
		res.setHeader( 'Content-Type', 'application/wasm' );
		res.setHeader( 'Content-Length', bytes.byteLength );
		res.setHeader( 'Cache-Control', 'public, max-age=0, must-revalidate' );
		res.end( req.method === 'HEAD' ? undefined : bytes );
	}
	return {
		name: 'elsemesh-movement-support-kernel',
		configureServer( server ) { server.middlewares.use( serveWasm ); },
		configurePreviewServer( server ) { server.middlewares.use( serveWasm ); },
		generateBundle() {
			if ( ! existsSync( wasmPath ) ) throw new Error( `The movement WebAssembly module was not built: ${ wasmPath }` );
			this.emitFile( { type: 'asset', fileName: 'elsemesh-movement.wasm', source: readFileSync( wasmPath ) } );
		},
	};
}

const connectionLogPath = resolve( 'logs/browser-connections.jsonl' );
const defaultWorldDirectory = process.env.ELSEMESH_DEFAULT_WORLD_DIR
	? resolve( process.env.ELSEMESH_DEFAULT_WORLD_DIR )
	: null;
const defaultWorldModule = defaultWorldDirectory
	? resolve( defaultWorldDirectory, 'default-world-package.js' )
	: null;
if ( defaultWorldModule && ! existsSync( defaultWorldModule ) ) {
	throw new Error( `The configured default world directory must contain default-world-package.js: ${defaultWorldDirectory}` );
}
const worldsPath = resolve( 'worlds' );
const configuredWorldProviderModules = process.env.ELSEMESH_WORLD_PROVIDER_MODULES;
const worldProviderModulePaths = configuredWorldProviderModules === undefined
	? readdirSync( worldsPath, { withFileTypes: true } )
		.filter( entry => entry.isDirectory() && existsSync( resolve( worldsPath, entry.name, 'world-provider.js' ) ) )
		.map( entry => resolve( worldsPath, entry.name, 'world-provider.js' ) )
		.sort()
	: configuredWorldProviderModules.split( ',' ).map( module => resolve( module.trim() ) ).filter( Boolean );
const worldProviderModules = worldProviderModulePaths.map( module => {
	const indexPath = resolve( dirname( module ), 'world-provider.json' );
	if ( ! existsSync( indexPath ) ) throw new Error( `World provider is missing its lightweight world-provider.json index: ${module}` );
	const index = JSON.parse( readFileSync( indexPath, 'utf8' ) );
	if ( ! Array.isArray( index.components ) || index.components.some( component => ! Array.isArray( component ) || typeof component[ 0 ] !== 'string' ) || ! Array.isArray( index.behaviors ) || index.behaviors.some( behavior => typeof behavior !== 'string' ) ) throw new Error( `World provider index is invalid: ${indexPath}` );
	return { module, index };
} );
const localWorldProvider = process.env.ELSEMESH_LOCAL_WORLD_PROVIDER || '';
const localWorldMap = process.env.ELSEMESH_LOCAL_WORLD_MAP || '';
const localWorldGatewayValue = process.env.ELSEMESH_LOCAL_WORLD_GATEWAY || '';
const worldResolverValue = process.env.ELSEMESH_WORLD_RESOLVER || '';
let localWorldGateway = null;
if ( worldResolverValue ) {
	const resolver = new URL( worldResolverValue );
	if ( resolver.protocol !== 'https:' || resolver.username || resolver.password || ! [ '', '/' ].includes( resolver.pathname ) || resolver.search || resolver.hash ) throw new Error( 'ELSEMESH_WORLD_RESOLVER must be a canonical HTTPS origin' );
}
if ( Boolean( localWorldProvider ) !== Boolean( localWorldMap ) ) throw new Error( 'ELSEMESH_LOCAL_WORLD_PROVIDER and ELSEMESH_LOCAL_WORLD_MAP must be configured together' );
if ( localWorldProvider ) {
	const provider = new URL( localWorldProvider );
	if ( ! [ 'http:', 'https:' ].includes( provider.protocol ) || ! [ 'localhost', '127.0.0.1', '[::1]' ].includes( provider.hostname ) || provider.username || provider.password || ! [ '', '/' ].includes( provider.pathname ) || provider.search || provider.hash ) throw new Error( 'ELSEMESH_LOCAL_WORLD_PROVIDER must be a loopback HTTP(S) origin' );
	if ( localWorldMap.length > 256 || ! /^[\w .()/-]+$/.test( localWorldMap ) ) throw new Error( 'ELSEMESH_LOCAL_WORLD_MAP is invalid' );
}
if ( localWorldGatewayValue ) {
	const gateway = new URL( localWorldGatewayValue );
	if ( ! [ 'http:', 'https:' ].includes( gateway.protocol ) || ! [ 'localhost', '127.0.0.1', '[::1]' ].includes( gateway.hostname ) || gateway.username || gateway.password || ! [ '', '/' ].includes( gateway.pathname ) || gateway.search || gateway.hash ) throw new Error( 'ELSEMESH_LOCAL_WORLD_GATEWAY must be a loopback HTTP(S) origin' );
	localWorldGateway = gateway.origin;
}

function localWorldGatewayProxy() {
	return {
		'/api/world/manifest': localWorldGateway,
		'/gateway': { target: localWorldGateway.replace( /^http/, 'ws' ), ws: true },
		'/v1': localWorldGateway,
	};
}

function defaultWorldBinding() {
	const id = '\0virtual:elsemesh-default-world';
	return {
		name: 'elsemesh-default-world-binding',
		resolveId( source ) { return source === 'virtual:elsemesh-default-world' ? id : null; },
		load( source ) {
			if ( source !== id ) return null;
			return defaultWorldModule
				? `export { defaultWorldPackage } from ${ JSON.stringify( defaultWorldModule ) };`
				: 'export const defaultWorldPackage = null;';
		},
	};
}

function worldProviderBinding() {
	const id = '\0virtual:elsemesh-world-providers';
	return {
		name: 'elsemesh-world-provider-binding',
		resolveId( source ) { return source === 'virtual:elsemesh-world-providers' ? id : null; },
		load( source ) {
			if ( source !== id ) return null;
			const providers = worldProviderModules.map( ( { module, index } ) => `{ componentTypes: ${JSON.stringify( index.components.map( ( [ type ] ) => type ))}, behaviorIds: ${JSON.stringify( index.behaviors )}, load: () => import( ${JSON.stringify( module )} ) }` ).join( ',\n' );
			return `import { loadMatchingWorldProviders } from ${JSON.stringify( resolve( 'src/network/WorldProviderLoader.js' ))};\nconst providers = [ ${providers} ];\nexport function loadWorldProviders( manifest ) { return loadMatchingWorldProviders( manifest, providers ); }`;
		},
	};
}

function connectionLog() {
	const middleware = ( req, res, next ) => {
		if ( req.method !== 'POST' || req.url !== '/__elsemesh/connection' ) return next();
		let body = '';
		req.setEncoding( 'utf8' );
		req.on( 'data', ( chunk ) => {
			body += chunk;
			if ( body.length > 16_384 ) req.destroy();
		} );
		req.on( 'end', async () => {
			try {
				const event = JSON.parse( body );
				if ( event?.type !== 'game-ready' || typeof event.connectionId !== 'string' || event.connectionId.length > 64 || ! event.settings || typeof event.settings !== 'object' ) {
					res.statusCode = 400;
					res.end( 'Invalid connection event' );
					return;
				}
				await mkdir( resolve( 'logs' ), { recursive: true } );
				await appendFile( connectionLogPath, JSON.stringify( { receivedAt: new Date().toISOString(), ...event } ) + '\n' );
				res.statusCode = 204;
				res.end();
			} catch {
				res.statusCode = 400;
				res.end( 'Invalid connection event' );
			}
		} );
	};
	return {
		name: 'elsemesh-browser-connection-log',
		configureServer( server ) { server.middlewares.use( middleware ); },
		configurePreviewServer( server ) { server.middlewares.use( middleware ); },
	};
}

function localWorldRuntimeConfig() {
	if ( ! localWorldProvider ) return null;
	const config = JSON.stringify( {
		worldResolver: worldResolverValue,
		localWorld: {
			provider: localWorldProvider,
			map: localWorldMap,
		},
		localWorldGatewayConfigured: Boolean( localWorldGateway ),
	} );
	const serveConfig = ( req, res, next ) => {
		if ( req.method !== 'GET' && req.method !== 'HEAD' ) return next();
		if ( new URL( req.url, 'http://localhost' ).pathname !== '/elsemesh-config.js' ) return next();
		res.statusCode = 200;
		res.setHeader( 'Content-Type', 'text/javascript; charset=utf-8' );
		res.setHeader( 'Cache-Control', 'no-store' );
		res.end( `globalThis.ELSEMESH_CONFIG = Object.assign(globalThis.ELSEMESH_CONFIG || {}, ${config});` );
	};
	return {
		name: 'elsemesh-local-world-runtime-config',
		configureServer( server ) { server.middlewares.use( serveConfig ); },
		configurePreviewServer( server ) { server.middlewares.use( serveConfig ); },
	};
}

function worldResolverRuntimeConfig() {
	const configPath = resolve( 'public/elsemesh-config.js' );
	function configuredSource() {
		const source = readFileSync( configPath, 'utf8' );
		const setting = /worldResolver:\s*(['"])([^'"]*)\1/g;
		const matches = [ ...source.matchAll( setting ) ];
		if ( matches.length !== 1 ) throw new Error( `Expected one quoted worldResolver setting in public/elsemesh-config.js, found ${ matches.length }` );
		if ( ! worldResolverValue ) return source;
		const replacement = `worldResolver: ${ JSON.stringify( worldResolverValue ) }`;
		return source.replace( setting, replacement );
	}
	function serveConfig( req, res, next ) {
		if ( req.method !== 'GET' && req.method !== 'HEAD' ) return next();
		if ( new URL( req.url, 'http://localhost' ).pathname !== '/elsemesh-config.js' ) return next();
		const body = configuredSource();
		res.statusCode = 200;
		res.setHeader( 'Content-Type', 'text/javascript; charset=utf-8' );
		res.setHeader( 'Cache-Control', 'no-store' );
		res.setHeader( 'Content-Length', Buffer.byteLength( body ) );
		res.end( req.method === 'HEAD' ? undefined : body );
	}
	return {
		name: 'elsemesh-world-resolver-runtime-config',
		configureServer( server ) { server.middlewares.use( serveConfig ); },
		configurePreviewServer( server ) { server.middlewares.use( serveConfig ); },
		writeBundle( outputOptions ) {
			if ( ! outputOptions.dir ) throw new Error( 'Vite did not provide an output directory for world resolver configuration' );
			const outputPath = resolve( outputOptions.dir, 'elsemesh-config.js' );
			if ( ! existsSync( outputPath ) ) throw new Error( 'Built public/elsemesh-config.js file is missing' );
			writeFileSync( outputPath, configuredSource() );
		},
	};
}

function worldPackageAssets() {
	const worldsPath = resolve( 'worlds' );
	return {
		name: 'elsemesh-world-package-assets',
		configureServer( server ) {
			server.middlewares.use( async ( req, res, next ) => {
				if ( req.method !== 'GET' && req.method !== 'HEAD' ) return next();
				const requestUrl = new URL( req.url, 'http://localhost' );
				// Vite uses ?url/?import for extensionless files in the JS module
				// graph; let its asset plugin produce the URL module.
				if ( requestUrl.searchParams.has( 'url' ) || requestUrl.searchParams.has( 'import' ) ) return next();
				const match = /^\/worlds\/([a-z\d_-]+)\/assets\/([a-f\d]{64})$/i.exec( requestUrl.pathname );
				if ( ! match ) return next();

				const assetPath = resolve( worldsPath, match[1], 'assets', match[2].toLowerCase() );
				let info;
				try {
					info = await stat( assetPath );
				} catch ( error ) {
					if ( error.code === 'ENOENT' ) return next();
					return next( error );
				}
				if ( ! info.isFile() ) return next();

				res.statusCode = 200;
				res.setHeader( 'Content-Type', 'application/octet-stream' );
				res.setHeader( 'Content-Length', info.size );
				res.setHeader( 'Cache-Control', 'no-cache' );
				if ( req.method === 'HEAD' ) return res.end();
				createReadStream( assetPath ).on( 'error', ( error ) => res.destroy( error ) ).pipe( res );
			} );
		},
	};
}

export default defineConfig( {
	// Relative asset paths let the client run at the GitHub Pages root and under a deployment subpath.
	base: './',
	// World package assets use extensionless, content-addressed filenames.
	assetsInclude: [ /\/assets\/[a-f\d]{64}$/i ],
	resolve: { preserveSymlinks: true },
	plugins: [ aiPortalsThreeCompatibility(), defaultWorldBinding(), worldProviderBinding(), connectionLog(), worldPackageAssets(), localWorldRuntimeConfig(), worldResolverRuntimeConfig(), basisTranscoderAssets(), movementSupportKernelAssets(), {
		name: 'elsemesh-build-commit',
		transformIndexHtml( html, context ) {
			if ( context.filename !== resolve( 'index.html' ) ) return;
			if ( ! html.includes( '%ELSEMESH_COMMIT%' ) ) throw new Error( 'Build commit placeholder is missing from index.html' );
			return html.replaceAll( '%ELSEMESH_COMMIT%', commitShort );
		},
	} ],
	build: { target: 'esnext', chunkSizeWarningLimit: 4000 },
	server: {
		port: 0,
		strictPort: true,
		host: '127.0.0.1',
		...( localWorldGateway ? { proxy: localWorldGatewayProxy() } : {} ),
	},
	preview: {
		port: 0,
		strictPort: true,
		...( localWorldGateway ? { proxy: localWorldGatewayProxy() } : {} ),
	},
} );
