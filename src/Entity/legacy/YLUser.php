<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Transient;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'yluser')]
class YLUser {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"firstname", type:'string')]
    protected string $firstName;

    #[Column(name:"lastname", type:'string')]
    protected string $lastName;

    #[Column(name:"username", type:'string', unique: true, nullable: false)]
    protected string $userName;

    #[Ignore]
    #[Column(name:"passwordhash", type:'string')]
    protected string $passwordHash;

    #[Column(name:"email", type:'string')]
    protected string $email;
    
    #[Ignore]
    #[Column(name:"salt", type:'string', nullable: false)]
    protected string $salt;

    #[Ignore]
    #[Transient]
    protected string $password;

    function __construct(string $firstName, string $lastName, string $email, string $userName, string $password) {
        $this->firstName = $firstName;
        $this->lastName = $lastName;
        $this->email = $email;
        $this->userName = $userName;
        $this->salt = $this->generateRandomSalt(32);
        $this->setPassword($password);
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getFirstName():string {
        return $this->firstName;
    }

    public function setFirstName(string $firstName):void {
        $this->firstName = $firstName;
    }

    public function getLastName():string {
        return $this->lastName;
    }

    public function setLastName(string $lastName):void {
        $this->lastName = $lastName;
    }

    public function getUserName():string {
        return $this->userName;
    }

    public function setUserName(string $userName):void {
        $this->userName = $userName;
    }

    public function getPasswordHash():string {
        return $this->passwordHash;
    }

    public function setPasswordHash(string $passwordHash):void {
        $this->passwordHash = $passwordHash;
    }

    public function getEmail():string {
        return $this->email;
    }

    public function setEmail(string $email):void {
        $this->email = $email;
    }

	public function getPassword():string {
		return $this->password;
	}

	public function getSalt():string {
		return $this->salt;
	}
    
    public function setSalt(string $salt):void {
        $this->salt = $salt;
    }

    public function setPassword(string $password):void {
        $this->password = $password;
        $this->passwordHash = $this->getHashString($this->salt . $password, "SHA-256");
    }

    /**
     * Returns a hex string representing the hash value of the given input string
     */
    private function getHashString(string $inputString, string $digestAlgorithm = "SHA-256"): string {
        $algorithm = strtolower(str_replace('-', '', $digestAlgorithm));
        if (!in_array($algorithm, hash_algos(), true)) {
            throw new \InvalidArgumentException('Unsupported password digest algorithm.');
        }

        return hash($algorithm, $inputString);
    }

    /**
     * Generates a random salt string of specified length
     */
    private function generateRandomSalt(int $length): string {
        $characters = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
        $salt = '';
        for ($i = 0; $i < $length; $i++) {
            $salt .= $characters[random_int(0, strlen($characters) - 1)];
        }
        return $salt;
    }

}
?>
