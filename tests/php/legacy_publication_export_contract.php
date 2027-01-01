<?php
declare(strict_types=1);

// Real controller + queue integration against an owned synthetic SQLite project.
require dirname(__DIR__).'/fixtures/editor-browser/application.php';
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

$repository = dirname(__DIR__, 2);
$root = realpath(sys_get_temp_dir()).'/yenda-editor-browser-'.bin2hex(random_bytes(8));
$keep = in_array('--keep', $argv, true);
mkdir($root, 0700);
$runtime = ['profile' => 'yenda-editor-browser-v1', 'origin' => 'http://127.0.0.1:18888', 'secret' => bin2hex(random_bytes(32)), 'password' => bin2hex(random_bytes(16))];
file_put_contents($root.'/runtime.json', json_encode($runtime)); chmod($root.'/runtime.json', 0600);
foreach (['app', 'app/var', 'app/var/log', 'media', 'sessions'] as $directory) mkdir($root.'/'.$directory, 0700);
foreach (['config', 'src', 'vendor', 'migrations', 'resources', 'composer.json', 'public'] as $entry) symlink($repository.'/'.$entry, $root.'/app/'.$entry);
$kernel = null;
$archives = [];
try {
    $process = proc_open([PHP_BINARY, $repository.'/tests/fixtures/editor-browser/state.php', $root, 'prepare-group-reorder'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $stdout = stream_get_contents($pipes[1]); $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]); fclose($pipes[2]);
    if (proc_close($process) !== 0) throw new RuntimeException($stdout.$stderr);
    [$kernel] = editorBrowserFixture($root);
    $_SERVER['YENDA_BACKGROUND_WORKER_MODE'] = $_ENV['YENDA_BACKGROUND_WORKER_MODE'] = 'queue';
    putenv('YENDA_BACKGROUND_WORKER_MODE=queue');
    $kernel->boot();
    $em = $kernel->getContainer()->get('doctrine')->getManager();
    $selectionTest = in_array('--selection', $argv, true);
    if ($selectionTest) {
        $ids = json_decode(file_get_contents($root.'/entities.json'), true, 512, JSON_THROW_ON_ERROR);
        $project = $em->find(App\Entity\legacy\YLProject::class, 1);
        $source = $em->find(App\Entity\legacy\YLView::class, $ids['view1']);
        $selectedGroup = $em->find(App\Entity\legacy\YLGroup::class, $ids['group']);
        $selectedGroup->addContent($em->find(App\Entity\legacy\YLObject::class, $ids['object']));
        $new = [];
        foreach (['linked', 'unrelated', 'trashed'] as $name) {
            $object = new App\Entity\legacy\YLObject(); $object->setProject($project); $em->persist($object); $em->flush();
            $view = new App\Entity\legacy\YLView($name.'.jpg', 'selection-'.$name, '', $object);
            $view->setProject($project); $view->setWidth(640); $view->setHeight(400); $view->setMimeType('image/jpeg');
            $view->setLayers(new Doctrine\Common\Collections\ArrayCollection());
            $em->persist($view); $em->flush(); $object->addView($view); $object->setDefaultView($view); $em->flush();
            foreach (['getHiRes', 'getPreview', 'getThumbnail'] as $method) {
                $file = App\Repository\YendaStorageManager::$method($view);
                if (!is_dir(dirname($file))) mkdir(dirname($file), 0700, true);
                copy(App\Repository\YendaStorageManager::$method($source), $file);
            }
            $new[$name] = ['object' => $object, 'view' => $view];
        }
        $em->find(App\Entity\legacy\YLLayer::class, $ids['layer11'])->setLink($new['linked']['view']);
        $em->find(App\Entity\legacy\YLLayer::class, $ids['layer12'])->setLink($new['trashed']['view']);
        $em->find(App\Entity\legacy\YLGroup::class, $ids['trash'])->addContent($new['trashed']['object']);
        $em->flush();
        $selectedGroupUuid = $selectedGroup->getUUID();
        $expectedViews = [$source->getUUID(), $em->find(App\Entity\legacy\YLView::class, $ids['view2'])->getUUID(), $new['linked']['view']->getUUID()];
        $omittedViews = [$new['unrelated']['view']->getUUID(), $new['trashed']['view']->getUUID()];
    }
    if (in_array('--viewer-geometry', $argv, true)) {
        // Optional, repeatable browser acceptance: disjoint regions plus a long
        // annotation, confined to this newly created disposable project.
        $ids = json_decode(file_get_contents($root.'/entities.json'), true, 512, JSON_THROW_ON_ERROR);
        $layer = $em->find(App\Entity\legacy\YLLayer::class, $ids['layer11']);
        $layer->setPolygons($layer->getPolygons().'|R;0.85#0.8;0.95#0.8;0.95#0.95;0.85#0.95');
        foreach ($layer->getMetadata() as $record) foreach ($record->getContents() as $entry) {
            if ($entry->getKey() === 'HIBase.comment') $entry->setValue('{#}regular{#}'.implode("\n", array_map(static fn ($line) => 'Research annotation line '.$line, range(1, 40))));
        }
        $em->flush();
    }
    $before = $em->getConnection()->fetchAllAssociative('SELECT * FROM keyvaluepair ORDER BY id');
    $request = static function (string $path, string $method = 'POST', string $user = 'browser_admin', array $payload = []) use ($kernel, $runtime) {
        $request = Request::create($runtime['origin'].$path, $method, server: [
            'REMOTE_ADDR' => '127.0.0.1', 'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($user.':'.$runtime['password']),
            'CONTENT_TYPE' => 'application/json',
        ], content: json_encode($payload === [] ? new stdClass() : $payload, JSON_THROW_ON_ERROR));
        $response = $kernel->handle($request);
        $kernel->terminate($request, $response);
        return $response;
    };
    $direct = $request('/api/legacy/publication/1/export');
    if (!$direct instanceof BinaryFileResponse || $direct->getStatusCode() !== 200) throw new RuntimeException('Direct export failed: '.$direct->getContent());
    $archives[] = $directPath = $direct->getFile()->getPathname();
    $created = $request('/api/legacy/export-jobs/project/1/publication');
    if ($created->getStatusCode() !== 202) throw new RuntimeException('Queue create failed: '.$created->getContent());
    $job = json_decode($created->getContent(), true, 512, JSON_THROW_ON_ERROR);
    for ($i = 0; $i < 10 && $job['status'] !== 'complete'; $i++) {
        $response = $request('/api/legacy/export-jobs/'.$job['id'].'/advance');
        $job = json_decode($response->getContent(), true, 512, JSON_THROW_ON_ERROR);
        if (($job['status'] ?? '') === 'failed') throw new RuntimeException('Queue build failed.');
    }
    $download = $request('/api/legacy/export-jobs/'.$job['id'].'/download', 'GET');
    if (!$download instanceof BinaryFileResponse || $download->getStatusCode() !== 200) throw new RuntimeException('Queue download failed.');
    $results = [];
    foreach (['direct' => $directPath, 'queued' => $download->getFile()->getPathname()] as $name => $path) {
        $zip = new ZipArchive();
        if ($zip->open($path) !== true) throw new RuntimeException('Archive unreadable.');
        $data = $zip->getFromName('projectdata.json'); $settings = $zip->getFromName('yendapub.settings.json');
        $html = $zip->getFromName('offline.html'); $index = $zip->getFromName('index.html');
        $document = new DOMDocument(); @$document->loadHTML($html);
        $xpath = new DOMXPath($document);
        foreach (['projectdata' => $data, 'settings' => $settings] as $key => $json) {
            $embedded = $xpath->query('//script[@id="yendapub-embedded-'.$key.'"]')->item(0)?->textContent;
            $results[$name.' embedded '.$key.' equals original JSON'] = json_decode($embedded, true, 512, JSON_THROW_ON_ERROR) === json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        }
        $results[$name.' small index and original relative data path retained'] = strlen($index) < 2048
            && !str_contains($index, 'yendapub-embedded-projectdata')
            && json_decode($settings, true)['datafile'] === '../../../projectdata.json';
        $results[$name.' shared viewer code shipped unchanged'] = $zip->getFromName('yendapub/js/yenda.pub.main.js') === file_get_contents($repository.'/public/app/previewer/yendapub/js/yenda.pub.main.js');
        $results[$name.' shared viewer styles shipped unchanged'] = $zip->getFromName('yendapub/css/yenda.pub.css') === file_get_contents($repository.'/public/app/previewer/yendapub/css/yenda.pub.css');
        if ($keep) { mkdir($root.'/'.$name, 0700); $zip->extractTo($root.'/'.$name); }
        $payloads[$name] = [$data, $settings];
        $zip->close();
    }
    $results['both download paths preserve identical JSON bytes'] = $payloads['direct'] === $payloads['queued'];
    if ($selectionTest) {
        $payload = ['contentScope' => 'selection', 'groups' => [$selectedGroupUuid], 'texts' => [], 'lightTables' => []];
        $compactDirect = $request('/api/legacy/publication/1/export', payload: $payload);
        if (!$compactDirect instanceof BinaryFileResponse || $compactDirect->getStatusCode() !== 200) throw new RuntimeException('Compact direct export failed: '.$compactDirect->getContent());
        $archives[] = $compactPath = $compactDirect->getFile()->getPathname();
        $response = $request('/api/legacy/export-jobs/project/1/publication', payload: $payload);
        $job = json_decode($response->getContent(), true, 512, JSON_THROW_ON_ERROR);
        for ($i = 0; $i < 10 && ($job['status'] ?? '') !== 'complete'; $i++) {
            if (!isset($job['id'])) throw new RuntimeException('Compact queue rejected: '.$response->getContent());
            $response = $request('/api/legacy/export-jobs/'.$job['id'].'/advance');
            $job = json_decode($response->getContent(), true, 512, JSON_THROW_ON_ERROR);
        }
        $compactDownload = $request('/api/legacy/export-jobs/'.$job['id'].'/download', 'GET');
        if (!$compactDownload instanceof BinaryFileResponse || $compactDownload->getStatusCode() !== 200) throw new RuntimeException('Compact queue failed.');
        foreach (['direct' => $compactPath, 'queued' => $compactDownload->getFile()->getPathname()] as $name => $path) {
            $zip = new ZipArchive(); $zip->open($path);
            $compactData[$name] = $zip->getFromName('projectdata.json');
            $content = json_decode($compactData[$name], true, 512, JSON_THROW_ON_ERROR);
            $results[$name.' compact package includes selected and linked media in every viewer size'] = true;
            foreach ($expectedViews as $uuid) foreach (['.jpg', '_prev.jpg', '_thumb.jpg'] as $suffix) {
                $results[$name.' compact package includes selected and linked media in every viewer size'] &= $zip->locateName('img/'.$uuid.$suffix) !== false;
            }
            $results[$name.' compact package excludes unrelated and trash media/data'] = true;
            foreach ($omittedViews as $uuid) {
                $results[$name.' compact package excludes unrelated and trash media/data'] &= !str_contains($compactData[$name], $uuid);
                foreach (['.jpg', '_prev.jpg', '_thumb.jpg'] as $suffix) $results[$name.' compact package excludes unrelated and trash media/data'] &= $zip->locateName('img/'.$uuid.$suffix) === false;
            }
            $objects = array_values(array_filter($content['items'], static fn ($item) => $item['base'] === 'YLObject'));
            $results[$name.' compact JSON retains the legacy schema and all sibling Views'] = count($objects) === 2
                && count($content['groups']) === 1 && count($objects[0]['views']) === 3;
            $results[$name.' compact package is smaller than project-wide export'] = filesize($path) < filesize($directPath);
            // &= yields integers; output contract requires booleans.
            foreach ($results as &$passed) $passed = (bool) $passed; unset($passed);
            $zip->close();
        }
        $results['compact direct and queued projections match exactly'] = $compactData['direct'] === $compactData['queued'];
        foreach (['invalid scope' => ['contentScope' => 'bogus'], 'empty selection' => ['contentScope' => 'selection'],
            'foreign selection' => ['contentScope' => 'selection', 'groups' => ['00000000-0000-4000-8000-000000000999']]] as $label => $badPayload) {
            $results[$label.' fails with 400 on both export paths'] = $request('/api/legacy/publication/1/export', payload: $badPayload)->getStatusCode() === 400
                && $request('/api/legacy/export-jobs/project/1/publication', payload: $badPayload)->getStatusCode() === 400;
        }
        $results['compact nonmember export remains forbidden'] = $request('/api/legacy/publication/1/export', user: 'browser_outsider', payload: $payload)->getStatusCode() === 403
            && $request('/api/legacy/export-jobs/project/1/publication', user: 'browser_outsider', payload: $payload)->getStatusCode() === 403;
        $projectWide = $request('/api/legacy/publication/1/export', payload: ['contentScope' => 'project', 'groups' => [$selectedGroupUuid]]);
        $archives[] = $projectWide->getFile()->getPathname();
        $zip = new ZipArchive(); $zip->open($projectWide->getFile()->getPathname());
        $results['explicit project scope retains all image Views'] = $zip->locateName('img/'.$omittedViews[0].'.jpg') !== false;
        $zip->close();
    }
    $results['export did not normalize stored metadata'] = $before === $em->getConnection()->fetchAllAssociative('SELECT * FROM keyvaluepair ORDER BY id');
    $results['nonmember export remains forbidden'] = $request('/api/legacy/publication/1/export', 'POST', 'browser_outsider')->getStatusCode() === 403;
    echo json_encode(['checks' => $results, 'fixture' => $keep ? $root : null], JSON_THROW_ON_ERROR)."\n";
} finally {
    $kernel?->shutdown();
    foreach ($archives as $file) @unlink($file);
    if (!$keep) {
        $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($iterator as $entry) { $entry->isDir() && !$entry->isLink() ? rmdir($entry->getPathname()) : unlink($entry->getPathname()); }
        rmdir($root);
    }
}
