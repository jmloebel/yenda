// Ephemeral, instance-local form state. Never writes research content to browser storage.
export default class PublicationFormDrafts {
	constructor() { this.entries = new Map(); }
	clear() { this.entries.clear(); }
	get dirty() { return [...this.entries.values()].filter(entry => this._changed(entry)); }
	_changed(entry) { return JSON.stringify(entry.values) !== JSON.stringify(entry.baseline); }
	_values(form) {
		return Object.fromEntries([...form.querySelectorAll('[name]')].map(node => [node.name, node.value]));
	}
	bind(form, key, {save, changed, isCurrent}) {
		const initial = this._values(form);
		const previous = this.entries.get(key);
		const entry = previous && this._changed(previous) ? previous : {baseline: initial, values: initial};
		Object.assign(entry, {key, form, save});
		this.entries.set(key, entry);
		for (const node of form.querySelectorAll('[name]')) {
			if (Object.hasOwn(entry.values, node.name)) node.value = entry.values[node.name];
		}
		const capture = () => {
			if (!isCurrent() || this.entries.get(key) !== entry || entry.form !== form) return;
			entry.values = this._values(form);
			changed();
		};
		form.addEventListener('input', capture);
		form.addEventListener('change', capture);
		return entry;
	}
	async save(key) {
		const entry = this.entries.get(key);
		if (!entry || !this._changed(entry)) return true;
		// Validate even when another stage has detached this form.
		if (!entry.form.checkValidity()) return false;
		const submitted = {...entry.values};
		if (!await entry.save(submitted)) return false;
		if (this.entries.get(key) === entry) entry.baseline = submitted;
		return true;
	}
}
