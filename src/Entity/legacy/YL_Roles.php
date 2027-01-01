<?php
namespace App\Entity\legacy;

enum YL_Roles: int {
    case GUEST = 0; // @XmlEnumValue("GUEST")
    case USER = 1; // @XmlEnumValue("USER")
    case ADMIN = 2; // @XmlEnumValue("ADMIN")
}
?>