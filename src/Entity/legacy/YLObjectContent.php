<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping\DiscriminatorMap;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\MappedSuperclass;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\InheritanceType;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\JoinColumn;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylobjectcontent')]
/*
#[InheritanceType('JOINED')]
#[DiscriminatorMap([
                    'YLBase' => YLBase::class,
                    'YLObjectContent' => YLObjectContent::class,
                    'YLInscription' => YLInscription::class,
                    'YLView' => YLView::class ])]
*/
class YLObjectContent extends YLBase {

    #[Ignore]
    #[ManyToOne(cascade:['persist'], targetEntity:YLObject::class, inversedBy: 'views')]
    #[JoinColumn(name: 'OBJECT_id', nullable: false, referencedColumnName: 'id')]
    protected YLObject $object;
    
    public function getObject():YLObject {
        return $this->object;
    }

    public function setObject(YLObject $object):void {
        $this->object = $object;
    }


}
?>
