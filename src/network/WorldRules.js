import { worldComponentDescriptor } from './WorldComponentRegistry.js';

// Runtime capability identifiers are part of the signed world contract. Add an
// identifier only after the browser loader actually implements that capability.
export const SUPPORTED_WORLD_FEATURES = new Set( [
	'elsemesh.static-glb/1',
	'elsemesh.static-glb-emissive-strength/1',
	'elsemesh.portal-handoff/1',
	'elsemesh.portal-two-sided/1',
	'elsemesh.static-glb-quaternion/1',
	'elsemesh.water-body/1',
	'elsemesh.ambient-audio/1',
] );
export const SUPPORTED_PHYSICS_PROFILES = new Set( [ 'default', 'elsemesh-default' ] );
export const DEFAULT_WORLD_MOVEMENT = Object.freeze( { walkSpeed: 3, sprintSpeed: 6.2, jumpSpeed: 4.6 } );
export const DEFAULT_PLAYER_CAPSULE = Object.freeze( { radiusMeters: 0.3, heightMeters: 1.75 } );
export const DEFAULT_VEHICLE_POLICY = Object.freeze( { enabled: false } );
export const DEFAULT_AVATAR_POLICY = Object.freeze( { allowedProfiles: null } );
export const MAX_WORLD_VISITORS = 128;
export const MAX_WORLD_SPAWN_RADIUS = 100;
export const MAX_WORLD_PACKAGE_BYTES = 16 * 1024 * 1024 * 1024;

const FEATURE_ID = /^elsemesh\.[a-z0-9.-]+\/\d+$/;
const AVATAR_PROFILE_ID = /^elsemesh\.avatar\.[a-z0-9.-]+\/\d+$/;

export function validateWorldRequirements( manifest ) {
	const rules = manifest?.rules;
	if ( rules?.requiredFeatures?.includes( 'elsemesh.portal-preview-static/1' ) ) throw new Error( 'World requires retired portal-preview behavior; its owner must update and republish the source' );
	if ( ! rules || ! Number.isFinite( rules.gravity ) || rules.gravity < 0.2 || rules.gravity > 2 || ! Number.isInteger( rules.avatarComplexity ) || rules.avatarComplexity < 1 || rules.avatarComplexity > 100000 || ! SUPPORTED_PHYSICS_PROFILES.has( rules.physicsProfile ) ) {
		throw new Error( 'World manifest contains invalid runtime rules' );
	}
	visitorRules( rules );
	validateWorldLevels( rules );
	movementParameters( rules );
	playerCapsuleParameters( rules );
	movementProfileParameters( rules );
	vehiclePolicy( rules );
	const admittedAvatarPolicy = avatarPolicy( rules );
	if ( admittedAvatarPolicy.allowedProfiles && ( manifest.avatarOptions || [] ).some( option => ! admittedAvatarPolicy.allowedProfiles.includes( option.profileId ) ) ) throw new Error( 'World avatar option is excluded by the avatar policy' );
	validateVehicleComplexityContracts( manifest.components );
	validateWorldPackageBudget( manifest );
	const required = rules.requiredFeatures ?? [];
	if ( ! Array.isArray( required ) || required.length > 64 ) throw new Error( 'World manifest contains an invalid requiredFeatures list' );
	const seen = new Set();
	for ( const feature of required ) {
		if ( typeof feature !== 'string' || feature.length > 96 || ! FEATURE_ID.test( feature ) || seen.has( feature ) ) throw new Error( 'World manifest contains an invalid or duplicate required feature' );
		if ( ! SUPPORTED_WORLD_FEATURES.has( feature ) && ! worldComponentDescriptor( feature ) ) throw new Error( `This client does not support required world feature: ${feature}` );
		seen.add( feature );
	}
	return manifest;
}

function validateVehicleComplexityContracts( components ) {
	if ( ! Array.isArray( components ) ) return;
	for ( const component of components || [] ) {
		const descriptor = worldComponentDescriptor( component?.type );
		if ( descriptor?.vehicle !== true ) continue;
		if ( component.data?.complexityTriangles !== descriptor.complexityTriangles ) throw new Error( `Vehicle component ${component.type} complexity does not match its registered contract` );
	}
}

export function visitorRules( rules ) {
	if ( ! rules || ! Number.isInteger( rules.maxVisitors ) || rules.maxVisitors < 1 || rules.maxVisitors > MAX_WORLD_VISITORS || ! Number.isFinite( rules.spawnRadius ) || rules.spawnRadius < 0 || rules.spawnRadius > MAX_WORLD_SPAWN_RADIUS ) {
		throw new Error( 'World visitor limit and spawn radius are invalid' );
	}
	return { maxVisitors: rules.maxVisitors, spawnRadius: rules.spawnRadius };
}

export function validateWorldLevels( rules ) {
	for ( const key of [ 'seaLevel', 'atmosphereLevel' ] ) {
		if ( rules?.[ key ] !== undefined && ( ! Number.isFinite( rules[ key ] ) || Math.abs( rules[ key ] ) > 1e6 ) ) throw new Error( `World ${key} must be a finite world-space Y coordinate within +/- 1,000,000 meters` );
	}
	return rules;
}

export function worldSeaLevel( rules ) {
	return rules?.seaLevel ?? null;
}

export function worldHasWater( manifest ) {
	return Number.isFinite( manifest?.rules?.seaLevel ) && manifest?.components?.some( component =>
		worldComponentDescriptor( component?.type )?.waterSurface === true
	) === true;
}

export function validateWorldPackageBudget( manifest ) {
	const maximum = manifest?.rules?.maxPackageBytes;
	if ( maximum === undefined ) return manifest;
	if ( ! Number.isSafeInteger( maximum ) || maximum < 1 || maximum > MAX_WORLD_PACKAGE_BYTES || ! Array.isArray( manifest.assets ) ) throw new Error( 'World package byte budget is invalid' );
	let declaredBytes = 0;
	for ( const asset of manifest.assets ) {
		if ( ! Number.isSafeInteger( asset?.bytes ) || asset.bytes < 0 || declaredBytes > maximum - asset.bytes ) throw new Error( 'World package exceeds its declared byte budget' );
		declaredBytes += asset.bytes;
	}
	return manifest;
}

export function movementParameters( rules ) {
	const movement = rules?.movement ?? DEFAULT_WORLD_MOVEMENT;
	if ( ! movement || ! Number.isFinite( movement.walkSpeed ) || movement.walkSpeed < 0.5 || movement.walkSpeed > 10 || ! Number.isFinite( movement.sprintSpeed ) || movement.sprintSpeed < movement.walkSpeed || movement.sprintSpeed > 15 || ! Number.isFinite( movement.jumpSpeed ) || movement.jumpSpeed < 0 || movement.jumpSpeed > 10 ) {
		throw new Error( 'World movement speeds are outside the supported range' );
	}
	return { walkSpeed: movement.walkSpeed, sprintSpeed: movement.sprintSpeed, jumpSpeed: movement.jumpSpeed };
}

export function playerCapsuleParameters( rules ) {
	const capsule = rules?.playerCapsule ?? DEFAULT_PLAYER_CAPSULE;
	if ( ! capsule || ! Number.isFinite( capsule.radiusMeters ) || capsule.radiusMeters <= 0 || capsule.radiusMeters > 2
		|| ! Number.isFinite( capsule.heightMeters ) || capsule.heightMeters < capsule.radiusMeters * 2 || capsule.heightMeters > 4 ) {
		throw new Error( 'World player capsule dimensions are outside the supported range' );
	}
	return { radiusMeters: capsule.radiusMeters, heightMeters: capsule.heightMeters };
}

// Step height is an authored capability of an avatar or vehicle profile. Missing
// entries deliberately mean no automatic step-up; the engine invents no value.
export function movementProfileParameters( rules ) {
	const profiles = rules?.movementProfiles ?? {};
	if ( ! profiles || typeof profiles !== 'object' || Array.isArray( profiles ) || Object.keys( profiles ).some( key => ! [ 'avatars', 'vehicles' ].includes( key ) ) ) throw new Error( 'World movement profiles are invalid' );
	const result = { avatars: {}, vehicles: {} };
	for ( const category of [ 'avatars', 'vehicles' ] ) {
		const entries = profiles[ category ] ?? {};
		const idPattern = category === 'avatars' ? AVATAR_PROFILE_ID : FEATURE_ID;
		if ( ! entries || typeof entries !== 'object' || Array.isArray( entries ) || Object.keys( entries ).length > 128 ) throw new Error( `World ${category} movement profiles are invalid` );
		for ( const [ id, profile ] of Object.entries( entries ) ) {
			const keys = profile && typeof profile === 'object' && ! Array.isArray( profile ) ? Object.keys( profile ) : [];
			if ( ! idPattern.test( id ) || ! profile || typeof profile !== 'object' || Array.isArray( profile ) || keys.some( key => ! [ 'stepHeightMeters', 'maxWalkableSlopeDegrees' ].includes( key ) ) || ! Object.hasOwn( profile, 'stepHeightMeters' ) || ! Number.isFinite( profile.stepHeightMeters ) || profile.stepHeightMeters < 0 || profile.stepHeightMeters > 1.5 || ( Object.hasOwn( profile, 'maxWalkableSlopeDegrees' ) && ( ! Number.isFinite( profile.maxWalkableSlopeDegrees ) || profile.maxWalkableSlopeDegrees < 0 || profile.maxWalkableSlopeDegrees > 89 ) ) ) throw new Error( `World ${category} movement profile is invalid` );
			result[ category ][ id ] = {
				stepHeightMeters: profile.stepHeightMeters,
				...( Object.hasOwn( profile, 'maxWalkableSlopeDegrees' ) ? { maxWalkableSlopeDegrees: profile.maxWalkableSlopeDegrees } : {} ),
			};
		}
	}
	return result;
}

export function movementProfileSelection( manifest, avatarProfileId, vehicleType = null ) {
	if ( typeof avatarProfileId !== 'string' || ! AVATAR_PROFILE_ID.test( avatarProfileId ) ) throw new Error( 'World movement profile selection has an invalid avatar profile' );
	const vehicleTypes = new Set( ( Array.isArray( manifest?.components ) ? manifest.components : [] )
		.filter( component => worldComponentDescriptor( component?.type )?.vehicle === true )
		.map( component => component.type ) );
	const selectedVehicleType = vehicleType ?? ( vehicleTypes.size === 1 ? vehicleTypes.values().next().value : null );
	return { avatarProfileId, vehicleType: selectedVehicleType && vehicleTypes.has( selectedVehicleType ) ? selectedVehicleType : null };
}

// Vehicle transfer is opt-in because a destination must explicitly accept the
// bundled vehicle simulation and its resource budget.
export function vehiclePolicy( rules ) {
	const policy = rules?.vehiclePolicy ?? DEFAULT_VEHICLE_POLICY;
	if ( ! policy || typeof policy !== 'object' || Array.isArray( policy ) || typeof policy.enabled !== 'boolean' ) throw new Error( 'World vehicle policy is invalid' );
	if ( ! policy.enabled ) {
		if ( Object.keys( policy ).some( ( key ) => key !== 'enabled' ) ) throw new Error( 'Disabled world vehicle policy cannot declare limits' );
		return { enabled: false };
	}
	if ( Object.keys( policy ).some( ( key ) => ! [ 'enabled', 'maxSpeed', 'maxCombinedComplexity', 'allowedCombinations' ].includes( key ) ) || ! Number.isFinite( policy.maxSpeed ) || policy.maxSpeed < 0.5 || policy.maxSpeed > 16 || ! Number.isInteger( policy.maxCombinedComplexity ) || policy.maxCombinedComplexity < 1 || policy.maxCombinedComplexity > 1000000 ) throw new Error( 'World vehicle policy limits are invalid' );
	const allowedCombinations = policy.allowedCombinations;
	if ( allowedCombinations !== undefined && ( ! Array.isArray( allowedCombinations ) || allowedCombinations.length > 128 ) ) throw new Error( 'World vehicle combinations are invalid' );
	const seen = new Set();
	for ( const pair of allowedCombinations || [] ) {
		if ( ! pair || Array.isArray( pair ) || typeof pair !== 'object' || Object.keys( pair ).length !== 2 || ! Object.hasOwn( pair, 'avatarProfileId' ) || ! Object.hasOwn( pair, 'vehicleType' ) || ! AVATAR_PROFILE_ID.test( pair.avatarProfileId ) || ! FEATURE_ID.test( pair.vehicleType ) ) throw new Error( 'World vehicle combination is invalid' );
		const key = `${pair.avatarProfileId}\n${pair.vehicleType}`;
		if ( seen.has( key ) ) throw new Error( 'World vehicle combinations contain a duplicate' );
		seen.add( key );
	}
	return { enabled: true, maxSpeed: policy.maxSpeed, maxCombinedComplexity: policy.maxCombinedComplexity, ...( allowedCombinations === undefined ? {} : { allowedCombinations } ) };
}

export function avatarPolicy( rules ) {
	const policy = rules?.avatarPolicy;
	if ( policy === undefined ) return DEFAULT_AVATAR_POLICY;
	if ( ! policy || typeof policy !== 'object' || Array.isArray( policy ) || Object.keys( policy ).some( key => key !== 'allowedProfiles' ) || ! Array.isArray( policy.allowedProfiles ) || policy.allowedProfiles.length > 128 ) throw new Error( 'World avatar policy is invalid' );
	const seen = new Set();
	for ( const profile of policy.allowedProfiles ) {
		if ( typeof profile !== 'string' || profile.length > 96 || ! AVATAR_PROFILE_ID.test( profile ) || seen.has( profile ) ) throw new Error( 'World avatar policy contains an invalid or duplicate profile' );
		seen.add( profile );
	}
	return { allowedProfiles: policy.allowedProfiles };
}

export function gravityAcceleration( rules ) {
	if ( ! Number.isFinite( rules?.gravity ) || rules.gravity < 0.2 || rules.gravity > 2 ) throw new Error( 'Invalid world gravity multiplier' );
	return 9.81 * rules.gravity;
}
