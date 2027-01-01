<?php
namespace App\Entity\legacy;

enum YL_BaseTypes: string {
    case HIGroup = 'HIGroup';
    case HIInscription = 'HIInscription';
    case HILayer = 'HILayer';
    case HIObject = 'HIObject';
    case HIText = 'HIText';
    case HIURL = 'HIURL';
    case HILightTable = 'HILightTable';
    case HIView = 'HIView';
    case HIRepositoryItem = 'HIRepositoryItem';
}

?>