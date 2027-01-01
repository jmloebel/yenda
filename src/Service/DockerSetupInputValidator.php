<?php

declare(strict_types=1);

namespace App\Service;

final class DockerSetupInputValidator
{
    public const MIN_PASSWORD_LENGTH = 6;
    public const MAX_PASSWORD_BYTES = 4096;
    public const MAX_LANGUAGES = 8;

    /**
     * @param array<string, mixed> $input
     * @return array{valid: bool, errors: list<string>, values?: array{firstName: string, lastName: string, email: string, password: string, projectTitle: string, defaultLanguage: string, additionalLanguages: list<string>}}
     */
    public function validate(array $input): array
    {
        $errors = [];
        $firstName = $this->text($input['firstName'] ?? null, 100);
        $lastName = $this->text($input['lastName'] ?? null, 100);
        $email = $this->text($input['email'] ?? null, 255);
        $projectTitle = $this->text($input['projectTitle'] ?? null, 255);
        $password = is_string($input['password'] ?? null) ? $input['password'] : '';
        $passwordConfirmation = is_string($input['passwordConfirmation'] ?? null) ? $input['passwordConfirmation'] : '';
        $defaultLanguage = $this->language($input['defaultLanguage'] ?? null);

        if ($firstName === null) { $errors[] = 'first_name_invalid'; }
        if ($lastName === null) { $errors[] = 'last_name_invalid'; }
        if ($email === null || filter_var($email, FILTER_VALIDATE_EMAIL) === false) { $errors[] = 'email_invalid'; }
        if ($projectTitle === null) { $errors[] = 'project_title_invalid'; }
        if ($defaultLanguage === null) { $errors[] = 'default_language_invalid'; }
        if (mb_strlen($password) < self::MIN_PASSWORD_LENGTH || strlen($password) > self::MAX_PASSWORD_BYTES) {
            $errors[] = 'password_invalid';
        }
        if (!hash_equals($password, $passwordConfirmation)) { $errors[] = 'password_confirmation_mismatch'; }

        $additional = [];
        if (!is_array($input['additionalLanguages'] ?? [])) {
            $errors[] = 'additional_languages_invalid';
        } else {
            foreach ($input['additionalLanguages'] as $language) {
                $normalized = $this->language($language);
                if ($normalized === null) {
                    $errors[] = 'additional_languages_invalid';
                    continue;
                }
                if ($normalized !== $defaultLanguage && !in_array($normalized, $additional, true)) {
                    $additional[] = $normalized;
                }
            }
        }
        if (count($additional) + 1 > self::MAX_LANGUAGES) {
            $errors[] = 'too_many_languages';
        }

        $errors = array_values(array_unique($errors));
        if ($errors !== []) {
            return ['valid' => false, 'errors' => $errors];
        }

        return [
            'valid' => true,
            'errors' => [],
            'values' => [
                'firstName' => $firstName,
                'lastName' => $lastName,
                'email' => $email,
                'password' => $password,
                'projectTitle' => $projectTitle,
                'defaultLanguage' => $defaultLanguage,
                'additionalLanguages' => $additional,
            ],
        ];
    }

    private function text(mixed $value, int $maximum): ?string
    {
        if (!is_string($value)) { return null; }
        $value = trim($value);
        if ($value === '' || mb_strlen($value) > $maximum || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $value) === 1) {
            return null;
        }

        return $value;
    }

    private function language(mixed $value): ?string
    {
        if (!is_string($value)) { return null; }
        $value = strtolower(trim($value));
        if (strlen($value) > 35 || preg_match('/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/D', $value) !== 1) {
            return null;
        }

        return $value;
    }
}
