<?php
namespace App\Repository;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YLProject;

/**
 * @author Jens-Martin Loebel
 */
class YendaStorageManager {
    private const LEGACY_REPOSITORY_LOCATION = '/Users/Shared/HIStore';

    private static ?string $repositoryLocation = null;

    public function __construct(?string $repositoryLocation = null)
    {
        self::configureRepositoryLocation($repositoryLocation ?? self::repositoryLocationFromEnvironment());
    }

    public static function getRepositoryLocation(): string
    {
        if (self::$repositoryLocation === null) {
            self::configureRepositoryLocation(self::repositoryLocationFromEnvironment());
        }

        return self::$repositoryLocation;
    }

    /**
     * Check whether a new view directory can be created for a project without
     * modifying the repository. Existing project directories may have more
     * specific ACLs than the repository root, so inspect the effective parent.
     */
    public function canStoreProject(?YLProject $project): bool
    {
        if (!$project instanceof YLProject) {
            return false;
        }

        $projectDirectory = rtrim(self::getDirForProject($project), DIRECTORY_SEPARATOR);
        if (file_exists($projectDirectory) && !is_dir($projectDirectory)) {
            return false;
        }

        $writeParent = $projectDirectory;
        while (!is_dir($writeParent)) {
            $parent = dirname($writeParent);
            if ($parent === $writeParent) {
                return false;
            }
            $writeParent = $parent;
        }

        return is_dir($writeParent)
            && is_writable($writeParent)
            && (is_executable($writeParent) || $this->isOwnedByEffectiveUser($writeParent));
    }

    private static function configureRepositoryLocation(string $repositoryLocation): void
    {
        $repositoryLocation = trim($repositoryLocation);
        if ($repositoryLocation === '' || !str_starts_with($repositoryLocation, DIRECTORY_SEPARATOR)) {
            throw new \InvalidArgumentException('YENDA_STORAGE_DIR must be a non-empty absolute path.');
        }

        $repositoryLocation = rtrim($repositoryLocation, DIRECTORY_SEPARATOR);
        if ($repositoryLocation === '') {
            throw new \InvalidArgumentException('YENDA_STORAGE_DIR must not point to the filesystem root.');
        }

        self::$repositoryLocation = $repositoryLocation . DIRECTORY_SEPARATOR;
    }

    private static function repositoryLocationFromEnvironment(): string
    {
        foreach ([
            $_SERVER['YENDA_STORAGE_DIR'] ?? null,
            $_ENV['YENDA_STORAGE_DIR'] ?? null,
            getenv('YENDA_STORAGE_DIR') ?: null,
        ] as $configuredLocation) {
            if (is_string($configuredLocation) && trim($configuredLocation) !== '') {
                return $configuredLocation;
            }
        }

        // Preserve the historical local installation until it is explicitly
        // configured. The production preflight rejects this legacy fallback.
        return self::LEGACY_REPOSITORY_LOCATION;
    }
/*
    private string $repositoryLocation = "";

    public YendaStorageManager(String repositoryLocation) throws InstantiationException {
        this.repositoryLocation = repositoryLocation;

        if (!this.repositoryLocation.endsWith(File.separator)) {
            this.repositoryLocation = this.repositoryLocation + File.separator;
        }
    }
    
    public String getRepositoryLocation() {
    	return this.repositoryLocation;
    }
    
    
    public boolean updateViewSizeInfo(YLView view) {
        // render previews if possible
        // only generate previews/thumbnails if file is an image
        if (view.getMimeType() == null) {
            view.setMimeType("application/octet-stream");
        }
        // get image information
        try {
        	// set bitstream info
            Info imageInfo = new Info(new File(getDir(view) + view.getHash() + "_full.jpg").getCanonicalPath(), true);
            view.setWidth(imageInfo.getImageWidth());
            view.setHeight(imageInfo.getImageHeight());
        } catch (Exception e) {
        	System.out.println("Image size data update failed: " + e.getMessage());
            e.printStackTrace();
            return false;
        }

        return true;
    }

*/

    /**
     * Store a view file and generate preview images using ImageMagick
     * 
     * @param YLView $view The view entity
     * @param string $dataFile Path to the uploaded file
     * @return bool True when the original and every required derivative are durable
     * @throws \RuntimeException when media cannot be decoded, rendered, verified, or published
     */
    public function storeView(YLView $view, string $dataFile): bool
    {
        if (!$this->prepDir($view)) {
            throw new \RuntimeException('Could not prepare the persistent media directory.');
        }

        // Render previews if possible
        // Only generate previews/thumbnails if file is an image
        if ($view->getMimeType() === null) {
            $view->setMimeType("application/octet-stream");
        }

        if (strpos($view->getMimeType(), "image") === 0) {
            // File is an image - generate previews using ImageMagick
            $imageInfo = $this->getImageInfo($dataFile);

            // Set bitstream info
            $view->setWidth($imageInfo['width']);
            $view->setHeight($imageInfo['height']);

            // Preserve the Java client's historical navigation-width
            // calculation, but never pass an invalid zero-width geometry
            // to Imagick for small yet otherwise valid source images.
            $navWidth = max(1, (int) ($view->getWidth() / (12800 / $view->getHeight())));

            $viewDir = self::getDir($view);
            $hash = $view->getHash();

            // ImageMagick may be deliberately confined from writing to the
            // persistent repository by AppArmor or its own path policy. Render
            // into PHP's private temp directory, then publish through PHP after
            // verifying the complete file. This retains the legacy derivative
            // set without weakening the host's image-processing sandbox.
            $this->executeImageMagick($dataFile, $viewDir . $hash . "_full.jpg");
            $this->executeImageMagick($dataFile, $viewDir . $hash . "_preview.jpg", "400x400");
            $this->executeImageMagick($dataFile, $viewDir . $hash . "_nav.jpg", $navWidth . "x128");
            $this->executeImageMagick($dataFile, $viewDir . $hash . "_thumb.jpg", "128x128");
        }

        // Publish the exact original bytes through the same verified, atomic
        // cross-filesystem path used for rendered derivatives. The controller
        // removes the upload temp file after the transaction commits.
        $originalFile = self::getDir($view) . $view->getHash() . ".original";
        $this->publishFile($dataFile, $originalFile, 'original bitstream', $view->getHash());

        return true;
    }

    /**
     * Get image dimensions using PHP Imagick extension
     * 
     * @param string $imagePath Path to the image file
     * @return array{width: int, height: int}
     */
    private function getImageInfo(string $imagePath): array
    {
        $imagick = null;
        try {
            if (!class_exists(\Imagick::class)) {
                throw new \RuntimeException('The PHP Imagick extension is unavailable.');
            }
            $imagick = new \Imagick($imagePath);
            $width = $imagick->getImageWidth();
            $height = $imagick->getImageHeight();
            if ($width < 1 || $height < 1) {
                throw new \RuntimeException('The image has invalid dimensions.');
            }

            return [
                'width' => $width,
                'height' => $height
            ];
        } catch (\Throwable $exception) {
            throw new \RuntimeException('Image identification failed: '.$exception->getMessage(), 0, $exception);
        } finally {
            if ($imagick instanceof \Imagick) {
                $imagick->clear();
                $imagick->destroy();
            }
        }
    }

    /**
     * Resize and save image using PHP Imagick extension
     * 
     * @param string $inputFile Input file path
     * @param string $outputFile Output file path
     * @param string|null $resize Optional resize specification (e.g., "400x400")
     */
    private function executeImageMagick(string $inputFile, string $outputFile, ?string $resize = null): void
    {
        $imagick = null;
        $temporaryOutput = tempnam(sys_get_temp_dir(), 'yenda-render-');
        if (!is_string($temporaryOutput)) {
            throw new \RuntimeException('Could not allocate temporary image output.');
        }
        $this->ensureOwnerPermissions($temporaryOutput, 0600, 'Temporary image output');

        try {
            if (!class_exists(\Imagick::class)) {
                throw new \RuntimeException('The PHP Imagick extension is unavailable.');
            }
            $imagick = new \Imagick($inputFile);

            // Set image format to JPEG
            $imagick->setImageFormat('jpeg');

            if ($resize !== null) {
                // Parse resize format (e.g., "400x400" or "128x128")
                [$width, $height] = explode('x', $resize);
                $width = (int)$width;
                $height = (int)$height;

                // Resize with best fit (maintains aspect ratio)
                // Parameters: columns, rows, filter, blur, fit (true = maintain aspect ratio)
                $imagick->resizeImage($width, $height, \Imagick::FILTER_LANCZOS, 1, true);
            }

            if (!$imagick->writeImage($temporaryOutput)) {
                throw new \RuntimeException('ImageMagick did not write the rendered image.');
            }
            $imagick->clear();
            $imagick->destroy();
            $imagick = null;

            $this->publishFile($temporaryOutput, $outputFile, 'image derivative '.basename($outputFile));
        } catch (\Throwable $exception) {
            throw new \RuntimeException(
                'Image derivative '.basename($outputFile).' failed: '.$exception->getMessage(),
                0,
                $exception,
            );
        } finally {
            if ($imagick instanceof \Imagick) {
                $imagick->clear();
                $imagick->destroy();
            }
            if (is_file($temporaryOutput)) {
                @unlink($temporaryOutput);
            }
        }
    }

    /**
     * Copy a complete file into the repository and expose it with a same-volume
     * rename so readers can never observe a partial derivative or bitstream.
     */
    private function publishFile(
        string $sourceFile,
        string $destinationFile,
        string $label,
        ?string $expectedSha256 = null,
    ): void {
        if (!is_file($sourceFile) || !is_readable($sourceFile)) {
            throw new \RuntimeException(ucfirst($label).' source is not readable.');
        }

        $destinationDirectory = dirname($destinationFile);
        if (!is_dir($destinationDirectory) || !is_writable($destinationDirectory)) {
            throw new \RuntimeException(ucfirst($label).' destination directory is not writable.');
        }

        try {
            $suffix = bin2hex(random_bytes(8));
        } catch (\Throwable $exception) {
            throw new \RuntimeException('Could not allocate a secure media staging name.', 0, $exception);
        }
        $stagedFile = $destinationFile.'.part-'.$suffix;

        try {
            $sourceSize = filesize($sourceFile);
            if (!is_int($sourceSize) || $sourceSize < 1) {
                throw new \RuntimeException(ucfirst($label).' source is empty.');
            }
            if (!$this->quietFileOperation(
                static fn (): bool => copy($sourceFile, $stagedFile),
                'Could not copy '.$label.' into persistent media storage',
            )) {
                throw new \RuntimeException('Could not copy '.$label.' into persistent media storage.');
            }
            // A restrictive FPM umask or inherited ACL may create a file that
            // is writable but not readable by its creator. Preserve all
            // inherited group/ACL permissions while guaranteeing only the
            // owner access required for verification and later delivery.
            $this->ensureOwnerPermissions($stagedFile, 0600, ucfirst($label).' staging file');
            clearstatcache(true, $stagedFile);
            if (!is_file($stagedFile) || filesize($stagedFile) !== $sourceSize) {
                throw new \RuntimeException(ucfirst($label).' staging copy is incomplete.');
            }

            if ($expectedSha256 !== null) {
                $storedHash = hash_file('sha256', $stagedFile);
                if (!is_string($storedHash) || !hash_equals($expectedSha256, $storedHash)) {
                    throw new \RuntimeException(ucfirst($label).' staging checksum does not match the upload.');
                }
            }

            if (!$this->quietFileOperation(
                static fn (): bool => rename($stagedFile, $destinationFile),
                'Could not publish '.$label.' in persistent media storage',
            )) {
                throw new \RuntimeException('Could not publish '.$label.' in persistent media storage.');
            }
        } finally {
            if (is_file($stagedFile)) {
                @unlink($stagedFile);
            }
        }
    }

    /**
     * Preserve the useful warning text from filesystem functions without
     * sending it to a separate PHP-FPM error destination.
     */
    private function quietFileOperation(callable $operation, string $failureMessage): bool
    {
        error_clear_last();
        $succeeded = @$operation();
        if ($succeeded) {
            return true;
        }

        $error = error_get_last();
        $detail = is_array($error) && is_string($error['message'] ?? null)
            ? trim($error['message'])
            : '';
        if ($detail !== '') {
            throw new \RuntimeException($failureMessage.': '.$detail);
        }

        return false;
    }

    /**
     * Add required owner bits without replacing group, named-ACL, or other
     * access inherited from the storage administrator's repository policy.
     */
    private function ensureOwnerPermissions(string $path, int $requiredPermissions, string $label): void
    {
        clearstatcache(true, $path);
        $permissions = fileperms($path);
        if (!is_int($permissions)) {
            throw new \RuntimeException($label.' permissions could not be inspected.');
        }

        $currentPermissions = $permissions & 0777;
        if (($currentPermissions & $requiredPermissions) === $requiredPermissions) {
            return;
        }

        $targetPermissions = $currentPermissions | $requiredPermissions;
        if (!$this->quietFileOperation(
            static fn (): bool => chmod($path, $targetPermissions),
            $label.' permissions could not be normalized',
        )) {
            throw new \RuntimeException($label.' permissions could not be normalized.');
        }

        clearstatcache(true, $path);
        $normalizedPermissions = fileperms($path);
        if (!is_int($normalizedPermissions) || (($normalizedPermissions & $requiredPermissions) !== $requiredPermissions)) {
            throw new \RuntimeException($label.' remains inaccessible after permission normalization.');
        }
    }

    private function isOwnedByEffectiveUser(string $path): bool
    {
        $owner = fileowner($path);
        $effectiveUser = function_exists('posix_geteuid') ? posix_geteuid() : getmyuid();

        return is_int($owner) && is_int($effectiveUser) && $owner === $effectiveUser;
    }

    /**
     * Prepare directory structure for a view (create if not exists)
     * 
     * @param YLView $view The view entity
     * @return bool True if directory exists or was created successfully
     */
    private function prepDir(YLView $view): bool
    {
        $repositoryDirectory = rtrim(self::getRepositoryLocation(), DIRECTORY_SEPARATOR);
        $projectDirectory = rtrim(self::getDirForProject($view->getProject()), DIRECTORY_SEPARATOR);
        $viewDirectory = rtrim(self::getDir($view), DIRECTORY_SEPARATOR);

        foreach ([$repositoryDirectory, $projectDirectory, $viewDirectory] as $index => $directory) {
            if (is_dir($directory)) {
                if ($this->isOwnedByEffectiveUser($directory)) {
                    $this->ensureOwnerPermissions($directory, 0700, 'Persistent media directory');
                }
                continue;
            }

            try {
                $created = $this->quietFileOperation(
                    static fn (): bool => mkdir($directory, 0755, $index === 0),
                    'Failed to create persistent media directory',
                );
            } catch (\RuntimeException $exception) {
                // Another request may create the project directory between the
                // existence check and mkdir. A real directory is sufficient;
                // never mask any other filesystem failure.
                if (!is_dir($directory)) {
                    throw $exception;
                }
                $created = false;
            }
            if (!$created && !is_dir($directory)) {
                throw new \RuntimeException('Failed to create persistent media directory.');
            }
            if ($created) {
                $this->ensureOwnerPermissions($directory, 0700, 'Persistent media directory');
            }
        }

        return is_dir($viewDirectory)
            && is_executable($viewDirectory)
            && is_readable($viewDirectory)
            && is_writable($viewDirectory);
    }

/*

    public boolean removeView(YLView view) {
        if (!prepDir(view)) {
            return false;
        }

        // remove original bitstream
        File original = new File(getDir(view) + view.getHash() + ".original");
        if (original.exists()) {
            original.delete();
        }
        // remove rendered bitstreams
        File preview = new File(getDir(view) + view.getHash() + "_thumb.jpg");
        if (preview.exists()) {
            preview.delete();
        }
        preview = new File(getDir(view) + view.getHash() + "_nav.jpg");
        if (preview.exists()) {
            preview.delete();
        }
        preview = new File(getDir(view) + view.getHash() + "_preview.jpg");
        if (preview.exists()) {
            preview.delete();
        }
        preview = new File(getDir(view) + view.getHash() + "_full.jpg");
        if (preview.exists()) {
            preview.delete();
        }
        // remove directory
        File dir = new File(getDir(view));
        if (dir.isDirectory() && dir.exists()) {
            dir.delete();
        }

        return true;
    }
*/

    public static function getThumbnail(YLView $view):string {
/*
        if (!prepDir(view.getProject())) {
            return null;
        }
*/
        $file = YendaStorageManager::getDir($view).$view->getHash()."_thumb.jpg";
        return $file;
    }

    public static function getPreview(YLView $view):string {
        /*
                if (!prepDir(view.getProject())) {
                    return null;
                }
        */
        $file = YendaStorageManager::getDir($view).$view->getHash()."_preview.jpg";
        return $file;
    }
        
    public static function getHiRes(YLView $view):string {
        /*
                if (!prepDir(view.getProject())) {
                    return null;
                }
        */
        $file = YendaStorageManager::getDir($view).$view->getHash()."_full.jpg";
        return $file;
    }

    /**
     * Resolve an existing full JPEG derivative from trusted scalar database
     * fields. The repository path is never derived from a request segment and
     * symlinks escaping the configured repository are rejected.
     */
    public function resolveExistingFullDerivative(int $projectId, int $viewId, string $hash): ?string
    {
		return $this->resolveExistingJpegDerivative($projectId, $viewId, $hash, '_full.jpg');
	}

	/** Resolve a pre-generated legacy thumbnail without exposing its storage path. */
	public function resolveExistingThumbnailDerivative(int $projectId, int $viewId, string $hash): ?string
	{
		return $this->resolveExistingJpegDerivative($projectId, $viewId, $hash, '_thumb.jpg');
	}

	private function resolveExistingJpegDerivative(int $projectId, int $viewId, string $hash, string $suffix): ?string
	{
        if ($projectId < 1
            || $viewId < 1
            || strlen($hash) > 190
            || preg_match('/\A[A-Za-z0-9][A-Za-z0-9._-]*\z/D', $hash) !== 1
            || str_contains($hash, '..')
        ) {
            return null;
        }

        $repository = realpath(self::getRepositoryLocation());
        if (!is_string($repository) || !is_dir($repository)) {
            return null;
        }

        $candidate = self::getRepositoryLocation()
            .'P'.$projectId.DIRECTORY_SEPARATOR
            .'V'.$viewId.DIRECTORY_SEPARATOR
            .$hash.$suffix;
        $resolved = realpath($candidate);
        if (!is_string($resolved)
            || !str_starts_with($resolved, rtrim($repository, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR)
            || !is_file($resolved)
            || !is_readable($resolved)
        ) {
            return null;
        }

        return $resolved;
    }

    public static function getNav(YLView $view):string {
        /*
                if (!prepDir(view.getProject())) {
                    return null;
                }
        */
        $file = YendaStorageManager::getDir($view).$view->getHash()."_nav.jpg";
        /*
            if (view.getMimeType().startsWith("image")) {
                // load byte array as image
                try {
                    int navWidth = view.getWidth();
                    navWidth = navWidth / (12800 / view.getHeight());

                    // create nav size
                    IMOperation op = new IMOperation();
                    op.addImage();			// input
                    op.resize(navWidth, 128);
                    ConvertCmd convert = new ConvertCmd();
                    try { convert.run(op,new FileInputStream(getDir(view) + view.getHash() + ".original"), new FileOutputStream(getDir(view) + view.getHash() + "_nav.jpg")); }
                    catch (IOException|InterruptedException|IM4JavaException ex) { ex.printStackTrace(); }


                } catch (Exception ex) {
                    System.out.println("Nav image data creation failed: " + e.getMessage());
                    ex.printStackTrace();
                }
        */
        return $file;
    }

    public static function getOriginal(YLView $view):string {
        /*
                if (!prepDir(view.getProject())) {
                    return null;
                }
        */
        $file = YendaStorageManager::getDir($view).$view->getHash().".original";
        return $file;
    }

    private function getDirSize(string $dir): int {
        $size = 0;

        if (!is_dir($dir)) {
            return $size;
        }

        $files = scandir($dir);
        foreach ($files as $file) {
            if ($file === '.' || $file === '..') {
                continue;
            }

            $filePath = $dir . DIRECTORY_SEPARATOR . $file;
            
            if (is_dir($filePath)) {
                $size += $this->getDirSize($filePath);
            } else {
                if (strtolower(pathinfo($filePath, PATHINFO_EXTENSION)) === 'original' || 
                    strtolower(substr($filePath, -9)) === '.original') {
                    $size += filesize($filePath);
                }
            }
        }
        return $size;
    }

    public function getUsedSpaceProject(?YLProject $project): int {
        if ($project === null) {
            return 0;
        }
        
        try {
            return $this->getDirSize(self::getDirForProject($project));
        } catch (\Exception $e) {
            echo "QUOTA CALC ERROR!";
            return 0;
        }
    }
/*
    // http://www.java-tips.org/java-se-tips/java.io/reading-a-file-into-a-byte-array.html
    // TODO replace with own code
    public static byte[] getBytesFromFile(String filename) throws IOException {

        File file = new File(filename);
        InputStream is = new FileInputStream(file);

        // Get the size of the file
        long length = file.length();

        // Create the byte array to hold the data
        byte[] bytes = new byte[(int) length];

        // Read in the bytes
        int offset = 0;
        int numRead = 0;
        while (offset < bytes.length
                && (numRead = is.read(bytes, offset, bytes.length - offset)) >= 0) {
            offset += numRead;
        }

        if (offset < bytes.length) {
        	is.close();
            throw new IOException("Could not completely read file " + file);
        }

        // Close the input stream and return bytes
        is.close();
        return bytes;
    }
*/
    private static function getDirForProject(YLProject $project): string {
        return self::getRepositoryLocation() . "P" . $project->getId() . DIRECTORY_SEPARATOR;
    }

    private static function getDir(YLView $view):string {
        return self::getRepositoryLocation()."P".$view->getProject()->getId().DIRECTORY_SEPARATOR."V".$view->getId().DIRECTORY_SEPARATOR;
    }

    /*
    private boolean prepDir(YLProject project) {
        File dir = new File(getDirForProject(project));
        if (!dir.exists()) {
            dir.mkdir();
        }

        if (!dir.exists()) {
            return false;
        }

        return true;
    }

    private boolean prepDir(YLView view) {
        File dir = new File(getDir(view));
        if (!dir.exists()) {
            dir.mkdirs();
        }

        if (!dir.exists()) {
            return false;
        }

        return true;
    }
*/
}
