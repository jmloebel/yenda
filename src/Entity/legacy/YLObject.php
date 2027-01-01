<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\Transient;
use JsonSerializable;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylobject')]
class YLObject extends YLBase {

    #[OneToMany(cascade: ['all'], mappedBy: "object", targetEntity: YLObjectContent::class)]
    #[JoinColumn(name:'OBJECT_id')]
    protected Collection $views;

    #[OneToOne(targetEntity:YLObjectContent::class)]
    #[JoinColumn(name:'DEFAULTVIEW_id')]
    protected YLObjectContent|null $defaultView;

    // sort property is interpreted and maintained by client
    #[Column(name:"sortorder", type:'text', length:128000, nullable: false)]
    protected string $sortOrder; // object content (view/inscription) sort order

    public string $base = "YLObject";

    public function __construct(?string $uuid = null) {
        $this->metadata = new ArrayCollection();
        $this->views = new ArrayCollection();
        $this->sortOrder = "";
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getViews():Collection {
        return $this->views;
    }

    public function setViews(Collection $views) {
        $this->views = $views;
    }

    public function containsView(YLObjectContent $view):bool {
        if ($view == null) {
            return false;
        }

        if (!($view instanceof YLView) && !($view instanceof YLInscription)) {
            return false;
        }

        foreach ($this->views as $objView) {
            if ($objView->getId() === $view->getId()) {
                return true;
            }
        }

        return false;
    }

    public function addView(YLObjectContent $view): void {
        if ($view === null) {
            return;
        }

        if ($this->containsView($view)) {
            return;
        }

        $this->views->add($view);

        // set initial sort order
        $this->sortOrder = $this->sortOrder . "," . $view->getId();
        if (str_starts_with($this->sortOrder, ",")) {
            $this->sortOrder = substr($this->sortOrder, 1);
        }
        $this->setSortOrder($this->sortOrder);
    }

    public function removeView(YLObjectContent $view): void {
        if ($view === null) {
            return;
        }

        if (!$this->containsView($view)) {
            return;
        }

        $this->views->removeElement($view);

        if ($this->defaultView !== null) {
            if ($this->defaultView->getId() === $view->getId()) {
                $this->defaultView = null;
            }
        }

        // remove view from sort order index if possible
        $newOrder = "";
        $sortOrderParts = explode(",", $this->getSortOrder());
        foreach ($sortOrderParts as $sortPos) {
            $sortPos = str_replace(",", "", $sortPos);
            try {
                $sortId = (int)$sortPos;
                if ($sortId !== $view->getId()) {
                    $newOrder = $newOrder . "," . $sortPos;
                }
            } catch (\Exception $nfe) {
                // ignore parse errors
            }
        }
        if (str_starts_with($newOrder, ",")) {
            $newOrder = substr($newOrder, 1);
        }
        if (str_ends_with($newOrder, ",")) {
            $newOrder = substr($newOrder, 0, strlen($newOrder) - 1);
        }

        $this->setSortOrder($newOrder);
    }

    public function getDefaultView():YLObjectContent|null {
        return $this->defaultView;
    }

    public function setDefaultView(?YLObjectContent $defaultView):void {
        if ($defaultView == null) {
            $this->defaultView = null;
            return;
        }

        if ($this->containsView($defaultView)) {
            $this->defaultView = $defaultView;
        }
    }

    public function getSortOrder():string {
        return $this->sortOrder;
    }

    public function setSortOrder(string $sortOrder):void {
        $this->sortOrder = $sortOrder;
    }


    #[Ignore]
    #[Transient]
    public function getSortedViews():Collection {
        // Create a copy of views as an array
        $sortedViews = [];
        foreach ($this->views as $content) {
            $sortedViews[] = $content;
        }

        $contentID = 0;
        $index = 0;
        $contentIndex = -1;

        // parse sort order string (don't trust user input)
        $sortOrderParts = explode(",", $this->getSortOrder());
        foreach ($sortOrderParts as $contentIDString) {
            try {
                $contentID = (int)$contentIDString;
                // find content belonging to the parsed id
                $contentIndex = -1;

                for ($i = 0; $i < count($sortedViews); $i++) {
                    if ($sortedViews[$i]->getId() === $contentID) {
                        $contentIndex = $i;
                        break;
                    }
                }
                // if content was found, sort to new index
                if ($contentIndex >= 0) {
                    if ($contentIndex !== $index) {
                        $content = $sortedViews[$contentIndex];
                        array_splice($sortedViews, $contentIndex, 1);
                        if ($index > count($sortedViews)) {
                            $index = count($sortedViews);
                        }
                        array_splice($sortedViews, $index, 0, [$content]);
                        $index = $index + 1;
                    } else {
                        $index = $index + 1;
                    }
                }
            } catch (\Exception $e) {
                // user messed with sort order string format, no problem
            }
        }

        return new ArrayCollection($sortedViews);
    }

}
?>
