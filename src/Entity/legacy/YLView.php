<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Transient;
use Ramsey\Uuid\Uuid;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylview')]
class YLView extends YLObjectContent {

    #[OneToMany(mappedBy: "view", cascade:['all'], targetEntity: YLLayer::class)]
    protected Collection $layers;

    #[Column(name: "filename", type:'string', nullable: false)]
    protected string $filename;

    #[Column(name: "hash", type:'string', nullable: false)]
    protected string $hash;

    #[Column(name:"sortorder", type:'text', length: 128000, nullable: false)]
    protected string $sortOrder;

    #[Transient]
    protected string $mimeType;

    #[Column(name:"width", type:'integer')]
    protected int $width = 0;

    #[Column(name:"height", type:'integer')]
    protected int $height = 0;

    #[Column(name:"repositoryid", type:'string', nullable: false)]
    protected string $repositoryID; // source repository identifier string

    public string $base = "YLView";

    public function __construct(?string $filename=null, ?string $hash=null, string $repositoryID = "", ?YLObject $object=null, ?string $uuid = null) {
        $this->filename = $filename;
        $this->hash = $hash;
        $this->repositoryID = $repositoryID;
        $this->object = $object;
        $this->mimeType = $this->guessMimeTypeFromName($filename);
        $this->sortOrder = "";
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getLayers():Collection {
        return $this->layers;
    }

    public function setLayers(Collection $layers):void {
        $this->layers = $layers;
    }

    public function getHash():string {
        return $this->hash;
    }

    public function setHash(string $hash):void {
        $this->hash = $hash;
    }

    public function getFilename():string {
        return $this->filename;
    }

    public function setFilename(string $filename):void {
        $this->filename = $filename;
    }

    public function getMimeType():string {
        return $this->mimeType;
    }

    public function setMimeType(string $mimeType):void {
        $this->mimeType = $mimeType;
    }

    public function getSortOrder():string {
        return $this->sortOrder;
    }

    public function setSortOrder(string $sortOrder):void {
        $this->sortOrder = $sortOrder;
    }

    public function getRepositoryID():string {
        return $this->repositoryID;
    }

    public function setRepositoryID(string $repositoryID):void {
        $this->repositoryID = $repositoryID;
    }

    public function getWidth():int {
        return $this->width;
    }

    public function setWidth(int $width):void {
        $this->width = $width;
    }

    public function getHeight():int {
        return $this->height;
    }

    public function setHeight(int $height):void {
        $this->height = $height;
    }

    private function guessMimeTypeFromName(?string $filename): string {
        if ($filename === null || $filename === '') {
            return 'application/octet-stream';
        }

        // Get file extension
        $extension = strtolower(pathinfo($filename, PATHINFO_EXTENSION));

        // Common MIME type mappings
        $mimeTypes = [
            'jpg' => 'image/jpeg',
            'jpeg' => 'image/jpeg',
            'png' => 'image/png',
            'gif' => 'image/gif',
            'webp' => 'image/webp',
            'svg' => 'image/svg+xml',
            'bmp' => 'image/bmp',
            'tiff' => 'image/tiff',
            'tif' => 'image/tiff',
            'pdf' => 'application/pdf',
            'txt' => 'text/plain',
            'html' => 'text/html',
            'htm' => 'text/html',
            'css' => 'text/css',
            'js' => 'application/javascript',
            'json' => 'application/json',
            'xml' => 'application/xml',
            'zip' => 'application/zip',
            'rar' => 'application/x-rar-compressed',
            'mp3' => 'audio/mpeg',
            'mp4' => 'video/mp4',
            'webm' => 'video/webm',
            'avi' => 'video/x-msvideo',
            'mov' => 'video/quicktime',
        ];

        return $mimeTypes[$extension] ?? 'application/octet-stream';
    }
/*
    public boolean equals(Object object) {
        if (object != null) {
            if (object instanceof YLView) {
                if (((YLView) object).getId() == this.id) {
                    return true;
                }
            }
        }

        return false;
    }
*/
}
?>