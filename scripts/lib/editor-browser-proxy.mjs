// Test-only, loopback-only gateway for the disposable editor qualification.
// This is not a deployable reverse proxy and never accepts upstream URLs.
import {createServer, request} from 'node:http';

export async function createEditorBrowserProxy({httpPort, websocketPort}) {
    for (const port of [httpPort, websocketPort]) {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Unprivileged loopback ports required.');
    }
    const sockets = new Set();
    let origin;
    const remember = socket => {
        if (sockets.has(socket)) return;
        sockets.add(socket);
        socket.on('error', () => socket.destroy());
        socket.once('close', () => sockets.delete(socket));
    };
    const failUpgrade = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const server = createServer((incoming, outgoing) => {
        if (incoming.headers.host !== origin.slice('http://'.length)) {outgoing.writeHead(421).end(); return;}
        const upstream = request({host: '127.0.0.1', port: httpPort, path: incoming.url, method: incoming.method,
            headers: incoming.headers}, response => {outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing);});
        upstream.on('socket', remember);
        upstream.on('error', () => {if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end();});
        incoming.on('aborted', () => upstream.destroy());
        outgoing.on('close', () => upstream.destroy());
        upstream.setTimeout(30000, () => upstream.destroy());
        incoming.pipe(upstream);
    });
    server.on('connection', remember);
    server.on('upgrade', (incoming, client, head) => {
        if (incoming.url !== '/api/legacy/notification' || incoming.method !== 'GET') {failUpgrade(client, '404 Not Found'); return;}
        if (incoming.headers.host !== origin.slice('http://'.length)
            || (incoming.headers.origin && incoming.headers.origin !== origin)) {failUpgrade(client, '403 Forbidden'); return;}
        const upstream = request({host: '127.0.0.1', port: websocketPort, path: incoming.url,
            method: 'GET', headers: incoming.headers});
        upstream.on('socket', remember);
        client.once('close', () => upstream.destroy());
        upstream.setTimeout(5000, () => upstream.destroy());
        upstream.on('error', () => {if (!client.destroyed) failUpgrade(client, '502 Bad Gateway');});
        upstream.on('response', response => {response.resume(); failUpgrade(client, '502 Bad Gateway');});
        upstream.on('upgrade', (response, remote, remoteHead) => {
            if (client.destroyed) {remote.destroy(); return;}
            remember(remote); remote.setTimeout(0);
            client.write('HTTP/1.1 101 Switching Protocols\r\n' + response.rawHeaders.reduce((all, value, index, headers) =>
                index % 2 ? all : all + value + ': ' + headers[index + 1] + '\r\n', '') + '\r\n');
            if (remoteHead.length) client.write(remoteHead);
            if (head.length) remote.write(head);
            remote.on('error', () => client.destroy()); client.on('error', () => remote.destroy());
            remote.on('close', () => client.destroy()); client.on('close', () => remote.destroy());
            client.pipe(remote); remote.pipe(client);
        });
        upstream.end();
    });
    await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
    origin = `http://127.0.0.1:${server.address().port}`;
    return {origin, close: async () => {
        const stopped = new Promise(resolve => server.close(resolve));
        for (const socket of sockets) socket.destroy();
        await stopped;
    }};
}
