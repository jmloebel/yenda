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
#[Table(name: 'yltext')]
class YLText extends YLBase {

    public string $base = "YLText";

    public function __construct(?string $uuid=null) {
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

}
?>