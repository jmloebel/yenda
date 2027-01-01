<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'yllayer')]
class YLLayer extends YLBase {

    #[Column(name:"red", type:'integer')]
    protected int $red;
    
    #[Column(name:"green", type:'integer')]
    protected int $green;
    
    #[Column(name:"blue", type:'integer')]
    protected int $blue;
    
    #[Column(name:"opacity", type:'float')]
    protected float $opacity;

    #[Ignore]
    #[ManyToOne(targetEntity: YLView::class, cascade: ['persist'], inversedBy: 'layers')]
    #[JoinColumn(name: 'VIEW_id', nullable: false)]
    protected YLView $view;

    #[Ignore]
    #[OneToOne(targetEntity: YLBase::class)]
    #[JoinColumn(name: 'LINK_id', referencedColumnName: 'id', nullable: true)]
    protected YLBase|null $link = null;

    #[Column(name:"polygons", type:"text", length: 256000, nullable: false)]
    protected string $polygons;

    protected YLQuickInfo $linkInfo; // link info property for client

    public string $base = "YLLayer";

    public function __construct(?YLView $view=null, int $red=0, int $green=0, int $blue=0, float $opacity=1, ?string $uuid=null, string $polygons="") {
        parent::__construct();
        $this->polygons = $polygons;
        $this->red = $red;
        $this->green = $green;
        $this->blue = $blue;
        $this->opacity = $opacity;

        $this->view = $view;
        if ($view !== null) {
            $this->view->getLayers()->add($this);
        }
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getRed():int {
        return $this->red;
    }

    public function setRed(int $red):void {
        $this->red = $red;
    }

    public function getGreen():int {
        return $this->green;
    }

    public function setGreen(int $green):void {
        $this->green = $green;
    }

    public function getBlue():int {
        return $this->blue;
    }

    public function setBlue(int $blue):void {
        $this->blue = $blue;
    }

    public function getOpacity():float {
        return $this->opacity;
    }

    public function setOpacity(float $opacity):void {
        $this->opacity = $opacity;
    }

    public function getPolygons():string {
        return $this->polygons;
    }

    public function setPolygons(string $polygons):void {
        $this->polygons = $polygons;
    }

    public function getView():YLView {
        return $this->view;
    }

    public function hasView(): bool {
        return isset($this->view);
    }

    public function setView(YLView $view):void {
        $this->view = $view;
    }

    #[Ignore]
    public function getLink():YLBase|null {
        return $this->link;
    }

    public function setLink(YLBase|null $link):void {
        $this->link = $link;
    }

    public function getLinkInfo():YLQuickInfo {
        return $this->linkInfo;
    }

    public function setLinkInfo(YLQuickInfo $linkInfo):void {
        $this->linkInfo = $linkInfo;
    }

}
?>
