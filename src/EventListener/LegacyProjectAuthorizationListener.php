<?php

namespace App\EventListener;

use App\Attribute\AnyProjectAdminRequired;
use App\Attribute\ProjectAccessRequired;
use App\Attribute\ProjectAdminRequired;
use App\Attribute\ProjectPayloadAccessRequired;
use App\Security\LegacyProjectAccessChecker;
use ReflectionMethod;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

final class LegacyProjectAuthorizationListener implements EventSubscriberInterface
{
    public function __construct(private readonly LegacyProjectAccessChecker $accessChecker)
    {
    }

    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::REQUEST => ['onKernelRequest', 14]];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }

        $request = $event->getRequest();
        $method = $this->resolveControllerMethod($request);
        if (!$method instanceof ReflectionMethod) {
            return;
        }

        $projectAttributes = $method->getAttributes(ProjectAdminRequired::class);
        $accessAttributes = $method->getAttributes(ProjectAccessRequired::class);
        $payloadAccessAttributes = $method->getAttributes(ProjectPayloadAccessRequired::class);
        $anyProjectAttributes = $method->getAttributes(AnyProjectAdminRequired::class);
        if ($projectAttributes === [] && $accessAttributes === [] && $payloadAccessAttributes === [] && $anyProjectAttributes === []) {
            return;
        }
        if ($this->isSysop($request)) {
            return;
        }

        $userId = $request->attributes->get('yenda.userID');
        if (!is_numeric($userId)) {
            $this->deny($event, Response::HTTP_UNAUTHORIZED);
            return;
        }

        if ($payloadAccessAttributes !== []) {
            $policy = $payloadAccessAttributes[0]->newInstance();
            $resourceIds = $this->extractPayloadResourceIds($request, $policy->resourceIdField, $policy->collection);
            if ($resourceIds === null || $resourceIds === []) {
                $this->deny($event, Response::HTTP_BAD_REQUEST);
                return;
            }

            try {
                $payloadProjectId = null;
                foreach ($resourceIds as $resourceId) {
                    $projectId = $this->accessChecker->findResourceProjectId($policy->resource, $resourceId);
                    if ($projectId === null) {
                        $this->deny($event, Response::HTTP_NOT_FOUND);
                        return;
                    }
                    if ($payloadProjectId !== null && $projectId !== $payloadProjectId) {
                        $this->deny($event, Response::HTTP_FORBIDDEN);
                        return;
                    }
                    $payloadProjectId = $projectId;
                    if (!$this->accessChecker->hasProjectAccess((int) $userId, $projectId, $policy->minimumRole)) {
                        $this->deny($event, Response::HTTP_FORBIDDEN);
                        return;
                    }
                }
            } catch (\Throwable) {
                $this->deny($event, Response::HTTP_SERVICE_UNAVAILABLE);
            }
            return;
        }

        try {
            if ($accessAttributes !== []) {
                // Repeated route policies are conjunctive and must resolve to
                // one project so multi-ID mutations cannot cross projects.
                $requestProjectId = null;
                foreach ($accessAttributes as $accessAttribute) {
                    $policy = $accessAttribute->newInstance();
                    if ($policy->resource !== null) {
                        $resourceId = $policy->resourceIdParameter !== null
                            ? $request->attributes->get($policy->resourceIdParameter)
                            : null;
                        if (!is_numeric($resourceId)) {
                            $this->deny($event, Response::HTTP_NOT_FOUND);
                            return;
                        }
                        $projectId = $this->accessChecker->findResourceProjectId($policy->resource, (int) $resourceId);
                    } else {
                        $projectIdValue = $request->attributes->get($policy->projectIdParameter);
                        $projectId = is_numeric($projectIdValue) ? (int) $projectIdValue : null;
                    }
                    if ($projectId === null) {
                        $this->deny($event, Response::HTTP_NOT_FOUND);
                        return;
                    }
                    if ($requestProjectId !== null && $projectId !== $requestProjectId) {
                        $this->deny($event, Response::HTTP_FORBIDDEN);
                        return;
                    }
                    $requestProjectId = $projectId;
                    if (!$this->accessChecker->hasProjectAccess((int) $userId, $projectId, $policy->minimumRole)) {
                        $this->deny($event, Response::HTTP_FORBIDDEN);
                        return;
                    }
                }
                $allowed = true;
            } elseif ($projectAttributes !== []) {
                $policy = $projectAttributes[0]->newInstance();
                $projectId = $request->attributes->get($policy->projectIdParameter);
                if (!is_numeric($projectId)) {
                    $this->deny($event, Response::HTTP_NOT_FOUND);
                    return;
                }
                $allowed = $this->accessChecker->isProjectAdmin((int) $userId, (int) $projectId);
            } else {
                $allowed = $this->accessChecker->isAdminInAnyProject((int) $userId);
            }
        } catch (\Throwable) {
            $this->deny($event, Response::HTTP_SERVICE_UNAVAILABLE);
            return;
        }

        if (!$allowed) {
            $this->deny($event, Response::HTTP_FORBIDDEN);
        }
    }

    private function resolveControllerMethod(Request $request): ?ReflectionMethod
    {
        $controller = $request->attributes->get('_controller');
        if (is_string($controller) && str_contains($controller, '::')) {
            [$class, $method] = explode('::', $controller, 2);
        } elseif (is_array($controller) && count($controller) === 2) {
            $class = is_object($controller[0]) ? $controller[0]::class : $controller[0];
            $method = $controller[1];
        } else {
            return null;
        }

        if (!is_string($class) || !is_string($method) || !class_exists($class) || !method_exists($class, $method)) {
            return null;
        }

        return new ReflectionMethod($class, $method);
    }

    private function isSysop(Request $request): bool
    {
        $username = $request->attributes->get('yenda.username');

        return is_string($username) && strcasecmp($username, 'sysop') === 0;
    }

    /** @return list<int>|null */
    private function extractPayloadResourceIds(Request $request, string $resourceIdField, bool $collection): ?array
    {
        try {
            $payload = json_decode($request->getContent(), true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        if ($collection) {
            if (!is_array($payload) || !array_is_list($payload)) {
                return null;
            }
            $records = $payload;
        } else {
            if (!is_array($payload) || array_is_list($payload)) {
                return null;
            }
            $records = [$payload];
        }

        $resourceIds = [];
        foreach ($records as $record) {
            if (!is_array($record) || !array_key_exists($resourceIdField, $record)) {
                return null;
            }
            $resourceId = $record[$resourceIdField];
            if (!(is_int($resourceId) || (is_string($resourceId) && ctype_digit($resourceId))) || (int) $resourceId < 1) {
                return null;
            }
            $resourceIds[(int) $resourceId] = (int) $resourceId;
        }

        return array_values($resourceIds);
    }

    private function deny(RequestEvent $event, int $status): void
    {
        $response = new Response('', $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }
}
