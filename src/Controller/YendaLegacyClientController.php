<?php
namespace App\Controller;

use App\Service\DockerRuntimeReadiness;
use App\Service\DockerSetupPageRenderer;
use Symfony\Component\HttpFoundation\RedirectResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;

class YendaLegacyClientController
{
    private const DEVELOPMENT_ENVIRONMENTS = ['dev', 'test'];
    private const LOOPBACK_HOSTS = ['localhost', '127.0.0.1'];
    private const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'];

    public function __construct(
        private readonly string $environment,
        private readonly string $debugAutoLoginUsername,
        private readonly string $debugAutoLoginPassword,
        private readonly bool $publicationEnabled = false,
        private readonly bool $researchAssistanceEnabled = false,
        private readonly ?DockerRuntimeReadiness $dockerReadiness = null,
        private readonly ?DockerSetupPageRenderer $dockerSetupPage = null,
    ) {
    }

    public function init(Request $request): Response
    {
        if ($this->dockerReadiness?->isDockerMode()) {
            $runtime = $this->dockerReadiness->probe();
            if (in_array($runtime['state'], ['unclaimed', 'claimable', 'provisioning', 'recovery_required', 'incompatible'], true)) {
                return ($this->dockerSetupPage ?? new DockerSetupPageRenderer())->render();
            }
            if ($runtime['state'] === 'unavailable') {
                return new Response('Yenda is temporarily unavailable.', Response::HTTP_SERVICE_UNAVAILABLE, [
                    'Cache-Control' => 'no-store, max-age=0',
                    'Retry-After' => '5',
                ]);
            }
        }

        $debugAutoLogin = $this->getDebugAutoLogin($request);
        $runtimeConfig = [];
        if ($this->dockerReadiness?->isDockerMode()) {
            $runtimeConfig['selfHosting'] = true;
        }
        if ($this->publicationEnabled) {
            $runtimeConfig['publicationEnabled'] = true;
        }
        if ($this->researchAssistanceEnabled) {
            $runtimeConfig['researchAssistanceEnabled'] = true;
        }
        $debugBrowserScript = '';
        if ($debugAutoLogin !== null) {
            $runtimeConfig['debug'] = true;
            $runtimeConfig['debugAutoLogin'] = $debugAutoLogin;
            $debugBrowserScript = '<script src="libs/jquery-migrate.min.js"></script>';
        }
        $runtimeConfigScript = $runtimeConfig === []
            ? ''
            : sprintf(
                '<script>window.YendaRuntimeConfig = %s;</script>',
                json_encode(
                    $runtimeConfig,
                    JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT,
                ),
            );

        $response = new Response(
            <<<HTML
            <!DOCTYPE html>
            <html lang="de">
            <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">

                <title>Yenda::Editor</title>

                <link rel="stylesheet" href="libs/fontawesome/css/all.min.css">
                <link rel="stylesheet" href="libs/fontawesome/css/v4-shims.min.css">
                <link rel="stylesheet" href="libs/fontawesome/css/v5-font-face.min.css">
                <link rel="stylesheet" href="libs/jquery-ui.min.css">
                <link rel="stylesheet" href="libs/bootstrap.min.css">
                <link rel="stylesheet" href="css/yleditor.css">
                <link rel="stylesheet" href="libs/summernote/summernote-bs5.min.css">
                <link rel="stylesheet" href="libs/leaflet/leaflet.css">

                <script src="libs/jquery.min.js"></script>
                {$debugBrowserScript}
                <script src="libs/jquery-ui.min.js"></script>
                <script src="libs/bootstrap.bundle.min.js"></script>
                <script src="libs/split-grid.min.js"></script>
                <script src="js/vendor/SummernoteJQuery4Compat.js"></script>
                <script src="libs/summernote/summernote-bs5.min.js"></script>
                <script src="libs/summernote/lang/summernote-de-DE.min.js"></script>
                <script src="libs/leaflet/leaflet.js"></script>
                <script src="libs/leaflet/plugins/leaflet.editable.js"></script>
                <script src="libs/leaflet/plugins/path.drag.js"></script>
                <script src="libs/leaflet/plugins/leaflet.control.custom.js"></script>
                {$runtimeConfigScript}
                <script type="module" src="js/YLEditor.js"></script>
            </head>
            <body></body>
            </html>
            HTML,
        );

        if ($debugAutoLogin !== null) {
            $response->headers->set('Cache-Control', 'no-store, private');
        }

        return $response;
    }

    public function redirectSysop(): RedirectResponse
    {
        return new RedirectResponse('/sysop/', Response::HTTP_PERMANENTLY_REDIRECT);
    }

    /** @return array{username: string, password: string}|null */
    private function getDebugAutoLogin(Request $request): ?array
    {
        if (!in_array($this->environment, self::DEVELOPMENT_ENVIRONMENTS, true)) {
            return null;
        }

        if (!in_array(strtolower($request->getHost()), self::LOOPBACK_HOSTS, true)) {
            return null;
        }

        if (!in_array($request->getClientIp(), self::LOOPBACK_ADDRESSES, true)) {
            return null;
        }

        $username = trim($this->debugAutoLoginUsername);
        if ($username === '' || $this->debugAutoLoginPassword === '') {
            return null;
        }

        return [
            'username' => $username,
            'password' => $this->debugAutoLoginPassword,
        ];
    }
}
