<?php
namespace App\Entity\legacy;

enum GroupTypes: int {
    case HIGROUP_REGULAR = 0; // @XmlEnumValue("regular")
    case HIGROUP_IMPORT = 1; // @XmlEnumValue("import")
    case HIGROUP_TRASH = 2; // @XmlEnumValue("trash")
    case HIGROUP_TAG = 3; // @XmlEnumValue("tag")
}
?>