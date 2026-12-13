import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { AccountClient, accountConfiguration, accountdEndpointForConnector, createAccountProofMessage, createWorldProposalSubmission } from '../src/network/AccountClient.js';

assert.equal( accountConfiguration(), null, 'account sign-in stays disabled without explicit deployment config' );
assert.equal( accountConfiguration( { accountd: 'https://accounts.example.org', googleClientId: 'client' } ), null, 'global accountd URLs cannot bypass the connected world gateway' );
assert.equal( accountConfiguration( {}, 'http://accounts.example.org' ), null, 'account gateway must use HTTPS' );
assert.equal( accountConfiguration( {}, 'https://user:pass@accounts.example.org' ), null, 'account gateway URL must not contain credentials' );
assert.equal( accountConfiguration( {}, 'https://accounts.example.org/api?debug=1' ), null, 'account gateway must be an origin' );
assert.deepEqual( accountConfiguration( { googleClientId: '  client-id  ' }, 'https://accounts.example.org/' ), {
	accountd: 'https://accounts.example.org', googleClientId: 'client-id', facebookAppId: '', telegramClientId: '',
}, 'connected world account gateway is normalized' );
assert.deepEqual( accountConfiguration( { accountd: '', googleClientId: 'client-id' }, 'https://world.example' ), {
	accountd: 'https://world.example', googleClientId: 'client-id', facebookAppId: '', telegramClientId: '',
}, 'world gateway can supply the accountd endpoint when deployment config leaves it dynamic' );
assert.deepEqual( accountConfiguration( { telegramClientId: '  123456789  ' }, 'https://world.example' ), {
	accountd: 'https://world.example', googleClientId: '', facebookAppId: '', telegramClientId: '123456789',
}, 'Telegram-only deployments can enable account sign-in' );
assert.deepEqual( accountConfiguration( {}, 'https://world.example' ), {
	accountd: 'https://world.example', googleClientId: '', facebookAppId: '', telegramClientId: '',
}, 'a connected world account service can supply provider IDs dynamically' );
assert.equal( accountdEndpointForConnector( { gateway: 'http://172.22.1.2:42901', providers: [ { gateway: 'https://world.example' } ] } ), 'https://world.example', 'accountd does not use a private HTTP ZeroTier gateway' );
assert.equal( accountdEndpointForConnector( { gateway: 'wss://world.example', providers: [] } ), 'https://world.example', 'secure WebSocket gateway maps to the same HTTPS account origin' );
assert.equal( accountdEndpointForConnector( { gateway: 'http://world.example', providers: [] } ), '', 'accountd credentials are not sent to an insecure public gateway' );
assert.equal( accountdEndpointForConnector( { gateway: 'https://fallback.example', providers: [ { gateway: '' } ] } ), 'https://fallback.example', 'world HTTPS gateway remains available when provider records have no HTTPS endpoint' );
assert.equal( accountdEndpointForConnector( { gateway: 'https://fallback.example', providers: [ { gateway: 'http://private.example' } ] } ), 'https://fallback.example', 'insecure provider gateway falls back to the secure world gateway' );
assert.equal( accountdEndpointForConnector( { gateway: 'https://fallback.example', providers: [ { gateway: 'https://provider.example' } ] } ), 'https://provider.example', 'signed provider gateway takes precedence over the general world gateway' );

const previousFetch = globalThis.fetch;
const previousConfig = globalThis.ELSEMESH_CONFIG;
globalThis.ELSEMESH_CONFIG = {};
let providerConfigRequest;
globalThis.fetch = async ( url, options ) => {
	providerConfigRequest = { url: String( url ), options };
	return Response.json( { protocol: 'elsemesh.account-provider-config/1', googleClientId: 'world-google.apps.googleusercontent.com', telegramClientId: '8949004321' } );
};
const worldAccount = new AccountClient( accountConfiguration( {}, 'https://world.example' ) );
assert.equal( await worldAccount.configureForConnector( { gateway: 'https://world.example' } ), true, 'world accountd enables its configured providers' );
assert.deepEqual( worldAccount.config, {
	accountd: 'https://world.example', googleClientId: 'world-google.apps.googleusercontent.com', facebookAppId: '', telegramClientId: '8949004321',
}, 'provider client IDs come from the connected world account service' );
assert.equal( providerConfigRequest.url, 'https://world.example/api/provider-config' );
assert.equal( providerConfigRequest.options.cache, 'no-store' );
assert.equal( providerConfigRequest.options.credentials, 'omit' );
globalThis.fetch = async () => Response.json( { protocol: 'elsemesh.account-provider-config/1', googleClientId: { attacker: true } } );
const invalidWorldAccount = new AccountClient( accountConfiguration( {}, 'https://world.example' ) );
assert.equal( await invalidWorldAccount.configureForConnector( { gateway: 'https://world.example' } ), false, 'malformed world provider configuration fails closed' );
assert.equal( invalidWorldAccount.config.googleClientId, '', 'malformed provider IDs are never used by the browser' );
globalThis.fetch = previousFetch;
if ( previousConfig === undefined ) delete globalThis.ELSEMESH_CONFIG;
else globalThis.ELSEMESH_CONFIG = previousConfig;

const challenge = { challengeId: 'one-time-id', nonce: 'fresh-nonce' };
const message = createAccountProofMessage( challenge, 'https://game.example' );
assert.equal( new TextDecoder().decode( message ), 'elsemesh.account-proof/1\none-time-id\nfresh-nonce\nhttps://game.example', 'proof message matches accountd protocol bytes' );
const pair = await webcrypto.subtle.generateKey( { name: 'Ed25519' }, false, [ 'sign', 'verify' ] );
const signature = await webcrypto.subtle.sign( { name: 'Ed25519' }, pair.privateKey, message );
assert.equal( await webcrypto.subtle.verify( { name: 'Ed25519' }, pair.publicKey, signature, message ), true, 'non-extractable account key signs the expected message' );
assert.equal( pair.privateKey.extractable, false, 'account private key is non-extractable' );
assert.equal( pair.publicKey.extractable, true, 'account public key remains exportable for broker registration' );

const roleGrant = { protocol: 'elsemesh.world-role/1', worldId: 'elsemesh:account-client-test', scopes: [ 'world.content.edit' ] };
const proposal = { protocol: 'elsemesh.world-proposal/1', worldId: roleGrant.worldId, sourceHash: `sha256:${'1'.repeat( 64 )}`, operations: [ { op: 'world.update', fields: { title: '<A proposed & reviewed world>' } } ] };
const submission = await createWorldProposalSubmission( proposal, roleGrant, pair );
assert.equal( submission.protocol, 'elsemesh.world-proposal-submission/1' );
const decodeBase64URL = ( value ) => Uint8Array.from( atob( value.replace( /-/g, '+' ).replace( /_/g, '/' ) ), ( c ) => c.charCodeAt( 0 ) );
const quoteCanonical = ( value ) => JSON.stringify( value ).replace( /[<>&\u2028\u2029]/g, ( character ) => `\\u${character.charCodeAt( 0 ).toString( 16 ).padStart( 4, '0' )}` );
const canonical = ( value ) => Array.isArray( value ) ? `[${value.map( canonical ).join( ',' )}]` : value && typeof value === 'object' ? `{${Object.keys( value ).sort().map( ( key ) => `${quoteCanonical( key )}:${canonical( value[ key ])}` ).join( ',' )}}` : typeof value === 'string' ? quoteCanonical( value ) : JSON.stringify( value );
const { signature: proposalSignature, ...unsignedSubmission } = submission;
const signedBytes = new TextEncoder().encode( `elsemesh.world-proposal-submission/1\n${canonical( unsignedSubmission )}` );
assert.equal( await webcrypto.subtle.verify( { name: 'Ed25519' }, pair.publicKey, decodeBase64URL( proposalSignature ), signedBytes ), true, 'proposal submission uses canonical domain-separated account signatures' );
const changedSubmission = { ...unsignedSubmission, proposal: { ...proposal, operations: [] } };
const changedBytes = new TextEncoder().encode( `elsemesh.world-proposal-submission/1\n${canonical( changedSubmission )}` );
assert.equal( await webcrypto.subtle.verify( { name: 'Ed25519' }, pair.publicKey, decodeBase64URL( proposalSignature ), changedBytes ), false, 'signature cannot authorize a modified proposal' );
assert.equal( pair.privateKey.extractable, false, 'proposal signing preserves the non-extractable browser key' );

console.log( 'Browser account configuration, proof, and proposal-signing protocols passed.' );
