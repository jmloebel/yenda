<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\ManyToOne;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\SerializedName;
use App\Entity\legacy\YLBase;

/**
 * @author Jens-Martin Loebel
 */
class YLQuickInfo {

    protected ?int $baseID = null;
    #[SerializedName('type')]
    protected ?YL_BaseTypes $contentType = null;
    protected string $title = "";
    protected ?string $preview = null;
    protected int $relatedID = 0;
    protected int $count = 0;

    #[SerializedName('uuid')]
    private string $uuid;

    public function __construct(?YLBase $base=null, ?string $uuid=null, string $title="", ?string $preview=null, int $count=0, int $relatedID=0) {
        $this->baseID = $base->getId();
        $this->contentType = $this->baseToContentType($base);
        $this->title = $title;
        $this->preview = $preview;
        $this->count = $count;
        $this->relatedID = $relatedID;
        $this->uuid = $base->getUUID();
    }

    public static function baseToContentType(YLBase $base):YL_BaseTypes {
        $type = null;

        if ($base instanceof YLGroup) {
            $type = YL_BaseTypes::HIGroup;
        } else if ($base instanceof YLInscription) {
            $type = YL_BaseTypes::HIInscription;
        } else if ($base instanceof YLLayer) {
            $type = YL_BaseTypes::HILayer;
        } else if ($base instanceof YLLightTable) {
            $type = YL_BaseTypes::HILightTable;
        } else if ($base instanceof YLObject) {
            $type = YL_BaseTypes::HIObject;
        } else if ($base instanceof YLText) {
            $type = YL_BaseTypes::HIText;
        } else if ($base instanceof YLURL) {
            $type = YL_BaseTypes::HIURL;
        } else if ($base instanceof YLView) {
            $type = YL_BaseTypes::HIView;
        }

        return $type;
    }

    public function getBaseID():?int {
        return $this->baseID;
    }

    public function setBaseID(?int $baseID):void {
        $this->baseID = $baseID;
    }

    public function getContentType():?YL_BaseTypes {
        return $this->contentType;
    }

    public function setContentType(?YL_BaseTypes $contentType):void {
        $this->contentType = $contentType;
    }

    public function getTitle():string {
        return $this->title;
    }

    public function setTitle(string $title):void {
        $this->title = $title;
    }

    public function getPreview():?string {
        return $this->preview;
    }

    public function setPreview(?string $preview):void {
        $this->preview = $preview;
    }

    public function getRelatedID():int {
        return $this->relatedID;
    }

    public function setRelatedID(int $relatedID):void {
        $this->relatedID = $relatedID;
    }

    public function getCount():int {
        return $this->count;
    }

    public function setCount(int $count):void {
        $this->count = $count;
    }

    #[SerializedName('uuid')]
    public function getUUID():string {
        if ( $this->uuid == null ) return "";
        return $this->uuid;
    }

    public function setUUID(string $uuid):void {
        $this->uuid = $uuid;
    }

}
?>
