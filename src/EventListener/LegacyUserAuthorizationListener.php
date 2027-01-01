<?php

namespace App\EventListener;

use App\Attribute\SelfOrSysopRequired;
use App\Attribute\SysopRequired;
use App\Security\LegacyUserAccessChecker;
use ReflectionMethod;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

final class LegacyUserAuthorizationListener implements EventSubscriberInterface
{
    public function __construct(private readonly LegacyUserAccessChecker $accessChecker)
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

        $sysopAttributes = $method->getAttributes(SysopRequired::class);
        $selfAttributes = $method->getAttributes(SelfOrSysopRequired::class);
        if ($sysopAttributes === [] && $selfAttributes === []) {
            return;
        }
        if ($this->isSysop($request)) {
            return;
        }
        if ($sysopAttributes !== []) {
            $this->deny($event, Response::HTTP_FORBIDDEN);
            return;
        }

        $currentUserId = $request->attributes->get('yenda.userID');
        if (!is_numeric($currentUserId)) {
            $this->deny($event, Response::HTTP_UNAUTHORIZED);
            return;
        }

        $policy = $selfAttributes[0]->newInstance();
        $targetUserId = $this->extractTargetUserId($request, $policy);
        if ($targetUserId === null) {
            $this->deny($event, Response::HTTP_NOT_ACCEPTABLE);
            return;
        }
        if ($targetUserId === (int) $currentUserId) {
            return;
        }

        try {
            if (!$this->accessChecker->userExists($targetUserId)) {
                // Preserve the Java-compatible controller response for an unknown user.
                return;
            }
        } catch (\Throwable) {
            $this->deny($event, Response::HTTP_SERVICE_UNAVAILABLE);
            return;
        }

        $this->deny($event, Response::HTTP_FORBIDDEN);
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

    private function extractTargetUserId(Request $request, SelfOrSysopRequired $policy): ?int
    {
        if ($policy->routeParameter !== null) {
            return $this->normalizeUserId($request->attributes->get($policy->routeParameter));
        }

        try {
            $payload = json_decode($request->getContent(), true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }
        if (!is_array($payload) || array_is_list($payload) || !array_key_exists($policy->payloadField, $payload)) {
            return null;
        }

        return $this->normalizeUserId($payload[$policy->payloadField]);
    }

    private function normalizeUserId(mixed $value): ?int
    {
        if (!(is_int($value) || (is_string($value) && ctype_digit($value)))) {
            return null;
        }
        $userId = (int) $value;

        return $userId > 0 ? $userId : null;
    }

    private function deny(RequestEvent $event, int $status): void
    {
        $response = new Response('', $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }
}
