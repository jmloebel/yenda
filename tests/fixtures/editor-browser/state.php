<?php
declare(strict_types=1);
require __DIR__.'/application.php';
if (PHP_SAPI !== 'cli') { throw new RuntimeException('CLI-only fixture helper.'); }
$root = $argv[1] ?? '';
[$kernel, $data] = editorBrowserFixture($root);
$kernel->boot();
$em = $kernel->getContainer()->get('doctrine')->getManager();
$phase = $argv[2] ?? '';
if ($phase === 'prepare' || $phase === 'prepare-group-reorder') {
    if ($em->getConnection()->createSchemaManager()->listTableNames() !== []) { throw new RuntimeException('Refusing an existing database.'); }
    (new Doctrine\ORM\Tools\SchemaTool($em))->createSchema($em->getMetadataFactory()->getAllMetadata());
    $admin = new App\Entity\legacy\YLUser('Browser', 'Administrator', 'browser-admin@example.test', 'browser_admin', $data['password']);
    $guest = new App\Entity\legacy\YLUser('Browser', 'Guest', 'browser-guest@example.test', 'browser_guest', $data['password']);
    $user = new App\Entity\legacy\YLUser('Browser', 'Researcher', 'browser-user@example.test', 'browser_user', $data['password']);
    $em->persist($admin); $em->persist($guest); $em->persist($user);
    // Notification qualification also needs authenticated nonmembers and sysop.
    foreach (['browser_outsider', 'sysop'] as $username) {
        $em->persist(new App\Entity\legacy\YLUser('Browser', $username, $username.'@example.test', $username, $data['password']));
    }
    $projects = [];
    foreach (['Browser research A', 'Browser research B'] as $name) {
        $project = new App\Entity\legacy\YLProject(); $project->setQuota(104857600);
        foreach (['de', 'en'] as $languageId) {
            $language = new App\Entity\legacy\YLLanguage($languageId); $language->setProject($project);
            $project->getLanguages()->add($language);
            if ($languageId === 'de') $project->setDefaultLanguage($language);
            $project->getMetadata()->add(new App\Entity\legacy\YLProjectMetadata($languageId, $name, $project));
        }
        $em->persist($project);
        foreach ((new App\Service\LegacyProjectUpgrade())->createMissingPreferences($project) as $pref) $em->persist($pref);
        $em->persist(new App\Entity\legacy\YLPreference('admin.preview.objectTitleField', 'dc.title', $project));
        $em->persist(new App\Entity\legacy\YLRole($admin, $project, App\Entity\legacy\YL_Roles::ADMIN));
        $em->persist(new App\Entity\legacy\YLRole($guest, $project, App\Entity\legacy\YL_Roles::GUEST));
        $em->persist(new App\Entity\legacy\YLRole($user, $project, App\Entity\legacy\YL_Roles::USER));
        $projects[] = $project;
    }
    $em->flush(); $project = $projects[0];
    $template = new App\Entity\legacy\YLFlexMetadataTemplate();
    $template->setProject($project); $template->setNamespacePrefix('dc');
    $template->setNamespaceURI('http://purl.org/dc/elements/1.1/'); $template->setNamespaceURL('https://www.dublincore.org/');
    $em->persist($template); $em->flush(); $fields = [];
    foreach ([['title', false, 'Titel', 'Title'], ['note', true, 'Anmerkung', 'Note']] as [$key, $rich, $de, $en]) {
        $set = new App\Entity\legacy\YLFlexMetadataSet($key, $template, $rich);
        $em->persist($set); $em->flush(); $template->addEntry($set); $fields[] = $set->getId();
        foreach (['de' => $de, 'en' => $en] as $lang => $label) {
            $displayName = new App\Entity\legacy\YLFlexMetadataName($lang, $label, $set);
            $set->getDisplayNames()->add($displayName); $em->persist($displayName);
        }
    }
    $template->setSortOrder(implode(',', $fields));
    $metadata = static function ($entity, array $values, string $language = 'de') use ($em): void {
        $record = new App\Entity\legacy\YLFlexMetadataRecord($language, $entity);
        foreach ($values as $key => $value) $record->addEntry(new App\Entity\legacy\YLKeyValue($key, $value));
        $entity->getMetadata()->add($record); $em->persist($record);
    };
    $entities = [];
    $persist = static function ($entity, string $key) use ($em, $project, &$entities) {
        $entity->setProject($project); $em->persist($entity); $em->flush(); $entities[$key] = $entity->getId(); return $entity;
    };
    $import = $persist(new App\Entity\legacy\YLGroup(App\Entity\legacy\GroupTypes::HIGROUP_IMPORT, true), 'import');
    $persist(new App\Entity\legacy\YLGroup(App\Entity\legacy\GroupTypes::HIGROUP_TRASH), 'trash');
    foreach ([App\Entity\legacy\GroupTypes::HIGROUP_IMPORT, App\Entity\legacy\GroupTypes::HIGROUP_TRASH] as $type) {
        $group = new App\Entity\legacy\YLGroup($type); $group->setProject($projects[1]); $em->persist($group);
    }
    $group = $persist(new App\Entity\legacy\YLGroup(App\Entity\legacy\GroupTypes::HIGROUP_REGULAR, true), 'group');
    $metadata($group, ['HIBase.title' => 'Research selection']);
    $object = $persist(new App\Entity\legacy\YLObject(), 'object');
    $metadata($object, ['dc.title' => 'Vessel study', 'dc.note' => '{#}regular{#}Baseline note']);
    $metadata($object, ['dc.title' => 'Vessel study EN', 'dc.note' => '{#}literal{#}<p><strong>English baseline</strong></p>'], 'en');
    foreach (['Front', 'Back'] as $i => $name) {
        $view = $persist(new App\Entity\legacy\YLView('synthetic.jpg', 'browser-view-'.($i+1), '', $object), 'view'.($i+1));
        $view->setLayers(new Doctrine\Common\Collections\ArrayCollection());
        $view->setWidth(640); $view->setHeight(400); $view->setMimeType('image/jpeg'); $object->addView($view);
        if ($i === 0) $object->setDefaultView($view);
        // Front deliberately lacks source/comment; this exercises sparse old records.
        $metadata($view, ['HIBase.title' => $name]);
        foreach (['getHiRes', 'getThumbnail', 'getPreview'] as $method) {
            $file = App\Repository\YendaStorageManager::$method($view);
            if (!is_dir(dirname($file))) mkdir(dirname($file), 0700, true);
            $image = imagecreatetruecolor(640, 400); imagefill($image, 0, 0, imagecolorallocate($image, 50, 80, 105));
            imagestring($image, 5, 20, 20, 'Synthetic vessel - '.$name, imagecolorallocate($image, 255, 255, 255));
            imagejpeg($image, $file, 90);
        }
        $order = [];
        foreach (['R;0.100000#0.100000;0.400000#0.100000;0.400000#0.400000;0.100000#0.400000', 'F;0.55#0.2;0.85#0.2;0.7#0.7'] as $n => $polygons) {
            $layer = $persist(new App\Entity\legacy\YLLayer($view, $n ? 30 : 240, $n ? 210 : 190, 60, $n ? 0.4 : 0.41234567, null, $polygons), 'layer'.($i+1).($n+1));
            $order[] = $layer->getId();
            $metadata($layer, ['HIBase.title' => $name.' region '.($n+1), 'HIBase.comment' => "{#}regular{#}First line\nSecond line"]);
        }
        $view->setSortOrder(implode(',', $order));
    }
    $inscription = $persist(new App\Entity\legacy\YLInscription($object), 'inscription'); $object->addView($inscription);
    $metadata($inscription, ['HIBase.title' => 'Inscription', 'HIBase.content' => '{#}regular{#}Inscribed text']);
    $object->setSortOrder(implode(',', [$entities['view1'], $entities['view2'], $entities['inscription']]));
    $text = $persist(new App\Entity\legacy\YLText(), 'text'); $metadata($text, ['HIBase.title' => 'Research note', 'HIBase.content' => "{#}regular{#}Paragraph one\nParagraph two"]);
    $url = $persist(new App\Entity\legacy\YLURL('https://example.test/reference', 'Catalogue reference', ''), 'url');
    $table = $persist(new App\Entity\legacy\YLLightTable('Comparison table', '<?xml version="1.0"?><petal:lita xmlns:petal="http://hyperimage.ws/PeTAL/3.0"><petal:title xml:lang="de">Comparison table</petal:title></petal:lita>'), 'lightTable');
    $importItems = $phase === 'prepare-group-reorder' ? [$object, $table] : [$object, $text, $url, $table];
    foreach ($importItems as $item) $import->addContent($item);
    $import->setSortOrder(implode(',', array_map(static fn ($item) => $item->getId(), $importItems)));
    if ($phase === 'prepare-group-reorder') {
        $group->addContent($text); $group->addContent($url);
        $group->setSortOrder($text->getId().','.$url->getId());
    }
    $em->flush();
    file_put_contents($root.'/entities.json', json_encode($entities, JSON_THROW_ON_ERROR));
    echo "Synthetic browser editor fixture ready.\n";
} elseif ($phase === 'snapshot') {
    $records = $em->getConnection()->fetchAllAssociative('SELECT r.OWNER_id AS owner_id, r.language, kv.keyname, kv.value FROM ylflexmetadatarecord r JOIN keyvaluepair kv ON kv.PARENT_id = r.id ORDER BY r.OWNER_id, r.language, kv.keyname');
    $layers = $em->getConnection()->fetchAllAssociative('SELECT id, red, green, blue, opacity, polygons FROM yllayer ORDER BY id');
    $tables = $em->getConnection()->fetchAllAssociative('SELECT id, title, xml FROM yllighttable ORDER BY id');
    $groups = $em->getConnection()->fetchAllAssociative('SELECT id, type, sortorder FROM ylgroup ORDER BY id');
    $memberships = $em->getConnection()->fetchAllAssociative('SELECT YLGroup_id AS group_id, contents_id FROM ylgroup_ylbase ORDER BY YLGroup_id, contents_id');
    echo json_encode(['metadata' => $records, 'layers' => $layers, 'lightTables' => $tables, 'groups' => $groups, 'memberships' => $memberships], JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT)."\n";
} elseif ($phase === 'fail-next-save') {
    file_put_contents($root.'/fail-next-metadata-save', 'one-shot');
    echo "Next metadata PATCH will fail once with HTTP 503.\n";
} elseif ($phase === 'fail-next-layer-save') {
    file_put_contents($root.'/fail-next-layer-save', 'one-shot');
    echo "Next Layer property PATCH will fail once with HTTP 503.\n";
} elseif ($phase === 'fail-next-lighttable-save') {
    file_put_contents($root.'/fail-next-lighttable-save', 'one-shot');
    echo "Next Light Table PATCH will fail once with HTTP 503.\n";
} elseif ($phase === 'fail-next-text-read') {
    file_put_contents($root.'/fail-next-text-read', 'one-shot');
    echo "Next synthetic Text GET will fail once with HTTP 503.\n";
} else { throw new RuntimeException('Unsupported fixture phase.'); }
$kernel->shutdown();
