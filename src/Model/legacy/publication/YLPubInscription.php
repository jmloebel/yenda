<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\YLInscription;

final class YLPubInscription extends YLPubObjectContent
{
    public string $base = 'YLInscription';

    public function __construct(YLInscription $inscription, array $metadata = [])
    {
        parent::__construct($inscription, $metadata);
    }
}

?>
