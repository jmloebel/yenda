// Transport only: credentials, project authority and notification handling stay
// with YLServiceManager. Nothing is persisted and missed events are not replayed.
export default class LegacyNotificationConnection {
	constructor({url, credentials, receive, Socket = globalThis.WebSocket,
		schedule = (callback, delay) => globalThis.setTimeout(callback, delay),
		cancel = id => globalThis.clearTimeout(id), random = Math.random}) {
		Object.assign(this, {url, credentials, receive, Socket, schedule, cancel, random});
		this.socket = null;
		this.projectID = 0;
		this.queue = [];
		this.attempt = 0;
		this.retryTimer = null;
		this.connectTimer = null;
		this.blocked = false;
		this.generation = 0;
	}

	send(type, projectID = 0, data = null) {
		if ( type === 'subscribe-project' ) {
			if ( !Number.isSafeInteger(projectID) || projectID < 0 ) return false;
			if ( projectID === 0 && this.socket && this.socket.readyState === this.Socket.OPEN ) {
				this._write({type, projectID, data});
			}
			this.stop();
			if ( projectID === 0 ) return true;
			this.projectID = projectID;
			this._open();
			return true;
		}
		if ( !this.projectID || projectID !== this.projectID || this.blocked ) return false;
		const request = {type, projectID, data};
		if ( this.socket && this.socket.readyState === this.Socket.OPEN ) return this._write(request);
		// Only unsent, current-project messages; never cache serialized credentials.
		if ( this.queue.length >= 32 ) return false;
		this.queue.push(request);
		return true;
	}

	stop() {
		this.generation++;
		this.projectID = 0;
		this.blocked = false;
		this.attempt = 0;
		this.queue.length = 0;
		this._clearTimer('retryTimer');
		this._disconnect();
	}

	_clearTimer(name) {
		if ( this[name] !== null ) this.cancel(this[name]);
		this[name] = null;
	}

	_disconnect() {
		this._clearTimer('connectTimer');
		const socket = this.socket;
		this.socket = null; // Invalidate callbacks before close, including synchronous adapters.
		if ( socket ) {
			socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
			try { socket.close(); } catch (_) {}
		}
	}

	_retry() {
		if ( !this.projectID || this.blocked || this.retryTimer !== null || typeof this.Socket !== 'function' ) return;
		const delay = Math.min(30000, 1000 * 2 ** this.attempt) * (0.8 + this.random() * 0.2);
		this.attempt = Math.min(this.attempt + 1, 5);
		const generation = this.generation;
		this.retryTimer = this.schedule(() => {
			if ( generation !== this.generation ) return;
			this.retryTimer = null;
			this._open();
		}, delay);
	}

	_write({type, projectID, data}) {
		const credentials = this.credentials();
		if ( !credentials ) { this.stop(); return false; }
		try {
			const request = {credentials, request: type, projectID};
			if ( data !== null && data !== undefined ) request.data = data;
			this.socket.send(JSON.stringify(request));
			return true;
		} catch (_) {
			this.queue.length = 0;
			this._disconnect();
			this._retry();
			return false;
		}
	}

	_open() {
		if ( !this.projectID || this.blocked || this.socket || typeof this.Socket !== 'function' ) return;
		if ( !this.credentials() ) { this.stop(); return; }
		let socket;
		try { socket = new this.Socket(this.url); }
		catch (_) { this._retry(); return; }
		this.socket = socket;
		this.connectTimer = this.schedule(() => {
			if ( this.socket !== socket ) return;
			this._disconnect();
			this._retry();
		}, 15000);
		socket.onopen = () => {
			if ( this.socket !== socket ) return;
			this._clearTimer('connectTimer');
			if ( !this._write({type: 'subscribe-project', projectID: this.projectID}) ) return;
			while ( this.queue.length && this.socket === socket ) {
				if ( !this._write(this.queue.shift()) ) break;
			}
		};
		socket.onmessage = event => {
			if ( this.socket !== socket ) return;
			let payload;
			try { payload = JSON.parse(event.data); } catch (_) { return; }
			if ( !payload || Number(payload.projectID) !== this.projectID ) return;
			// Opening alone is not success: a server may immediately refuse access.
			this.attempt = 0;
			this.receive(event);
		};
		socket.onclose = event => {
			if ( this.socket !== socket ) return;
			this._disconnect();
			this.queue.length = 0;
			// Policy/protocol refusal needs deliberate resubscription or fresh credentials.
			this.blocked = [1002, 1003, 1007, 1008, 1009].includes(event.code);
			this._retry();
		};
		socket.onerror = () => {}; // Browsers follow errors with close; connecting has a watchdog.
	}
}
