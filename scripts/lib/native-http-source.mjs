import {readFile} from 'node:fs/promises';
import path from 'node:path';

// The documented native examples are the configuration under qualification.
export async function nativeQualificationSetup(repository) {
    const apache = await readFile(path.join(repository, 'resources/native/apache.conf.example'), 'utf8');
    const php = await readFile(path.join(repository, 'resources/native/php-production.ini.example'), 'utf8');
    return `<<'APACHE_CONFIGURATION'\n${apache.trimEnd()}\nAPACHE_CONFIGURATION\n<<'PHP_CONFIGURATION'\n${php.trimEnd()}\nPHP_CONFIGURATION\n`;
}

export async function sharedVarDirectories(repository) {
    const manifest = JSON.parse(await readFile(path.join(repository, 'resources/native/persistence-v1.json'), 'utf8'));
    if (manifest.profile !== 'yenda-native-shared-state-v1' || !Array.isArray(manifest.sharedVarDirectories) || manifest.sharedVarDirectories.some(name => !/^[a-z-]+$/.test(name))) throw new Error('Unreviewed native persistence manifest.');
    return manifest.sharedVarDirectories;
}

export function adaptApacheSite(source, root, port) {
    if (!source.includes('DocumentRoot /srv/yenda/app/public')) throw new Error('Unexpected native Apache example; review the qualification adapter.');
    return (source.split('</VirtualHost>')[0]+'</VirtualHost>')
        .replace('<VirtualHost *:443>', `<VirtualHost 127.0.0.1:${port}>`)
        .replaceAll('/srv/yenda/app/public', root+'/current/public')
        .replace('ServerName research.example.org', 'ServerName localhost')
        .replace(/SSLCertificateFile .+/, `SSLCertificateFile "${root}/certificate.pem"`)
        .replace(/SSLCertificateKeyFile .+/, `SSLCertificateKeyFile "${root}/key.pem"`)
        .replace(/SetHandler "proxy:unix:[^"\n]+"/, `SetHandler "proxy:unix:${root}/fpm.sock|fcgi://localhost/"`)
        .replaceAll('${APACHE_LOG_DIR}', root)
        // This suite does not connect to the operator's existing WebSocket service.
        .replace(/^    ProxyPass(?:Reverse)? .*\n/gm, '');
}
