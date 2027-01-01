<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\ManyToOne;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylpreference')]
class YLPreference {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"keyname", type:'string', nullable: false)]
    protected string $key;

    #[Column(name:"value", nullable: false, type:'text', length:128000)]
    protected string $value;

    #[Ignore]
    #[ManyToOne(targetEntity:YLProject::class, cascade:['persist'], inversedBy: 'preferences')]
    #[JoinColumn(name: 'PROJECT_id', nullable: false)]
    protected YLProject $project;

    public function __construct(?string $key=null, ?string $value=null, ?YLProject $project=null) {
        $this->key = $key;
        $this->value = $value;
        $this->project = $project;
        if ($project != null) $project->getPreferences()->add($this);
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getKey():string {
        return $this->key;
    }

    public function setKey(string $key):void {
        $this->key = $key;
    }

    public function getValue():string {
        return $this->value;
    }

    public function setValue(string $value):void {
        $this->value = $value;
    }

    #[Ignore]
    public function getProject():YLProject {
        return $this->project;
    }

    public function setProject(YLProject $project):void {
        $this->project = $project;
    }
}
?>
