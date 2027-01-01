<?php
namespace App\Entity\legacy;

use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\InheritanceType;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Ramsey\Uuid\Uuid;
use App\Entity\legacy\YLBase;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'yllighttable')]
class YLLightTable extends YLBase {

    #[Column(name:"title", type:'string')]
    protected string $title;

    #[Column(name:"xml", nullable: false, type:'text', length: 256000)]
    protected string $xml;

    public string $base = "YLLightTable";

    public function __construct(?string $title=null, ?string $xml=null, ?string $uuid=null) {
        $this->title = $title ?? '';
        $this->xml = $xml ?? '';
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getTitle():string {
        if (!isset($this->title)) $this->title = '';
        return $this->title;
    }

    public function setTitle(string $title):void {
        $this->title = $title;
    }

    public function getXml():string {
        if (!isset($this->xml)) $this->xml = '';
        return $this->xml;
    }

    public function setXml(string $xml):void {
        $this->xml = $xml;
    }
}
?>
