<?php

namespace App\Controller;

use App\Attribute\ProjectAdminRequired;
use App\Attribute\Secured;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Security\ProjectUserDirectorySearchLimiter;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Privacy-preserving project member read model for the modern web client. */
#[Secured]
#[Route('/api/legacy/project-users', name: 'legacy_project_users_')]
final class ProjectUserManagementController extends AbstractController
{
    private const MINIMUM_QUERY_LENGTH = 3;
    private const MAXIMUM_QUERY_LENGTH = 254;
    private const MAXIMUM_RESULTS = 8;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly ProjectUserDirectorySearchLimiter $searchLimiter,
    ) {
    }

    #[Route('/{projectID<\d+>}', name: 'members', methods: ['GET'])]
    #[ProjectAdminRequired]
    public function members(int $projectID, Request $request): JsonResponse
    {
        $project = $this->getEntityManager()->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->noStoreJson(['error' => 'project_not_found'], Response::HTTP_NOT_FOUND);
        }

        $roles = $this->getEntityManager()->createQuery(
            'SELECT r, u FROM App\\Entity\\legacy\\YLRole r JOIN r.user u '
            .'WHERE r.project = :project AND LOWER(u.userName) <> :sysop '
            .'ORDER BY u.lastName ASC, u.firstName ASC, u.userName ASC'
        )->setParameter('project', $project)
            ->setParameter('sysop', 'sysop')
            ->getResult();

        $actorUserID = $this->actorUserID($request);
        $members = [];
        foreach ($roles as $role) {
            if (!$role instanceof YLRole) {
                continue;
            }
            $user = $role->getUser();
            $members[] = $this->userSummary($user) + [
                'role' => $role->getType()->name,
                'currentUser' => $actorUserID !== null && $user->getId() === $actorUserID,
            ];
        }

        return $this->noStoreJson([
            'projectID' => $projectID,
            'members' => $members,
        ]);
    }

    #[Route('/{projectID<\d+>}/candidates', name: 'candidates', methods: ['GET'])]
    #[ProjectAdminRequired]
    public function candidates(int $projectID, Request $request): JsonResponse
    {
        $project = $this->getEntityManager()->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->noStoreJson(['error' => 'project_not_found'], Response::HTTP_NOT_FOUND);
        }

        $query = $this->normalizeQuery($request->query->getString('q'));
        if (mb_strlen($query) < self::MINIMUM_QUERY_LENGTH) {
            return $this->noStoreJson([
                'minimumLength' => self::MINIMUM_QUERY_LENGTH,
                'candidates' => [],
            ]);
        }
        if (mb_strlen($query) > self::MAXIMUM_QUERY_LENGTH) {
            return $this->noStoreJson(['error' => 'query_too_long'], Response::HTTP_BAD_REQUEST);
        }

        $actorUserID = $this->actorUserID($request);
        $retryAfter = $this->searchLimiter->register(
            $actorUserID ?? 0,
            $request->attributes->getString('yenda.username'),
            $projectID,
        );
        if ($retryAfter > 0) {
            return $this->noStoreJson(
                ['error' => 'rate_limited'],
                Response::HTTP_TOO_MANY_REQUESTS,
                [
                    'Retry-After' => (string) $retryAfter,
                    'X-Yenda-RateLimit-Policy' => 'project-user-directory',
                ],
            );
        }

        $needle = mb_strtolower($query);
        $escapedNeedle = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $needle);
        $users = $this->getEntityManager()->createQuery(
            'SELECT u FROM App\\Entity\\legacy\\YLUser u '
            .'WHERE LOWER(u.userName) <> :sysop '
            .'AND NOT EXISTS ('
                .'SELECT existingRole.id FROM App\\Entity\\legacy\\YLRole existingRole '
                .'WHERE existingRole.user = u AND existingRole.project = :project'
            .') '
            .'AND ('
                ."LOWER(u.userName) LIKE :prefix ESCAPE '!' "
                ."OR LOWER(u.userName) LIKE :contains ESCAPE '!' "
                ."OR LOWER(u.firstName) LIKE :contains ESCAPE '!' "
                ."OR LOWER(u.lastName) LIKE :contains ESCAPE '!' "
                ."OR LOWER(u.email) LIKE :contains ESCAPE '!'"
            .') '
            .'ORDER BY u.lastName ASC, u.firstName ASC, u.userName ASC'
        )->setParameter('sysop', 'sysop')
            ->setParameter('project', $project)
            ->setParameter('prefix', $escapedNeedle.'%')
            ->setParameter('contains', '%'.$escapedNeedle.'%')
            ->setMaxResults(self::MAXIMUM_RESULTS)
            ->getResult();

        return $this->noStoreJson([
            'minimumLength' => self::MINIMUM_QUERY_LENGTH,
            'candidates' => array_values(array_map(
                fn (YLUser $user): array => $this->userSummary($user),
                array_filter($users, static fn (mixed $user): bool => $user instanceof YLUser),
            )),
        ]);
    }

    private function normalizeQuery(string $query): string
    {
        return trim((string) preg_replace('/\s+/u', ' ', $query));
    }

    /** @return array{id:int, firstName:string, lastName:string, userName:string} */
    private function userSummary(YLUser $user): array
    {
        return [
            'id' => $user->getId(),
            'firstName' => $user->getFirstName(),
            'lastName' => $user->getLastName(),
            'userName' => $user->getUserName(),
        ];
    }

    private function actorUserID(Request $request): ?int
    {
        $userID = $request->attributes->get('yenda.userID');

        return is_numeric($userID) ? (int) $userID : null;
    }

    private function noStoreJson(array $data, int $status = Response::HTTP_OK, array $headers = []): JsonResponse
    {
        $response = $this->json($data, $status, $headers);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $manager = $this->doctrine->getManager();
        if (!$manager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $manager;
    }
}
