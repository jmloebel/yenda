<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;
use App\Entity\legacy\YL_Roles;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylrole')]
class YLRole {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"type", enumType: YL_Roles::class)]
    protected YL_Roles $type;

    #[ManyToOne(targetEntity:YLUser::class)]
    #[JoinColumn(name: 'user_id', referencedColumnName: 'id', nullable: false)]
    protected YLUser $user;
    
    #[ManyToOne(targetEntity:YLProject::class)]
    #[JoinColumn(name: 'project_id', referencedColumnName: 'id', nullable: false)]
    protected YLProject $project;

    public function __construct(?YLUser $user=null, ?YLProject $project=null, ?YL_Roles $type=null) {
        $this->user = $user;
        $this->project = $project;
        $this->type = $type;
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getType():YL_Roles {
        return $this->type;
    }

    public function setType(YL_Roles $type):void {
        $this->type = $type;
    }

    public function getUser():YLUser {
        return $this->user;
    }

    public function setUser(YLUser $user):void {
        $this->user = $user;
    }

    public function getProject():YLProject {
        return $this->project;
    }

    public function setProject(YLProject $project):void {
        $this->project = $project;
    }

}
?>
