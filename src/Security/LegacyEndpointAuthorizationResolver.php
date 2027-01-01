<?php

namespace App\Security;

use App\Attribute\PublicationTokenRequired;
use App\Attribute\PublicEndpoint;
use App\Attribute\Secured;
use ReflectionClass;
use ReflectionMethod;
use Symfony\Component\HttpFoundation\Request;

final class LegacyEndpointAuthorizationResolver
{
    public function requiresBasicAuth(Request $request): bool
    {
        if ($request->isMethod(Request::METHOD_OPTIONS)) {
            return false;
        }

        $controller = $this->resolveController($request);
        if ($controller === null) {
            return false;
        }

        if ($this->hasMethodAttribute($controller['method'], PublicEndpoint::class)) {
            return false;
        }

        if ($this->hasMethodAttribute($controller['method'], PublicationTokenRequired::class)) {
            return false;
        }

        return str_starts_with($request->getPathInfo(), '/api/legacy/')
            || $request->getPathInfo() === '/api/legacy'
            || $this->hasMethodAttribute($controller['method'], Secured::class)
            || $this->hasClassAttribute($controller['class'], Secured::class);
    }

    public function extractPublicationProjectId(Request $request): ?int
    {
        if ($request->isMethod(Request::METHOD_OPTIONS)) {
            return null;
        }

        $controller = $this->resolveController($request);
        if ($controller === null) {
            return null;
        }

        $attribute = $this->getPublicationTokenAttribute($controller['method']);
        if (!$attribute instanceof PublicationTokenRequired) {
            return null;
        }

        $projectId = $request->attributes->get($attribute->projectIdParameter);

        return is_numeric($projectId) ? (int) $projectId : null;
    }

    /**
     * @return array{class: ReflectionClass, method: ReflectionMethod}|null
     */
    private function resolveController(Request $request): ?array
    {
        $controller = $request->attributes->get('_controller');

        if (is_string($controller) && str_contains($controller, '::')) {
            [$className, $methodName] = explode('::', $controller, 2);
        } elseif (is_array($controller) && count($controller) === 2) {
            $className = is_object($controller[0]) ? $controller[0]::class : $controller[0];
            $methodName = $controller[1];
        } else {
            return null;
        }

        if (!is_string($className) || !is_string($methodName) || !class_exists($className) || !method_exists($className, $methodName)) {
            return null;
        }

        return [
            'class' => new ReflectionClass($className),
            'method' => new ReflectionMethod($className, $methodName),
        ];
    }

    private function hasClassAttribute(ReflectionClass $class, string $attributeClass): bool
    {
        return $class->getAttributes($attributeClass) !== [];
    }

    private function hasMethodAttribute(ReflectionMethod $method, string $attributeClass): bool
    {
        return $method->getAttributes($attributeClass) !== [];
    }

    private function getPublicationTokenAttribute(ReflectionMethod $method): ?PublicationTokenRequired
    {
        $attributes = $method->getAttributes(PublicationTokenRequired::class);
        if ($attributes === []) {
            return null;
        }

        $instance = $attributes[0]->newInstance();

        return $instance instanceof PublicationTokenRequired ? $instance : null;
    }
}
