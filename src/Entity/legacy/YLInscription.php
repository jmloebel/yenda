<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylinscription')]
class YLInscription extends YLObjectContent {

    public string $base = "YLInscription";


    public function __construct(?YLObject $object=null, ?string $uuid=null) {
        $this->object = $object;
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }
}
?>