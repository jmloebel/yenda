<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use Doctrine\ORM\EntityManagerInterface;

/** Shared legacy-compatible initial Sysop/Project seed; callers own empty-database admission. */
final class InitialProjectSeed
{
    public function __construct(private readonly EntityManagerInterface $entityManager, private readonly LegacyProjectUpgrade $projectUpgrade) {}

    /** @param array<string, mixed> $payload */
    public function create(array $payload): array
    {
        $connection = $this->entityManager->getConnection();
        $connection->beginTransaction();
        try {
            $user = new YLUser($payload['firstName'], $payload['lastName'], $payload['email'], 'sysop', 'discarded-prepared-password');
            $user->setSalt($payload['passwordSalt']);
            $user->setPasswordHash($payload['passwordHash']);

            $project = new YLProject();
            $defaultLanguage = new YLLanguage($payload['defaultLanguage']);
            $defaultLanguage->setProject($project);
            $project->setDefaultLanguage($defaultLanguage);
            $project->getLanguages()->add($defaultLanguage);
            $defaultMetadata = new YLProjectMetadata($payload['defaultLanguage'], $payload['projectTitle'], $project);
            $project->getMetadata()->add($defaultMetadata);

            foreach ($payload['additionalLanguages'] as $languageCode) {
                if ($languageCode === $payload['defaultLanguage']) { continue; }
                $language = new YLLanguage($languageCode);
                $language->setProject($project);
                $project->getLanguages()->add($language);
                $metadata = new YLProjectMetadata($languageCode, '', $project);
                $project->getMetadata()->add($metadata);
                $this->entityManager->persist($language);
                $this->entityManager->persist($metadata);
            }

            $import = new YLGroup(GroupTypes::HIGROUP_IMPORT, false);
            $trash = new YLGroup(GroupTypes::HIGROUP_TRASH, false);
            $import->setProject($project);
            $trash->setProject($project);
            $role = new YLRole($user, $project, YL_Roles::ADMIN);
            $groupOrder = new YLPreference('groupSortOrder', '', $project);
            $templates = $this->systemTemplates($project);
            $upgradePreferences = $this->projectUpgrade->createMissingPreferences($project);

            foreach ([$user, $project, $defaultLanguage, $defaultMetadata, $import, $trash, $role, $groupOrder, ...$templates, ...$upgradePreferences] as $entity) {
                $this->entityManager->persist($entity);
            }
            $this->entityManager->flush();
            $connection->commit();
            return ['userId' => $user->getId(), 'projectId' => $project->getId()];
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) { $connection->rollBack(); }
            throw $exception;
        }
    }

    /** @return list<YLFlexMetadataTemplate> */
    private function systemTemplates(YLProject $project): array
    {
        $internal = new YLFlexMetadataTemplate();
        $internal->setNamespacePrefix('HIInternal');
        $internal->setNamespaceURI('http://hyperimage.ws/PeTAL/HIInternal/2.0');
        $internal->setNamespaceURL('http://hyperimage.ws/dev/schema/hiinternal_schema_v2.xsd');
        $internal->setProject($project);
        $internal->getEntries()->add(new YLFlexMetadataSet('note', $internal, true));
        $internal->getEntries()->add(new YLFlexMetadataSet('catchall', $internal, true));

        $base = new YLFlexMetadataTemplate();
        $base->setNamespacePrefix('HIBase');
        $base->setNamespaceURI('http://hyperimage.ws/PeTAL/HIBase/2.0');
        $base->setNamespaceURL('http://hyperimage.ws/dev/schema/HIBase_schema_v2.xsd');
        $base->setProject($project);
        $base->getEntries()->add(new YLFlexMetadataSet('title', $base, false));
        $base->getEntries()->add(new YLFlexMetadataSet('source', $base, false));
        $base->getEntries()->add(new YLFlexMetadataSet('comment', $base, true));
        $base->getEntries()->add(new YLFlexMetadataSet('content', $base, true));
        $project->getTemplates()->add($internal);
        $project->getTemplates()->add($base);

        return [$internal, $base];
    }

}
