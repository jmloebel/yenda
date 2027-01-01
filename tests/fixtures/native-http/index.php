<?php
declare(strict_types=1);

// Copied only into the private test release. Never installed in public/.
require dirname(__DIR__).'/qualification.php';
[$kernel] = nativeHttpQualification(dirname(__DIR__));
$request = Symfony\Component\HttpFoundation\Request::createFromGlobals();
$response = $kernel->handle($request);
$response->headers->set('X-Yenda-Qualification-Release', basename(dirname(__DIR__)));
$response->headers->set('X-Yenda-Qualification-SAPI', PHP_SAPI);
$response->send();
$kernel->terminate($request, $response);
