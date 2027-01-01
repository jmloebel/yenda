import {readFile, readdir, mkdir, symlink, copyFile, writeFile, access} from 'node:fs/promises';
import path from 'node:path';
import {adaptApacheSite, nativeQualificationSetup, sharedVarDirectories} from './native-http-source.mjs';

export {nativeQualificationSetup};

export function managedBlock(source, name) {
    const marker = `<<'${name}'\n`;
    const start = source.indexOf(marker);
    const end = source.indexOf(`\n${name}\n`, start + marker.length);
    if (start === -1 || end === -1) throw new Error(`Managed ${name} block is missing; review the qualification adapter.`);
    return source.slice(start + marker.length, end);
}

export async function createNativeHttpRelease(repository, root, name) {
    if (!['a', 'b'].includes(name)) throw new Error('Only disposable A/B releases are supported.');
    const release = path.join(root, 'releases', name);
    await mkdir(release); // Never reuse an existing release.
    for (const entry of ['config', 'src', 'vendor', 'migrations', 'resources', 'composer.json']) {
        const source = path.join(repository, entry);
        await access(source);
        await symlink(source, path.join(release, entry));
    }
    await mkdir(path.join(release, 'var'));
    const names = await sharedVarDirectories(repository);
    for (const required of ['browser-notification-tokens', 'browser-session-revocations', 'security-rate-limits']) {
        if (!names.includes(required)) throw new Error(`Deployment does not share required ${required} storage.`);
    }
    for (const entry of names) {
        await mkdir(path.join(root, 'shared/var', entry), {recursive: true, mode: 0o700});
        await symlink(path.join(root, 'shared/var', entry), path.join(release, 'var', entry));
    }
    await mkdir(path.join(release, 'public'));
    for (const entry of await readdir(path.join(repository, 'public'))) {
        if (entry !== 'index.php') await symlink(path.join(repository, 'public', entry), path.join(release, 'public', entry));
    }
    await copyFile(path.join(repository, 'tests/fixtures/native-http/index.php'), path.join(release, 'public/index.php'));
    await symlink(path.join(repository, 'tests/fixtures/native-http/application.php'), path.join(release, 'qualification.php'));
    return release;
}

export function apacheQualificationSite(setup, root, port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || /["\r\n]/.test(root)) throw new Error('Invalid private Apache fixture address.');
    return adaptApacheSite(managedBlock(setup, 'APACHE_CONFIGURATION'), root, port);
}

/** Exercise the actual Docker routing with local FPM in place of image mod_php. */
export function dockerApacheQualificationSite(source, root, port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || /["\r\n]/.test(root)) throw new Error('Invalid private Apache fixture address.');
    if (!source.includes('DocumentRoot /app/public') || !source.includes('SetHandler application/x-httpd-php')) throw new Error('Unexpected Docker Apache configuration.');
    return source
        .replace('Listen 8080\n', '') // The harness owns its one loopback listener.
        .replace('<VirtualHost *:8080>', `<VirtualHost 127.0.0.1:${port}>\n    SSLEngine on\n    SSLCertificateFile "${root}/certificate.pem"\n    SSLCertificateKeyFile "${root}/key.pem"`)
        .replaceAll('/app/public', root + '/current/public')
        .replace('SetHandler application/x-httpd-php', `SetHandler "proxy:unix:${root}/fpm.sock|fcgi://localhost/"`)
        // FPM needs explicit Authorization forwarding; Docker's mod_php does not.
        .replace('ProxyPreserveHost On', 'ProxyPreserveHost On\n    SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1')
        .replace(/^    ProxyPass(?:Reverse)? .*\n/gm, '') // Never contact installed notifications.
        .replace('ErrorLog /proc/self/fd/2', `ErrorLog "${root}/apache.log"`)
        .replace('CustomLog /proc/self/fd/1 combined', `CustomLog "${root}/access.log" combined`);
}

export async function writeNativeHttpFpm(setup, root) {
    const values = managedBlock(setup, 'PHP_CONFIGURATION').split('\n').map(line => {
        const match = line.match(/^([a-z._]+)\s*=\s*(.+)$/i);
        if (!match) throw new Error('Unexpected managed PHP directive.');
        return `php_admin_value[${match[1]}] = ${match[2]}`;
    });
    const config = path.join(root, 'fpm.conf');
    await writeFile(config, `[global]\npid = ${root}/fpm.pid\nerror_log = ${root}/fpm.log\ndaemonize = no\n[qualification]\nlisten = ${root}/fpm.sock\npm = static\npm.max_children = 4\nclear_env = yes\ncatch_workers_output = yes\nsecurity.limit_extensions = .php\n${values.join('\n')}\nphp_admin_value[session.save_path] = ${root}/shared/sessions\nphp_admin_value[session.save_handler] = files\nphp_admin_value[sys_temp_dir] = ${path.dirname(root)}\n`);
    return config;
}
