<?php

namespace App\Security;

enum LegacyProjectResource: string
{
    case BASE = 'base';
    case METADATA_RECORD = 'metadata-record';
    case TEMPLATE = 'template';
    case METADATA_SET = 'metadata-set';
    case PREFERENCE = 'preference';
}
