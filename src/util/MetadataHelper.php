<?php
namespace App\util;

use App\Entity\legacy\YLBase;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLPreference;

use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLLanguage;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;;

/**
 * @author Jens-Martin Loebel
 */
class MetadataHelper {
	
	public static function resolveMetadataRecords(YLBase $base):Collection {
		$records = null;

		if ( ! ($base instanceof YLURL) ) 
			$records = $base->getMetadata();
		else 
			$records = new ArrayCollection();
		
		return $records;
	}


	public static function getDefaultMetadataRecord(YLBase $base, $language) {
		$record = null;

        if ($language instanceof YLLanguage)
            $language = $language->getLanguageId();

		if ( $base == null ) return $record;
		if ( $language == null ) return $record;
		
		$records = MetadataHelper::resolveMetadataRecords($base);
		
		foreach ( $records as $rec )
			if ( strcmp($rec->getLanguage(), $language) == 0 )
				$record = $rec;
		
		return $record;
	}


	public static function getTemplateKeyDisplayName(YLFlexMetadataTemplate $template, string $key, string $guiLang):string {
		$displayName = null;
		$keySet = null;

		// find key
		foreach ( $template->getEntries() as $entry)
			if ( strcmp($entry->getTagname(), $key) == 0 )
				$keySet = $entry;
		// key not found in template --> return
		if ( $keySet == null )
			return $key;

		// if no display name can be found use the tag name
		$displayName = $keySet->getTagname();

		// check known sets
		if ( strcmp($template->getNamespacePrefix(), "YLInternal") == 0 ) {
			// TODO - clean up for easier internationalization
			if ( strcmp($guiLang, "de") == 0 ) {
				if ( strcmp($key, "catchall") == 0 ) $displayName="Zusatz";
				if ( strcmp($key, "note") == 0 ) $displayName="Notiz";
			}
		} else {		
			// search for correct display name
			foreach ( $keySet->getDisplayNames() as $name )
				if ( strcmp($name->getLanguage(), $guiLang) == 0 )
					$displayName = $name->getDisplayName();
		}

		return $displayName;
	}

	public static function findValue($template, string $key, YLFlexMetadataRecord $record):string {
		$value = null;

        if ($template instanceof YLFlexMetadataTemplate) $template = $template->getNamespacePrefix();

		if ( $record == null ) return null;

		foreach ( $record->getContents() as $kvPair )
			if ( strcmp($kvPair->getKey(), $template.".".$key) == 0 )
				$value = $kvPair->getValue();

		return $value;
	}

	public static function setValue($template, string $key, string $value, YLFlexMetadataRecord $record):bool {

        if ($template instanceof YLFlexMetadataTemplate) $template = $template->getNamespacePrefix();

		foreach ( $record->getContents() as $kvPair )
			if ( strcmp($kvPair->getKey(), $template.".".$key) == 0 ) {
				$kvPair->setValue($value);
				return true;
			}

		return false;
	}

	public static function findPreference(YLProject $project, string $key):YLPreference|null {
		foreach ( $project->getPreferences() as $pref )
			if ( strcmp($pref->getKey(), $key) == 0 )
				return $pref;
		
		return null;
	}

	public static function findPreferenceValue(YLProject $project, string $key):string {
		foreach ( $project->getPreferences() as $pref )
			if ( strcmp($pref->getKey(), $key) == 0 )
				return $pref->getValue();
		
		return null;
	}

	public static function setPreferenceValue(YLProject $project, string $key, string $value):bool {
		foreach ( $project->getPreferences() as $pref )
			if ( strcmp($pref->getKey(), $key) == 0 ) {
				$pref->setValue($value);
				return true;
			}
		
		return false;
	}

}
