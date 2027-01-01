<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylurl')]
class YLURL extends YLBase {

    #[Column(name:"url", type:'text', nullable: false, length: 65534)]
    protected string $url;

    #[Column(name:"title",type:'text', nullable: false, length: 65534)]
    protected string $title;

    #[Column(name:"lastaccess", type:'text', nullable: false, length: 65534)]
    protected string $lastAccess;

    public string $base = "YLURL";

    public function __construct(?string $url=null, ?string $title=null, ?string $lastAccess=null, ?string $uuid=null) {
        $this->url = $url ?? '';
        $this->title = $title ?? '';
        $this->lastAccess = $lastAccess ?? '';
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getUrl():string {
        return $this->url;
    }

    public function setUrl(string $url):void {
        $this->url = $url;
    }

    public function getTitle():string {
        return $this->title;
    }

    public function setTitle(string $title):void {
        $this->title = $title;
    }

    public function getLastAccess():string {
        return $this->lastAccess;
    }

    public function setLastAccess(string $lastAccess):void {
        $this->lastAccess = $lastAccess;
    }

}
?>