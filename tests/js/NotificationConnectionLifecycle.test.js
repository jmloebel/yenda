import assert from 'node:assert/strict';
import test from 'node:test';
import LegacyNotificationConnection from '../../public/js/util/LegacyNotificationConnection.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLProject from '../../public/js/model/YLProject.js';

function primitives() {
	const timers = new Map(), sockets = [], events = [];
	let id = 0, token = 'session:first';
	class Socket {
		static OPEN = 1;
		constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
		open() { this.readyState = 1; this.onopen?.(); }
		send(value) { if (this.failSend) throw new Error('offline'); this.sent.push(JSON.parse(value)); }
		close() { this.readyState = 3; this.onclose?.({code: 1000}); }
		closed(code = 1006) { this.readyState = 3; this.onclose?.({code}); }
		message(payload) { this.onmessage?.({data: JSON.stringify(payload)}); }
	}
	const connection = new LegacyNotificationConnection({url: 'ws://localhost/api/legacy/notification',
		credentials: () => token, receive: event => events.push(JSON.parse(event.data)), Socket,
		schedule: (fn, delay) => {timers.set(++id, {fn, delay}); return id;},
		cancel: id => timers.delete(id), random: () => 1});
	const tick = () => { const [id, timer] = [...timers][0]; timers.delete(id); timer.fn(); return timer.delay; };
	return {connection, sockets, timers, events, tick, Socket, token(value) {token = value;}};
}

test('notification reconnect backoff is single-flight, capped and reset by current-project delivery', () => {
	const f = primitives(), c = f.connection;
	c.send('subscribe-project', 1);
	f.sockets[0].open();
	for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
		const socket = f.sockets.at(-1), oldClose = socket.onclose;
		socket.closed(); oldClose({code: 1006});
		assert.equal(f.timers.size, 1);
		assert.equal(f.tick(), delay);
		f.sockets.at(-1).open();
		assert.equal(f.sockets.at(-1).sent[0].projectID, 1);
	}
	f.sockets.at(-1).onmessage({data: 'not-json'});
	f.sockets.at(-1).message(null);
	f.sockets.at(-1).message({projectID: 2, message: 'update-element'});
	assert.equal(f.events.length, 0); assert.equal(c.attempt, 5);
	f.sockets.at(-1).message({projectID: 1, message: 'project-subscribers'});
	assert.equal(f.events.length, 1); assert.equal(c.attempt, 0);
	f.sockets.at(-1).closed(); assert.equal(f.tick(), 1000);
	c.stop(); assert.equal(f.timers.size, 0);
});

test('connecting switches, token rotation and stale callbacks cannot replay another subscription', () => {
	const f = primitives(), c = f.connection;
	c.send('subscribe-project', 1);
	const old = f.sockets[0], open = old.onopen, message = old.onmessage, close = old.onclose;
	c.send('custom-message', 1, {value: 'old'});
	f.token('session:renewed'); c.send('subscribe-project', 2);
	open(); message({data: JSON.stringify({projectID: 1})}); close({code: 1006});
	assert.equal(old.sent.length, 0); assert.equal(f.events.length, 0);
	f.sockets[1].open();
	assert.deepEqual(f.sockets[1].sent, [{credentials: 'session:renewed', request: 'subscribe-project', projectID: 2}]);
	f.sockets[1].closed();
	const staleTimer = [...f.timers.values()][0].fn;
	c.send('subscribe-project', 3); staleTimer();
	assert.equal(f.sockets.length, 3); assert.equal(c.projectID, 3);
	f.token('session:newest'); f.sockets[2].open();
	assert.equal(f.sockets[2].sent[0].credentials, 'session:newest');
	c.stop(); assert.equal(f.timers.size, 0);
});

test('unsubscribe and stop cancel pending retries without opening an idle socket', () => {
	const f = primitives(), c = f.connection;
	c.send('subscribe-project', 0); assert.equal(f.sockets.length, 0);
	c.send('subscribe-project', 1); f.sockets[0].open();
	c.send('subscribe-project', 0);
	assert.equal(f.sockets[0].sent[1].projectID, 0); assert.equal(c.socket, null);
	assert.equal(f.timers.size, 0);
	c.send('subscribe-project', 1); f.sockets[1].closed();
	const pending = [...f.timers.values()][0].fn;
	c.stop(); pending(); assert.equal(f.sockets.length, 2); assert.equal(f.timers.size, 0);
});

test('policy/protocol refusals do not retry or log the user out; deliberate fresh subscription can resume', () => {
	for (const code of [1002, 1003, 1007, 1008, 1009]) {
		const f = primitives(), c = f.connection;
		c.send('subscribe-project', 1); f.sockets[0].open(); f.sockets[0].closed(code);
		assert.equal(c.blocked, true); assert.equal(f.timers.size, 0);
		assert.equal(c.send('custom-message', 1), false);
		f.token('session:reauthenticated'); c.send('subscribe-project', 2); f.sockets[1].open();
		assert.equal(f.sockets[1].sent[0].credentials, 'session:reauthenticated');
		c.stop();
	}
});

test('stalled handshake, constructor/send failures and unavailable credentials are bounded', () => {
	const f = primitives(), c = f.connection;
	c.send('subscribe-project', 1);
	assert.equal(f.tick(), 15000); assert.equal(f.sockets[0].readyState, 3);
	assert.equal(f.tick(), 1000);
	f.sockets[1].failSend = true; f.sockets[1].open();
	assert.equal(f.timers.size, 1); assert.equal(f.tick(), 2000);
	f.token(null); f.sockets[2].open();
	assert.equal(c.projectID, 0); assert.equal(f.timers.size, 0);
	f.token('session:valid');
	c.Socket = class { constructor() {throw new Error('unavailable');} };
	c.send('subscribe-project', 1); assert.equal(f.tick(), 1000);
	assert.equal(f.timers.size, 1); c.stop();
	c.Socket = undefined; assert.doesNotThrow(() => c.send('subscribe-project', 1));
	assert.equal(f.timers.size, 0); c.stop();
});

test('unsent extension messages are bounded, credential-free and never replayed after disconnect', () => {
	const f = primitives(), c = f.connection;
	for (const value of [-1, NaN, '1', null]) assert.equal(c.send('subscribe-project', value), false);
	c.send('subscribe-project', 1);
	assert.equal(c.send('custom-message', 2), false);
	for (let i = 0; i < 32; i++) assert.equal(c.send('custom-message', 1, {i}), true);
	assert.equal(c.send('custom-message', 1), false);
	assert.equal(JSON.stringify(c.queue).includes('session:'), false);
	f.token('session:at-send'); f.sockets[0].open();
	assert.equal(f.sockets[0].sent.length, 33);
	assert.ok(f.sockets[0].sent.every(value => value.credentials === 'session:at-send'));
	f.sockets[0].closed(); f.tick(); f.sockets[1].open();
	assert.equal(f.sockets[1].sent.length, 1); c.stop();
});

test('default scheduling preserves the browser timer receiver on strict Window implementations', context => {
	const previousSet = globalThis.setTimeout, previousClear = globalThis.clearTimeout;
	const pending = new Map(); let id = 0;
	globalThis.setTimeout = function(callback, delay) {
		assert.equal(this, globalThis, 'Firefox requires the Window timer receiver');
		pending.set(++id, {callback, delay}); return id;
	};
	globalThis.clearTimeout = function(id) {
		assert.equal(this, globalThis, 'clearTimeout requires its Window receiver too'); pending.delete(id);
	};
	context.after(() => {globalThis.setTimeout = previousSet; globalThis.clearTimeout = previousClear;});
	const f = primitives();
	const c = new LegacyNotificationConnection({url: 'ws://localhost', credentials: () => 'session:valid', receive() {}, Socket: f.Socket});
	c.send('subscribe-project', 1);
	assert.equal(pending.size, 1);
	f.sockets[0].open(); assert.equal(pending.size, 0);
	f.sockets[0].closed(); assert.equal(pending.size, 1);
	const [timerID, timer] = [...pending][0]; pending.delete(timerID); timer.callback();
	assert.equal(f.sockets.length, 2); assert.equal(pending.size, 1);
	c.stop(); assert.equal(pending.size, 0);
});

test('service manager shares lifecycle cleanup across project leave, refresh, reauthentication and reset', context => {
	const f = primitives(), previous = globalThis.WebSocket;
	globalThis.WebSocket = f.Socket;
	const manager = Object.create(YLServiceManager.prototype);
	context.after(() => {manager._notificationConnection?.stop(); globalThis.WebSocket = previous;});
	Object.assign(manager, {_notificationURL: 'ws://localhost/api/legacy/notification', _state: 2,
		_browserSessionActive: true, _browserNotificationToken: 'first', _username: 'reader',
		_project: new YLProject({id: 1, defLang: {id: 'de'}, languages: [], metadata: [], preferences: [], templates: []}),
		_projectRoles: new Map(), _projectUsers: new Map(), _projectUserRoles: new Map(),
		_thumbnailCache: new Map(), _projectColors: [], _projectPolygons: []});
	manager.sendNotification('subscribe-project', 1); f.sockets[0].open();
	assert.equal(manager.notificationSocket, f.sockets[0]);
	f.sockets[0].closed(1008);
	assert.equal(manager.isBrowserSessionActive(), true);
	manager._applyRefreshedBrowserSession({csrfToken: 'new-csrf', notificationToken: 'new-token'});
	f.sockets[1].open(); assert.equal(f.sockets[1].sent[0].credentials, 'session:new-token');
	assert.equal(manager.leaveProject(), true); assert.equal(manager.notificationSocket, null);
	assert.equal(f.sockets[1].sent[1].projectID, 0);
	manager._state = 2;
	manager._project = new YLProject({id: 2, defLang: {id: 'de'}, languages: [], metadata: [], preferences: [], templates: []});
	manager.sendNotification('subscribe-project', 2); f.sockets[2].open();
	manager._requireReauthentication({status: 401});
	assert.equal(manager.notificationSocket, null); assert.equal(manager._notificationConnection.projectID, 0);
	assert.equal(manager._browserNotificationToken, '');
	manager._resetSessionState(); assert.equal(manager._state, 0);
	manager.sendNotification('subscribe-project', 2); assert.equal(f.sockets.length, 3);
});
