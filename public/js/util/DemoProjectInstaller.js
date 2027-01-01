import {executePeTALImport} from './PeTALImportExecutor.js';
import {inspectXMLImportFile, XML_IMPORT_EXPECTED_FORMATS} from './XMLImportInspector.js';
import {getDemoViewMedia, loadDemoProjectPackage} from './DemoProjectPackage.js';

export class DemoProjectInstallError extends Error {
	constructor(code, cause=null) {
		super(code);
		this.name = 'DemoProjectInstallError';
		this.code = code;
		if ( cause ) this.cause = cause;
	}
}

function entryIdentity(entry) {
	if ( entry && typeof entry.uuid === 'string' && entry.uuid.trim() !== '' ) return entry.uuid.trim().toLowerCase();
	let id = entry && Number.isFinite(entry.baseID) ? entry.baseID : (entry && Number.isFinite(entry.id) ? entry.id : null);
	return id === null ? '' : `id:${id}`;
}

function targetFingerprint(groups, tags, importContents, trashContents, groupContents, nestedContents) {
	let section = (name, entries) => `${name}:${(entries || []).map(entryIdentity).filter(Boolean).sort().join(',')}`;
	let parts = [
		section('groups', groups),
		section('tags', tags),
		section('import', importContents),
		section('trash', trashContents),
		section('nested', nestedContents)
	];
	for ( let [identity, contents] of Array.from(groupContents.entries()).sort(([left], [right]) => left.localeCompare(right)) ) {
		parts.push(section(`contents:${identity}`, contents));
	}
	return parts.join('|');
}

function isRecognizablePartialDemo({groups, tags, importContents, trashContents, groupContents, nestedContents}, expectedGraph) {
	let identities = expectedGraph && expectedGraph.identities;
	if ( !identities || typeof identities !== 'object' || (trashContents || []).length > 0 ) return false;
	let expectedGroups = new Set((identities.groups || []).map((uuid) => String(uuid).toLowerCase()));
	let expectedTags = new Set((identities.tags || []).map((uuid) => String(uuid).toLowerCase()));
	let expectedBases = new Set(Object.values(identities).flat().map((uuid) => String(uuid).toLowerCase()));
	let groupsValid = (groups || []).every((entry) => expectedGroups.has(entryIdentity(entry)));
	let tagsValid = (tags || []).every((entry) => expectedTags.has(entryIdentity(entry)));
	let visibleContents = [...(importContents || [])];
	for ( let contents of groupContents.values() ) visibleContents.push(...contents);
	visibleContents.push(...(nestedContents || []));
	let contentsValid = visibleContents.every((entry) => expectedBases.has(entryIdentity(entry)));
	let visibleIdentities = [...(groups || []), ...(tags || []), ...visibleContents].map(entryIdentity).filter(Boolean);
	return groupsValid && tagsValid && contentsValid && visibleIdentities.length > 0;
}

async function inspectNestedContents(manager, roots, expectedGraph) {
	let expectedIdentities = expectedGraph && expectedGraph.identities;
	if ( !expectedIdentities || typeof expectedIdentities !== 'object' ) return [];
	let expectedBases = new Set(Object.values(expectedIdentities).flat().map((uuid) => String(uuid).toLowerCase()));
	let rootUUIDs = Array.from(new Set((roots || []).map(entryIdentity).filter((uuid) => expectedBases.has(uuid))));
	let nested = [];
	for ( let uuid of rootUUIDs ) {
		let base = await manager.getBaseElement(uuid);
		if ( !base || !Array.isArray(base.views) ) continue;
		for ( let content of base.views ) {
			nested.push(content);
			if ( Array.isArray(content && content.layers) ) nested.push(...content.layers);
		}
	}
	return nested;
}

export async function inspectDemoTargetProject(manager, expectedGraph=null) {
	if ( !manager ) return {available: false, isEmpty: false};
	try {
		let [groups, tags, importGroup, trashGroup] = await Promise.all([
			manager.getGroups(),
			typeof manager.getTagGroups === 'function' ? manager.getTagGroups() : Promise.resolve([]),
			manager.getImportGroup(),
			manager.getTrashGroup()
		]);
		let [importContents, trashContents] = await Promise.all([
			importGroup ? manager.getGroupContents(importGroup.id) : Promise.resolve([]),
			trashGroup ? manager.getGroupContents(trashGroup.id) : Promise.resolve([])
		]);
		groups = Array.isArray(groups) ? groups : [];
		tags = Array.isArray(tags) ? tags : [];
		importContents = Array.isArray(importContents) ? importContents : [];
		trashContents = Array.isArray(trashContents) ? trashContents : [];
		let groupContents = new Map();
		for ( let group of [...groups, ...tags] ) {
			let identity = entryIdentity(group);
			if ( !identity || !Number.isFinite(group && group.id) ) continue;
			let contents = await manager.getGroupContents(group.id);
			groupContents.set(identity, Array.isArray(contents) ? contents : []);
		}
		let visibleRoots = [...importContents];
		for ( let contents of groupContents.values() ) visibleRoots.push(...contents);
		let nestedContents = await inspectNestedContents(manager, visibleRoots, expectedGraph);
		let counts = {
			regularGroups: groups.length,
			tags: tags.length,
			importContents: importContents.length,
			trashContents: trashContents.length
		};
		let isEmpty = Object.values(counts).every((count) => count === 0);
		return {
			available: true,
			isEmpty,
			isResumable: !isEmpty && isRecognizablePartialDemo({groups, tags, importContents, trashContents, groupContents, nestedContents}, expectedGraph),
			fingerprint: targetFingerprint(groups, tags, importContents, trashContents, groupContents, nestedContents),
			...counts
		};
	} catch (error) {
		return {available: false, isEmpty: false, error};
	}
}

function countInspection(inspection) {
	return Object.fromEntries((inspection.summaryCounts || []).map((entry) => [entry.key, entry.value]));
}

function validateExpectedGraph(inspection, expectedGraph) {
	if ( !expectedGraph || expectedGraph.profile !== 'yenda-demo-expected-graph-v1' ) return false;
	let actual = countInspection(inspection);
	return Object.entries(expectedGraph.counts || {}).every(([key, value]) => actual[key] === value);
}

async function verifyImportedGraph(manager, manifest) {
	let identities = manifest.expectedGraph && manifest.expectedGraph.identities;
	if ( !identities || typeof identities !== 'object' ) return false;
	for ( let [type, uuids] of Object.entries(identities) ) {
		if ( type === 'groups' || type === 'tags' ) continue;
		for ( let uuid of uuids ) {
			let base = await manager.getBaseElement(uuid).catch(() => null);
			if ( !base || base.uuid !== uuid ) return false;
		}
	}
	let [groups, tags] = await Promise.all([
		manager.getGroups(),
		typeof manager.getTagGroups === 'function' ? manager.getTagGroups() : Promise.resolve([])
	]);
	let groupUUIDs = new Set((groups || []).map((group) => group && group.uuid));
	let tagUUIDs = new Set((tags || []).map((tag) => tag && tag.uuid));
	if ( !(identities.groups || []).every((uuid) => groupUUIDs.has(uuid)) ) return false;
	if ( !(identities.tags || []).every((uuid) => tagUUIDs.has(uuid)) ) return false;
	for ( let uuid of identities.views ) {
		let view = await manager.getBaseElement(uuid).catch(() => null);
		let media = getDemoViewMedia(manifest, uuid);
		if ( !view || !media || view.hash !== media.sha256 ) return false;
	}
	return true;
}

export async function installDemoProject({manager, project=null, packageLoader=loadDemoProjectPackage, onProgress=null}={}) {
	if ( !manager ) throw new DemoProjectInstallError('manager_unavailable');
	let canAdmin = false;
	try { canAdmin = typeof manager.canAdministrateProject === 'function' && manager.canAdministrateProject(); }
	catch (_error) { canAdmin = false; }
	if ( !canAdmin ) throw new DemoProjectInstallError('admin_required');

	let initialState = await inspectDemoTargetProject(manager);
	if ( !initialState.available ) throw new DemoProjectInstallError('target_unavailable');

	let demoPackage;
	try { demoPackage = await packageLoader(); }
	catch (error) { throw new DemoProjectInstallError(error && error.code ? error.code : 'package_unavailable', error); }
	if ( !initialState.isEmpty ) {
		initialState = await inspectDemoTargetProject(manager, demoPackage.manifest.expectedGraph);
		if ( !initialState.available ) throw new DemoProjectInstallError('target_unavailable');
		if ( !initialState.isResumable ) throw new DemoProjectInstallError('target_not_empty');
	}
	let inspection = inspectXMLImportFile({
		xmlText: demoPackage.xmlText,
		expectedFormat: XML_IMPORT_EXPECTED_FORMATS.PETAL,
		companionFiles: demoPackage.companionFiles
	});
	if ( !inspection.isValid || inspection.blockingIssues.length > 0 || inspection.missingLocalAssets.length > 0
		|| inspection.remoteAssetReferences.length > 0 || !validateExpectedGraph(inspection, demoPackage.manifest.expectedGraph)
	) throw new DemoProjectInstallError('package_invalid');

	let finalState = await inspectDemoTargetProject(manager, demoPackage.manifest.expectedGraph);
	if ( !finalState.available ) throw new DemoProjectInstallError('target_unavailable');
	if ( finalState.fingerprint !== initialState.fingerprint ) throw new DemoProjectInstallError('target_changed');

	let execution;
	try {
		execution = await executePeTALImport({
			manager,
			project: project || (typeof manager.getProject === 'function' ? manager.getProject() : null),
			xmlText: demoPackage.xmlText,
			xmlFileName: demoPackage.manifest.projectXml.fileName,
			companionFiles: demoPackage.companionFiles,
			inspection,
			onProgress
		});
	} catch (error) {
		throw new DemoProjectInstallError('import_failed', error);
	}
	if ( !await verifyImportedGraph(manager, demoPackage.manifest) ) throw new DemoProjectInstallError('verification_failed');
	return {manifest: demoPackage.manifest, inspection, execution};
}
