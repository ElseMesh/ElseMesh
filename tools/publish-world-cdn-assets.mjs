#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySignedDocument } from '../src/network/SignedDocument.js';
import { normalizeWorldAssetCDNBase, worldAssetCDNURL } from '../src/network/WorldAssetCDN.js';
import { validateWorldAssets } from '../src/network/WorldConnector.js';

const MAX_WRANGLER_UPLOAD_BYTES = 300 * 1024 * 1024;
const MAX_SOURCE_IDS_PER_ASSET = 16_384;
const LOCAL_MESH_LOD_SOURCE_PART = String.raw`(?:[A-Za-z0-9.!~*'()_-]|%[0-9A-F]{2})*`;
const LOCAL_MESH_LOD_SOURCE_ID = new RegExp( `^local-mesh-lod:${LOCAL_MESH_LOD_SOURCE_PART}:${LOCAL_MESH_LOD_SOURCE_PART}:(?:0|[1-9][0-9]{0,8})$` );
const MAX_CLOUDFLARE_PAGES_FILE_BYTES = 25 * 1024 * 1024;
const MAX_CLOUDFLARE_PAGES_FILES = 20_000;
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const REPOSITORY_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );

function parseOptions( argv ) {
	const options = { publish: false, cloudflarePages: false };
	for ( let index = 0; index < argv.length; index ++ ) {
		const argument = argv[ index ];
		if ( argument === '--publish' ) { options.publish = true; continue; }
		if ( argument === '--cloudflare-pages' ) {
			if ( options.cloudflarePages ) throw new Error( 'Duplicate option: --cloudflare-pages' );
			options.cloudflarePages = true;
			continue;
		}
		if ( ! [ '--manifest', '--assets', '--bucket', '--output-dir', '--cdn-base-url', '--wrangler', '--generated-inventory', '--published-inventory', '--pages-project', '--pages-branch' ].includes( argument ) || ! argv[ index + 1 ] || argv[ index + 1 ].startsWith( '--' ) ) throw new Error( `Invalid or incomplete option: ${argument}` );
		const key = argument.slice( 2 );
		if ( options[ key ] !== undefined ) throw new Error( `Duplicate option: ${argument}` );
		options[ key ] = argv[ ++ index ];
	}
	for ( const key of [ 'manifest', 'assets', 'cdn-base-url' ] ) if ( ! options[ key ] ) throw new Error( `Missing --${key}` );
	if ( Boolean( options.bucket ) === Boolean( options[ 'output-dir' ] ) ) throw new Error( 'Specify exactly one of --bucket or --output-dir' );
	if ( options.cloudflarePages && ! options[ 'output-dir' ] ) throw new Error( '--cloudflare-pages requires --output-dir' );
	if ( options[ 'pages-project' ] && ( ! options.cloudflarePages || ! options.publish || ! options[ 'output-dir' ] ) ) throw new Error( '--pages-project requires --cloudflare-pages, --output-dir, and --publish' );
	if ( options[ 'pages-project' ] && ! /^[a-z0-9][a-z0-9-]{0,57}$/.test( options[ 'pages-project' ] ) ) throw new Error( '--pages-project must be a lowercase project slug of at most 58 characters' );
	if ( options[ 'pages-branch' ] && ! options[ 'pages-project' ] ) throw new Error( '--pages-branch requires --pages-project' );
	if ( options.bucket && ! /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test( options.bucket ) ) throw new Error( '--bucket must be a valid R2 bucket name' );
	options.manifest = path.resolve( options.manifest );
	options.assets = path.resolve( options.assets );
	if ( options[ 'output-dir' ] ) options[ 'output-dir' ] = path.resolve( options[ 'output-dir' ] );
	if ( options[ 'generated-inventory' ] ) options[ 'generated-inventory' ] = path.resolve( options[ 'generated-inventory' ] );
	if ( options[ 'published-inventory' ] ) options[ 'published-inventory' ] = path.resolve( options[ 'published-inventory' ] );
	if ( options[ 'published-inventory' ] && ( ! options.publish || ! options[ 'generated-inventory' ] || options[ 'published-inventory' ] === options[ 'generated-inventory' ] ) ) throw new Error( '--published-inventory requires --publish and a separate --generated-inventory input file' );
	options.cdnBaseURL = normalizeWorldAssetCDNBase( options[ 'cdn-base-url' ] );
	if ( options.wrangler ) options.wrangler = path.resolve( options.wrangler );
	if ( options.publish && ( options.bucket || options[ 'pages-project' ] ) && ! options.wrangler ) {
		throw new Error( 'remote CDN publication requires an explicit --wrangler path controlled by the world operator; use --output-dir for credential-free local staging' );
	}
	return options;
}

async function hashFile( filename ) {
	const hash = createHash( 'sha256' );
	for await ( const chunk of createReadStream( filename ) ) hash.update( chunk );
	return hash.digest( 'hex' );
}

function contentType( kind ) {
	if ( kind === 'glb' ) return 'model/gltf-binary';
	if ( kind === 'audio/ogg' ) return 'audio/ogg';
	if ( kind === 'image/png' ) return 'image/png';
	if ( kind === 'javascript/1' ) return 'text/javascript; charset=utf-8';
	return 'application/octet-stream';
}

export function wranglerUploadArguments( bucket, asset ) {
	return [ 'r2', 'object', 'put', `${bucket}/${asset.objectPath}`, '--file', asset.file, '--remote', '--content-type', asset.contentType, '--cache-control', asset.cacheControl ];
}

function cloudflarePagesHeaders( assets ) {
	if ( ! Array.isArray( assets ) || assets.length === 0 ) throw new Error( 'Cloudflare Pages cache headers require at least one asset' );
	const prefixes = new Set();
	for ( const asset of assets ) {
		const segments = asset.objectPath.split( '/' );
		const shaIndex = segments.lastIndexOf( 'sha256' );
		if ( shaIndex !== segments.length - 2 || ! /^[0-9a-f]{64}$/.test( segments.at( -1 ) ) ) throw new Error( `Cloudflare Pages asset path is not a content-addressed SHA-256 URL: ${asset.objectPath}` );
		if ( segments.slice( 0, shaIndex ).some( segment => ! /^[A-Za-z0-9._~-]+$/.test( segment ) ) ) throw new Error( 'Cloudflare Pages CDN base path contains a segment unsafe for _headers rules' );
		prefixes.add( segments.slice( 0, shaIndex ).join( '/' ) );
	}
	if ( prefixes.size !== 1 ) throw new Error( 'Cloudflare Pages publication requires assets under one signed CDN base path' );
	const prefix = [ ...prefixes ][ 0 ];
	const route = `/${prefix ? `${prefix}/` : ''}sha256/*`;
	if ( Buffer.byteLength( route, 'utf8' ) > 1_900 ) throw new Error( 'Cloudflare Pages CDN base path is too long for a safe _headers rule' );
	return `${route}\n  Cache-Control: ${CACHE_CONTROL}\n`;
}

export function validateCloudflarePagesAssetPlan( assets ) {
	if ( ! Array.isArray( assets ) || assets.length === 0 ) throw new Error( 'Cloudflare Pages publication requires at least one asset' );
	if ( assets.length + 1 > MAX_CLOUDFLARE_PAGES_FILES ) throw new Error( `Cloudflare Pages deployment exceeds its ${MAX_CLOUDFLARE_PAGES_FILES.toLocaleString( 'en-US' )}-file limit including _headers` );
	for ( const asset of assets ) {
		if ( ! Number.isSafeInteger( asset?.bytes ) || asset.bytes <= 0 || asset.bytes > MAX_CLOUDFLARE_PAGES_FILE_BYTES ) throw new Error( `Cloudflare Pages asset ${asset?.id ?? '<unknown>'} exceeds its 25 MiB per-file limit; use a different CDN destination or reduce the asset size` );
	}
}

async function validateCloudflarePagesOutputTree( outputDirectory ) {
	let fileCount = 0;
	async function visit( directory ) {
		for ( const entry of await readdir( directory, { withFileTypes: true } ) ) {
			const filename = path.join( directory, entry.name );
			const info = await lstat( filename );
			if ( info.isSymbolicLink() ) throw new Error( `Cloudflare Pages output contains a symbolic link: ${filename}` );
			if ( info.isDirectory() ) {
				await visit( filename );
				continue;
			}
			if ( ! info.isFile() ) throw new Error( `Cloudflare Pages output contains a non-file entry: ${filename}` );
			fileCount ++;
			if ( fileCount > MAX_CLOUDFLARE_PAGES_FILES ) throw new Error( `Cloudflare Pages output exceeds its ${MAX_CLOUDFLARE_PAGES_FILES.toLocaleString( 'en-US' )}-file limit` );
			if ( info.size > MAX_CLOUDFLARE_PAGES_FILE_BYTES ) throw new Error( `Cloudflare Pages output file exceeds its 25 MiB per-file limit: ${filename}` );
		}
	}
	await visit( outputDirectory );
}

async function writeCloudflarePagesHeaders( assets, outputDirectory ) {
	const filename = path.join( outputDirectory, '_headers' );
	const expected = cloudflarePagesHeaders( assets );
	try {
		const info = await lstat( filename );
		if ( ! info.isFile() || info.isSymbolicLink() || await readFile( filename, 'utf8' ) !== expected ) throw new Error( 'Existing Cloudflare Pages _headers file differs from the immutable CDN policy' );
		return;
	} catch ( error ) {
		if ( error.code !== 'ENOENT' ) throw error;
	}
	const temporaryFile = `${filename}.${process.pid}.${randomBytes( 6 ).toString( 'hex' )}.tmp`;
	try {
		await writeFile( temporaryFile, expected, { mode: 0o644, flag: 'wx' } );
		await rename( temporaryFile, filename );
	} finally {
		await rm( temporaryFile, { force: true } );
	}
}

async function ensureDirectoryPath( root, relativePath ) {
	const segments = relativePath.split( path.sep ).filter( Boolean );
	let current = root;
	for ( const segment of segments ) {
		if ( segment === '.' || segment === '..' ) throw new Error( 'CDN object path contains an unsafe directory segment' );
		current = path.join( current, segment );
		try {
			const info = await lstat( current );
			if ( ! info.isDirectory() || info.isSymbolicLink() ) throw new Error( `Static output path is not a real directory: ${current}` );
		} catch ( error ) {
			if ( error.code !== 'ENOENT' ) throw error;
			await mkdir( current, { mode: 0o755 } );
		}
	}
	return current;
}

export async function publishWorldCDNAssetsToDirectory( assets, outputDirectory, { cloudflarePages = false } = {} ) {
	if ( cloudflarePages ) validateCloudflarePagesAssetPlan( assets );
	await mkdir( outputDirectory, { recursive: true, mode: 0o755 } );
	const rootInfo = await lstat( outputDirectory );
	if ( ! rootInfo.isDirectory() || rootInfo.isSymbolicLink() ) throw new Error( 'Static output root must be a real directory, not a symlink' );
	for ( const asset of assets ) {
		const segments = asset.objectPath.split( '/' );
		if ( segments.some( segment => ! segment || segment === '.' || segment === '..' || segment.includes( path.sep ) ) ) throw new Error( `CDN object path is unsafe: ${asset.objectPath}` );
		const parent = await ensureDirectoryPath( outputDirectory, path.dirname( asset.objectPath ) );
		const destination = path.join( parent, path.basename( asset.objectPath ) );
		try {
			const info = await lstat( destination );
			if ( ! info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes || await hashFile( destination ) !== asset.id.slice( 'sha256:'.length ) ) throw new Error( `Existing static CDN object is not the expected immutable asset: ${destination}` );
			continue;
		} catch ( error ) {
			if ( error.code !== 'ENOENT' ) throw error;
		}
		const temporaryFile = `${destination}.${process.pid}.${randomBytes( 6 ).toString( 'hex' )}.tmp`;
		try {
			await copyFile( asset.file, temporaryFile );
			const copiedInfo = await lstat( temporaryFile );
			if ( copiedInfo.size !== asset.bytes || await hashFile( temporaryFile ) !== asset.id.slice( 'sha256:'.length ) ) throw new Error( `Static CDN copy failed its digest/size check: ${asset.id}` );
			await chmod( temporaryFile, 0o644 );
			await rename( temporaryFile, destination );
		} finally {
			await rm( temporaryFile, { force: true } );
		}
	}
	if ( cloudflarePages ) {
		await writeCloudflarePagesHeaders( assets, outputDirectory );
		await validateCloudflarePagesOutputTree( outputDirectory );
	}
}

export async function collectWorldCDNAssets( document, { assetsDirectory, cdnBaseURL, generatedInventory = null } ) {
	await verifySignedDocument( document, 'elsemesh.world/1' );
	if ( document.payload.protocol !== 'elsemesh.world/1' || document.payload.ownerPeerId !== document.signer ) throw new Error( 'CDN publishing requires a valid owner-signed world manifest' );
	const assets = validateWorldAssets( document.payload.assets, document.payload.contentDelivery ?? 'private' );
	const optedIn = assets.filter( asset => asset.cdnURL !== undefined );
	const contentDelivery = document.payload.contentDelivery ?? 'private';
	if ( optedIn.length === 0 && ( ! generatedInventory || contentDelivery !== 'public' ) ) throw new Error( 'Signed manifest contains no explicitly public CDN assets' );
	if ( ( optedIn.length > 0 || generatedInventory ) && document.payload.cdnBaseURL !== cdnBaseURL ) throw new Error( 'Signed manifest does not authorize the selected shared CDN base URL' );
	const result = [];
	for ( const asset of optedIn ) {
		const expectedURL = worldAssetCDNURL( cdnBaseURL, asset.id );
		if ( asset.cdnURL !== expectedURL ) throw new Error( `Asset ${asset.id} does not use the selected shared CDN base URL` );
		const digest = asset.id.slice( 'sha256:'.length );
		const filename = path.join( assetsDirectory, digest );
		const info = await lstat( filename );
		if ( ! info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes ) throw new Error( `CDN asset ${asset.id} is missing or has the wrong file type/size` );
		if ( await hashFile( filename ) !== digest ) throw new Error( `CDN asset ${asset.id} does not match its content hash` );
		if ( info.size > MAX_WRANGLER_UPLOAD_BYTES ) throw new Error( `CDN asset ${asset.id} exceeds the publisher's conservative 300 MiB limit; use a multipart-capable R2 client` );
		const basePath = new URL( cdnBaseURL ).pathname.replace( /^\/+|\/+$/g, '' );
		result.push( {
			id: asset.id,
			kind: asset.kind,
			bytes: asset.bytes,
			url: asset.cdnURL,
			file: filename,
			objectPath: [ basePath, 'sha256', digest ].filter( Boolean ).join( '/' ),
			contentType: contentType( asset.kind ),
			cacheControl: CACHE_CONTROL,
		} );
	}
	if ( generatedInventory ) {
		if ( contentDelivery !== 'public' && contentDelivery !== 'hybrid' ) throw new Error( 'Generated payload inventory publishing requires hybrid or public content delivery' );
		if ( generatedInventory.protocol !== 'elsemesh.generated-assets/1' || generatedInventory.worldId !== document.payload.worldId
			|| typeof generatedInventory.sourceRevision !== 'string' || generatedInventory.sourceRevision.length < 1 || generatedInventory.sourceRevision.length > 512
			|| typeof generatedInventory.cacheRevision !== 'string' || generatedInventory.cacheRevision.length < 1 || generatedInventory.cacheRevision.length > 512
			|| ! Array.isArray( generatedInventory.assets ) || generatedInventory.assets.length > 100000 ) throw new Error( 'Generated payload inventory is invalid or belongs to another world' );
		const generatedIDs = new Set();
		for ( const asset of generatedInventory.assets ) {
			if ( ! asset || typeof asset !== 'object' || Array.isArray( asset )
				|| Object.keys( asset ).some( key => ! [ 'id', 'bytes', 'kind', 'sourceIds' ].includes( key ) )
				|| ! /^sha256:[0-9a-f]{64}$/.test( asset.id || '' )
				|| ! Number.isSafeInteger( asset.bytes ) || asset.bytes <= 0 || asset.bytes > MAX_WRANGLER_UPLOAD_BYTES
				|| typeof asset.kind !== 'string' || ! /^[a-z0-9][a-z0-9./-]{0,63}$/.test( asset.kind )
				|| asset.sourceIds !== undefined && ( ! Array.isArray( asset.sourceIds ) || asset.sourceIds.length > MAX_SOURCE_IDS_PER_ASSET
					|| asset.sourceIds.some( sourceID => typeof sourceID !== 'string' || sourceID.length > 8192 || ! LOCAL_MESH_LOD_SOURCE_ID.test( sourceID ) )
					|| new Set( asset.sourceIds ).size !== asset.sourceIds.length ) ) throw new Error( 'Generated payload inventory contains an invalid asset reference' );
			if ( generatedIDs.has( asset.id ) ) throw new Error( `Generated payload inventory repeats ${asset.id}` );
			generatedIDs.add( asset.id );
			const signedAsset = optedIn.find( candidate => candidate.id === asset.id );
			if ( signedAsset ) {
				if ( signedAsset.bytes !== asset.bytes || signedAsset.kind !== asset.kind ) throw new Error( `Generated payload ${asset.id} conflicts with its signed manifest metadata` );
				if ( asset.sourceIds?.length ) {
					const published = result.find( candidate => candidate.id === asset.id );
					published.sourceIds = [ ...new Set( [ ...( published.sourceIds || [] ), ...asset.sourceIds ] ) ].sort();
				}
				continue;
			}
			if ( contentDelivery === 'hybrid' ) continue;
			const digest = asset.id.slice( 'sha256:'.length );
			const filename = path.join( assetsDirectory, digest );
			const info = await lstat( filename );
			if ( ! info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes ) throw new Error( `Generated payload ${asset.id} is missing or has the wrong file type/size` );
			if ( await hashFile( filename ) !== digest ) throw new Error( `Generated payload ${asset.id} does not match its content hash` );
			const basePath = new URL( cdnBaseURL ).pathname.replace( /^\/+|\/+$/g, '' );
			result.push( {
				...asset,
				url: worldAssetCDNURL( cdnBaseURL, asset.id ),
				file: filename,
				objectPath: [ basePath, 'sha256', digest ].filter( Boolean ).join( '/' ),
				contentType: contentType( asset.kind ),
				cacheControl: CACHE_CONTROL,
			} );
		}
	}
	return result;
}

async function writePublishedInventory( filename, document, cdnBaseURL, generatedInventory, selectedAssets ) {
	const inventory = {
		protocol: 'elsemesh.published-assets/1',
		worldId: document.payload.worldId,
		manifestSignature: document.signature,
		cdnBaseURL,
		sourceRevision: generatedInventory.sourceRevision,
		cacheRevision: generatedInventory.cacheRevision,
		assets: selectedAssets.map( asset => ( {
			id: asset.id, bytes: asset.bytes, kind: asset.kind,
			...( asset.sourceIds?.length ? { sourceIds: [ ...new Set( asset.sourceIds ) ].sort() } : {} ),
		} ) ),
	};
	await mkdir( path.dirname( filename ), { recursive: true, mode: 0o700 } );
	const temporaryFile = `${filename}.${process.pid}.${randomBytes( 6 ).toString( 'hex' )}.tmp`;
	await writeFile( temporaryFile, `${JSON.stringify( inventory, null, 2 )}\n`, { mode: 0o600, flag: 'wx' } );
	await rename( temporaryFile, filename );
}

function runWrangler( binary, bucket, asset ) {
	const args = wranglerUploadArguments( bucket, asset );
	const result = spawnSync( binary, args, { cwd: REPOSITORY_ROOT, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 } );
	if ( result.error ) throw new Error( `Could not run Wrangler at ${binary}: ${result.error.message}` );
	if ( result.status !== 0 ) throw new Error( `Wrangler failed publishing ${asset.id}: ${( result.stderr || result.stdout || `exit ${result.status}` ).trim()}` );
}

export function wranglerPagesDeployArguments( directory, project, branch = 'main' ) {
	if ( typeof project !== 'string' || ! /^[a-z0-9][a-z0-9-]{0,57}$/.test( project ) ) throw new Error( 'Cloudflare Pages project name is invalid' );
	if ( typeof branch !== 'string' || branch.length < 1 || branch.length > 255 || /[\0\r\n]/.test( branch ) ) throw new Error( 'Cloudflare Pages production branch is invalid' );
	return [ 'pages', 'deploy', directory, '--project-name', project, '--branch', branch ];
}

function runWranglerPagesDeploy( binary, directory, project, branch ) {
	const args = wranglerPagesDeployArguments( directory, project, branch );
	const result = spawnSync( binary, args, { cwd: REPOSITORY_ROOT, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 } );
	if ( result.error ) throw new Error( `Could not run Wrangler at ${binary}: ${result.error.message}` );
	if ( result.status !== 0 ) throw new Error( `Wrangler Pages deployment failed: ${( result.stderr || result.stdout || `exit ${result.status}` ).trim()}` );
	if ( result.stdout?.trim() ) process.stdout.write( result.stdout );
}

async function main() {
	const options = parseOptions( process.argv.slice( 2 ) );
	const document = JSON.parse( await readFile( options.manifest, 'utf8' ) );
	const generatedInventory = options[ 'generated-inventory' ] ? JSON.parse( await readFile( options[ 'generated-inventory' ], 'utf8' ) ) : null;
	const selectedAssets = await collectWorldCDNAssets( document, { assetsDirectory: options.assets, cdnBaseURL: options.cdnBaseURL, generatedInventory } );
	if ( options.cloudflarePages ) validateCloudflarePagesAssetPlan( selectedAssets );
	const plan = selectedAssets.map( ( { id, kind, bytes, url, objectPath, contentType: type } ) => ( { id, kind, bytes, url, objectPath, contentType: type, cacheControl: CACHE_CONTROL } ) );
	if ( ! options.publish ) {
		const destination = options.bucket ? { type: 'r2', bucket: options.bucket } : { type: options.cloudflarePages ? 'cloudflare-pages-directory' : 'static-directory', directory: options[ 'output-dir' ] };
		console.log( JSON.stringify( { mode: 'dry-run', destination, objects: plan }, null, 2 ) );
		return;
	}
	if ( options.bucket ) {
		for ( const asset of selectedAssets ) {
			runWrangler( options.wrangler, options.bucket, asset );
			console.log( `Published ${asset.id} (${asset.bytes} bytes)` );
		}
	} else {
		await publishWorldCDNAssetsToDirectory( selectedAssets, options[ 'output-dir' ], { cloudflarePages: options.cloudflarePages } );
		if ( options[ 'pages-project' ] ) {
			runWranglerPagesDeploy( options.wrangler, options[ 'output-dir' ], options[ 'pages-project' ], options[ 'pages-branch' ] || 'main' );
			console.log( `Deployed ${selectedAssets.length} immutable assets to Cloudflare Pages project ${options[ 'pages-project' ]}` );
		} else {
			console.log( `Staged ${selectedAssets.length} immutable assets into ${options[ 'output-dir' ]}` );
		}
	}
	if ( options[ 'published-inventory' ] ) {
		await writePublishedInventory( options[ 'published-inventory' ], document, options.cdnBaseURL, generatedInventory, selectedAssets );
		console.log( `Wrote published-asset inventory to ${options[ 'published-inventory' ]}` );
	}
}

if ( process.argv[ 1 ] && path.resolve( process.argv[ 1 ] ) === fileURLToPath( import.meta.url ) ) {
	main().catch( error => { console.error( error.message ); process.exitCode = 1; } );
}
