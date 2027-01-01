<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Exact profile-v1 policy for future IIIF Presentation 3 `rights` values.
 *
 * Presentation 3 permits machine-actionable rights URIs from Creative Commons,
 * RightsStatements.org and registered extensions. Yenda profile v1 deliberately
 * accepts a narrower, reviewed CC/rightsstatements subset. A policy rejection
 * therefore does not assert that another registered URI is invalid IIIF. The
 * list is never expanded from project data or network content, and stored
 * identifiers are never silently rewritten.
 */
final class PublicationRightsPolicy
{
    public const PROFILE = 'yenda-iiif-rights-v1';

    /** @var list<string> */
    private const ALLOWED = [
        'http://creativecommons.org/publicdomain/zero/1.0/',
        'http://creativecommons.org/publicdomain/mark/1.0/',
        'http://creativecommons.org/licenses/by/4.0/',
        'http://creativecommons.org/licenses/by-sa/4.0/',
        'http://creativecommons.org/licenses/by-nd/4.0/',
        'http://creativecommons.org/licenses/by-nc/4.0/',
        'http://creativecommons.org/licenses/by-nc-sa/4.0/',
        'http://creativecommons.org/licenses/by-nc-nd/4.0/',
        'http://rightsstatements.org/vocab/InC/1.0/',
        'http://rightsstatements.org/vocab/InC-OW-EU/1.0/',
        'http://rightsstatements.org/vocab/InC-EDU/1.0/',
        'http://rightsstatements.org/vocab/InC-RUU/1.0/',
        'http://rightsstatements.org/vocab/NoC-CR/1.0/',
        'http://rightsstatements.org/vocab/NoC-NC/1.0/',
        'http://rightsstatements.org/vocab/NoC-OKLR/1.0/',
        'http://rightsstatements.org/vocab/NoC-US/1.0/',
        'http://rightsstatements.org/vocab/CNE/1.0/',
        'http://rightsstatements.org/vocab/UND/1.0/',
        'http://rightsstatements.org/vocab/NKC/1.0/',
    ];

    /** @return list<string> */
    public function allowedUris(): array
    {
        return self::ALLOWED;
    }

    public function assertAllowed(?string $uri, string $reviewState): void
    {
        if (!in_array($reviewState, ['UNREVIEWED', 'REVIEWED_WITH_RIGHTS', 'REVIEWED_WITHOUT_RIGHTS'], true)) {
            throw PublicationDraftException::invalid('rights_review_state_invalid');
        }
        if ($reviewState === 'UNREVIEWED' && $uri !== null) {
            throw PublicationDraftException::invalid('unreviewed_rights_must_be_empty');
        }
        if ($reviewState === 'REVIEWED_WITHOUT_RIGHTS' && $uri !== null) {
            throw PublicationDraftException::invalid('reviewed_absent_rights_must_be_empty');
        }
        if ($reviewState === 'REVIEWED_WITH_RIGHTS' && ($uri === null || !in_array($uri, self::ALLOWED, true))) {
            throw PublicationDraftException::invalid('rights_uri_not_allowed');
        }
    }
}
