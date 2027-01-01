<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ArrayParameterType;
use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class PublicationDraftRegistryReadiness
{
    public function __construct(
        private readonly PublicationDraftRegistrySchema $schema,
        private readonly ProjectIdentityRegistryReadiness $identityReadiness,
        private readonly Connection $connection,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')]
        private readonly bool $enabled,
        private readonly ?PublicationRightsPolicy $rightsPolicy = null,
    ) {
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    public function isServingEnabled(): bool { return $this->enabled && $this->identityReadiness->isServingEnabled(); }

    /** @return array{ok:bool,enabled:bool,message:string} */
    public function check(): array
    {
        if (!$this->enabled) {
            return ['ok' => true, 'enabled' => false, 'message' => 'disabled; additive draft schema is not required'];
        }
        $identity = $this->identityReadiness->check();
        if (!$identity['enabled'] || !$identity['ok']) {
            return ['ok' => false, 'enabled' => true, 'message' => 'Portable Project identity registry must be enabled and healthy first.'];
        }
        $status = $this->schema->status();
        if (!$status['compatible']) {
            return ['ok' => false, 'enabled' => true, 'message' => implode(' ', $status['errors'])];
        }
        try {
            $invalid = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::PUBLICATION.' p '
                .'LEFT JOIN '.PublicationDraftRegistrySchema::DRAFT.' d ON d.publication_id = p.id '
                .'LEFT JOIN '.ProjectIdentityRegistrySchema::TABLE.' i ON i.id = p.project_identity_id '
                .'WHERE p.schema_version <> :version OR p.lifecycle_state NOT IN (:active, :discarded) OR d.publication_id IS NULL OR d.draft_version < 1 OR i.id IS NULL',
                ['version' => PublicationDraftRegistrySchema::VERSION, 'active' => 'ACTIVE', 'discarded' => 'DISCARDED'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE LENGTH(object_uuid) <> 16 OR inclusion_state NOT IN (:included, :excluded) OR position < 0',
                ['included' => 'INCLUDED', 'excluded' => 'EXCLUDED'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::VIEW_SELECTION.' WHERE LENGTH(view_uuid) <> 16 OR inclusion_state NOT IN (:included, :excluded) OR position < 0',
                ['included' => 'INCLUDED', 'excluded' => 'EXCLUDED'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::LAYER_SELECTION.' WHERE LENGTH(layer_uuid) <> 16 OR inclusion_state NOT IN (:included, :excluded) OR position < 0',
                ['included' => 'INCLUDED', 'excluded' => 'EXCLUDED'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::DEPENDENCY.' WHERE LENGTH(decision_key) <> 32 OR LENGTH(source_layer_uuid) <> 16 '
                .'OR (target_uuid IS NOT NULL AND LENGTH(target_uuid) <> 16) OR dependency_kind NOT IN (:link, :tag) OR decision NOT IN (:include, :omit)',
                ['link' => 'LINK', 'tag' => 'TAG', 'include' => 'INCLUDE', 'omit' => 'OMIT'],
            );
            $allowedRights = ($this->rightsPolicy ?? new PublicationRightsPolicy())->allowedUris();
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' WHERE LENGTH(scope_uuid) <> 16 '
                .'OR scope_type NOT IN (:publication, :object, :view) OR inheritance_mode NOT IN (:inherit, :override) '
                .'OR rights_review_state NOT IN (:unreviewed, :with, :without) '
                .'OR (rights_review_state IN (:unreviewed, :without) AND rights_uri IS NOT NULL) '
                .'OR (rights_review_state = :with AND (rights_uri IS NULL OR rights_uri NOT IN (:allowed))) '
                .'OR statement_review_state NOT IN (:unreviewed, :present, :absent) '
                .'OR provider_review_state NOT IN (:unreviewed, :present, :absent) '
                .'OR homepage_review_state NOT IN (:unreviewed, :present, :absent)',
                [
                    'publication' => 'PUBLICATION', 'object' => 'OBJECT', 'view' => 'VIEW',
                    'inherit' => 'INHERIT', 'override' => 'OVERRIDE',
                    'unreviewed' => 'UNREVIEWED', 'with' => 'REVIEWED_WITH_RIGHTS', 'without' => 'REVIEWED_WITHOUT_RIGHTS',
                    'allowed' => $allowedRights, 'present' => 'REVIEWED_PRESENT', 'absent' => 'REVIEWED_ABSENT',
                ],
                ['allowed' => ArrayParameterType::STRING],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::PUBLICATION.' p WHERE NOT EXISTS ('
                .'SELECT 1 FROM '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s WHERE s.publication_id = p.id AND s.scope_type = :type AND s.scope_uuid = :zero)',
                ['type' => 'PUBLICATION', 'zero' => str_repeat("\0", 16)],
                ['zero' => \Doctrine\DBAL\ParameterType::BINARY],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::VIEW_REVIEW.' WHERE LENGTH(view_uuid) <> 16 OR LENGTH(effective_scope_uuid) <> 16 OR LENGTH(configuration_digest) <> 32 '
                .'OR effective_scope_type NOT IN (:publication, :object, :view)',
                ['publication' => 'PUBLICATION', 'object' => 'OBJECT', 'view' => 'VIEW'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::TEXT.' WHERE field_kind NOT IN (:label, :summary) OR language = :empty',
                ['label' => 'LABEL', 'summary' => 'SUMMARY', 'empty' => ''],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::HOMEPAGE.' WHERE owner_kind NOT IN (:provider, :publication) OR position < 0',
                ['provider' => 'PROVIDER', 'publication' => 'PUBLICATION'],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::AUDIT_ENTITY.' WHERE LENGTH(entity_uuid) <> 16 OR entity_type NOT IN (:project, :publication, :group, :object, :view, :layer, :tag)',
                ['project' => 'PROJECT', 'publication' => 'PUBLICATION', 'group' => 'GROUP', 'object' => 'OBJECT', 'view' => 'VIEW', 'layer' => 'LAYER', 'tag' => 'TAG'],
            );
            foreach ($this->connection->executeQuery('SELECT publication_uuid FROM '.PublicationDraftRegistrySchema::PUBLICATION)->iterateColumn() as $uuid) {
                if (is_resource($uuid)) {
                    $uuid = stream_get_contents($uuid);
                }
                if (!is_string($uuid) || strlen($uuid) !== 16 || Uuid::fromBytes($uuid)->getVersion() !== 4) {
                    ++$invalid;
                }
            }
        } catch (\Throwable $exception) {
            return ['ok' => false, 'enabled' => true, 'message' => 'Draft consistency inspection failed: '.$exception->getMessage()];
        }

        return [
            'ok' => $invalid === 0,
            'enabled' => true,
            'message' => $invalid === 0
                ? PublicationDraftRegistrySchema::PROFILE.' installed and internally consistent (private editorial drafts only; no public access)'
                : sprintf('%s contains %d invalid or orphaned row(s).', PublicationDraftRegistrySchema::PROFILE, $invalid),
        ];
    }
}
