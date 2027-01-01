<?php

namespace App;

use App\Repository\YendaStorageManager;

/**
 * Central Symfony application class for managing global application state.
 * Initialized once at application startup via kernel event listener.
 * All controllers can access the storage manager instance via this class.
 */
class YendaApplication
{
    private static ?YendaStorageManager $storageManager = null;

    /**
     * Initialize the YendaApplication (called once by kernel event listener)
     */
    public static function initialize(): void
    {
        if (self::$storageManager === null) {
            self::$storageManager = new YendaStorageManager();
        }
    }

    /**
     * Get the application-wide YendaStorageManager instance
     */
    public static function getStorageManager(): YendaStorageManager
    {
        if (self::$storageManager === null) {
            self::initialize();
        }
        return self::$storageManager;
    }

    /**
     * Check if storage manager is initialized
     */
    public static function isInitialized(): bool
    {
        return self::$storageManager !== null;
    }
}
