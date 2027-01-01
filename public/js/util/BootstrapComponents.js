function getElement(target) {
	if ( target && target.jquery ) return target[0] || null;
	return target || null;
}

function getBootstrapComponent(name) {
	let component = globalThis.bootstrap && globalThis.bootstrap[name];
	if ( !component ) throw new Error('Bootstrap component is unavailable: ' + name);
	return component;
}

export function showModal(target, options={}) {
	let element = getElement(target);
	if ( !element ) return null;
	let Modal = getBootstrapComponent('Modal');
	let modal = Modal.getOrCreateInstance(element, options);
	modal.show();
	return modal;
}

export function hideModal(target) {
	let element = getElement(target);
	if ( !element ) return;
	let Modal = getBootstrapComponent('Modal');
	let modal = Modal.getInstance(element);
	if ( modal ) modal.hide();
}

export function toggleCollapse(target) {
	let element = getElement(target);
	if ( !element ) return null;
	let Collapse = getBootstrapComponent('Collapse');
	let collapse = Collapse.getOrCreateInstance(element, {toggle: false});
	collapse.toggle();
	return collapse;
}

export function showToast(target, options={}) {
	let element = getElement(target);
	if ( !element ) return null;
	let Toast = getBootstrapComponent('Toast');
	let toast = Toast.getOrCreateInstance(element, options);
	toast.show();
	return toast;
}

export function disposeToast(target) {
	let element = getElement(target);
	if ( !element ) return;
	let Toast = getBootstrapComponent('Toast');
	let toast = Toast.getInstance(element);
	if ( toast ) toast.dispose();
}
