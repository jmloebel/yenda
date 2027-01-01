<?php

declare(strict_types=1);

// PHP's built-in server does not reliably expose inherited process variables
// through $_SERVER on every platform. Mirror only the test harness variables
// before Symfony Runtime reads them; this file is never part of public routing.
foreach ([
    'APP_ENV', 'APP_DEBUG', 'APP_SECRET', 'DATABASE_URL', 'LOCK_DSN',
    'YENDA_STORAGE_DIR', 'YENDA_CANONICAL_ORIGIN',
	'YENDA_PUBLICATION_ENABLED', 'YENDA_PUBLIC_IIIF_ENABLED',
    'YENDA_PUBLICATION_ORIGIN', 'YENDA_PUBLICATION_STORAGE_DIR',
    'YENDA_PUBLICATION_MIN_FREE_BYTES',
] as $name) {
    $value = getenv($name);
    if (is_string($value)) {
        $_SERVER[$name] = $_ENV[$name] = $value;
    }
}

return require dirname(__DIR__, 2).'/public/index.php';
