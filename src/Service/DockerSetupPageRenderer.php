<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\HttpFoundation\Response;

final class DockerSetupPageRenderer
{
    public function render(): Response
    {
        $version = htmlspecialchars('v'.YendaReleaseVersion::VERSION.' · Build '.YendaReleaseVersion::BUILD, ENT_QUOTES);
        $response = new Response(<<<HTML
<!doctype html>
<html lang="de">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Yenda · Ersteinrichtung</title>
    <link rel="stylesheet" href="/app/setup/setup.css">
    <script src="/app/setup/setup.js" defer></script>
</head>
<body>
    <button class="language-switch" type="button" id="language-switch" aria-label="Switch to English" title="Switch to English">
        <span aria-hidden="true">🌐</span><span id="language-code">DE</span>
    </button>
    <main class="setup-card" aria-labelledby="setup-title">
        <header class="setup-header">
            <span class="brand-mark" aria-hidden="true">Y</span>
            <div><h1 id="setup-title">Yenda</h1><p data-i18n="subtitle">Sichere Ersteinrichtung</p></div>
        </header>

        <section id="setup-loading" class="setup-state" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <h2 data-i18n="preparingTitle">Installation wird vorbereitet</h2>
            <p data-i18n="preparingText">Yenda prüft die leere Installation. Dies dauert normalerweise nur einen Moment.</p>
        </section>

        <section id="setup-progress" class="setup-state" hidden aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <h2 data-i18n="installingTitle">Yenda wird eingerichtet</h2>
            <p data-i18n="installingText">Konto und Projekt werden sicher angelegt. Sie können diese Seite geöffnet lassen.</p>
        </section>

        <section id="setup-blocked" class="setup-state setup-state--error" hidden role="alert">
            <span class="state-icon" aria-hidden="true">!</span>
            <h2 data-i18n="blockedTitle">Einrichtung benötigt Unterstützung</h2>
            <p data-i18n="blockedText">Yenda hat nichts automatisch repariert. Prüfen Sie die Setup-Protokolle anhand der Referenz unten.</p>
            <p id="correlation-wrap" hidden><span data-i18n="reference">Referenz</span>: <code id="correlation-id"></code></p>
        </section>

        <form id="setup-form" hidden novalidate>
            <nav class="step-navigation" aria-label="Einrichtungsschritte" data-i18n-aria="stepsLabel">
                <ol>
                    <li class="is-current" data-step-marker="0"><span>1</span><b data-i18n="accountStep">Konto</b></li>
                    <li data-step-marker="1"><span>2</span><b data-i18n="projectStep">Projekt</b></li>
                    <li data-step-marker="2"><span>3</span><b data-i18n="reviewStep">Prüfen</b></li>
                </ol>
            </nav>
            <div id="form-error" class="form-message form-message--error" hidden role="alert"></div>

            <fieldset data-step="0">
                <legend data-i18n="accountTitle">Ihr Systemoperator-Konto</legend>
                <p class="step-intro" data-i18n="accountIntro">Dieses Konto verwaltet die Installation. Der Benutzername ist aus Kompatibilitätsgründen „sysop“.</p>
                <div class="field-grid field-grid--two">
                    <label><span data-i18n="firstName">Vorname</span><input name="firstName" autocomplete="given-name" maxlength="100" required></label>
                    <label><span data-i18n="lastName">Nachname</span><input name="lastName" autocomplete="family-name" maxlength="100" required></label>
                </div>
                <label><span data-i18n="email">E-Mail-Adresse</span><input name="email" type="email" autocomplete="email" maxlength="255" required></label>
                <label><span data-i18n="username">Benutzername</span><input value="sysop" autocomplete="username" disabled aria-describedby="username-note"><small id="username-note" data-i18n="usernameNote">Für alte und neue Yenda-Clients identisch.</small></label>
                <div class="field-grid field-grid--two">
                    <label><span data-i18n="password">Passwort</span><input name="password" type="password" autocomplete="new-password" minlength="6" maxlength="4096" required></label>
                    <label><span data-i18n="confirmPassword">Passwort wiederholen</span><input name="passwordConfirmation" type="password" autocomplete="new-password" minlength="6" maxlength="4096" required></label>
                </div>
                <label class="checkbox"><input id="show-password" type="checkbox"><span data-i18n="showPassword">Passwort anzeigen</span></label>
                <label id="proof-field" hidden><span data-i18n="setupProof">Einrichtungsnachweis</span><input name="setupProof" autocomplete="off" inputmode="text" pattern="[a-f0-9]{64}" maxlength="64"><small data-i18n="proofNote">Geben Sie den einmaligen Nachweis aus dem Administratorbefehl ein.</small></label>
            </fieldset>

            <fieldset data-step="1" hidden>
                <legend data-i18n="projectTitle">Ihr erstes Projekt</legend>
                <p class="step-intro" data-i18n="projectIntro">Sie können später weitere Projekte, Benutzer und Sprachen hinzufügen.</p>
                <label><span data-i18n="projectName">Projektname</span><input name="projectTitle" maxlength="255" required></label>
                <label><span data-i18n="defaultLanguage">Standardsprache</span>
                    <select name="defaultLanguage" required>
                        <option value="de">Deutsch (de)</option><option value="en">English (en)</option>
                        <option value="fr">Français (fr)</option><option value="it">Italiano (it)</option><option value="es">Español (es)</option>
                    </select>
                </label>
                <label><span data-i18n="additionalLanguages">Weitere Sprachen (optional)</span><input name="additionalLanguages" placeholder="en, fr, it" maxlength="255" aria-describedby="language-note"><small id="language-note" data-i18n="languageNote">Sprachcodes durch Kommas trennen; maximal acht Sprachen insgesamt.</small></label>
            </fieldset>

            <fieldset data-step="2" hidden>
                <legend data-i18n="reviewTitle">Angaben prüfen</legend>
                <p class="step-intro" data-i18n="reviewIntro">Yenda legt nur dieses Konto und dieses Projekt an. Es werden keine Beispieldaten installiert.</p>
                <dl class="review-list">
                    <div><dt data-i18n="account">Konto</dt><dd id="review-account"></dd></div>
                    <div><dt data-i18n="email">E-Mail-Adresse</dt><dd id="review-email"></dd></div>
                    <div><dt data-i18n="project">Projekt</dt><dd id="review-project"></dd></div>
                    <div><dt data-i18n="languages">Sprachen</dt><dd id="review-languages"></dd></div>
                </dl>
                <div class="security-note"><span aria-hidden="true">✓</span><p data-i18n="securityNote">Es gibt kein voreingestelltes Passwort. Die temporäre Einrichtungsberechtigung wird nach erfolgreichem Abschluss widerrufen.</p></div>
                <div class="security-note security-note--options" id="account-security-options" hidden><span aria-hidden="true">🔐</span><p><span data-i18n="securityOptions">Nach der Anmeldung können Sie den Kontoschutz im Profil erweitern:</span> <strong id="account-security-option-list"></strong></p></div>
            </fieldset>

            <div class="form-actions">
                <button id="back-button" type="button" class="button button--secondary" hidden data-i18n="back">Zurück</button>
                <span></span>
                <button id="next-button" type="button" class="button button--primary" data-i18n="next">Weiter</button>
                <button id="submit-button" type="submit" class="button button--primary" hidden data-i18n="finish">Sicher einrichten</button>
            </div>
        </form>
        <footer><span data-i18n="footer">Lokale Yenda-Installation</span><span>{$version}</span></footer>
    </main>
    <noscript>JavaScript is required for the secure first-time setup.</noscript>
</body>
</html>
HTML);
        $response->headers->set('Cache-Control', 'no-store, private, max-age=0');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }
}
