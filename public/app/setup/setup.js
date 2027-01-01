(() => {
    'use strict';

    const copy = {
        de: {
            subtitle: 'Sichere Ersteinrichtung', preparingTitle: 'Installation wird vorbereitet',
            preparingText: 'Yenda prüft die leere Installation. Dies dauert normalerweise nur einen Moment.',
            installingTitle: 'Yenda wird eingerichtet', installingText: 'Konto und Projekt werden sicher angelegt. Sie können diese Seite geöffnet lassen.',
            blockedTitle: 'Einrichtung benötigt Unterstützung', blockedText: 'Yenda hat nichts automatisch repariert. Prüfen Sie die Setup-Protokolle anhand der Referenz unten.',
            reference: 'Referenz', stepsLabel: 'Einrichtungsschritte', accountStep: 'Konto', projectStep: 'Projekt', reviewStep: 'Prüfen',
            accountTitle: 'Ihr Systemoperator-Konto', accountIntro: 'Dieses Konto verwaltet die Installation. Der Benutzername ist aus Kompatibilitätsgründen „sysop“.',
            firstName: 'Vorname', lastName: 'Nachname', email: 'E-Mail-Adresse', username: 'Benutzername',
            usernameNote: 'Für alte und neue Yenda-Clients identisch.', password: 'Passwort', confirmPassword: 'Passwort wiederholen',
            showPassword: 'Passwort anzeigen', setupProof: 'Einrichtungsnachweis', proofNote: 'Geben Sie den einmaligen Nachweis aus dem Administratorbefehl ein.',
            projectTitle: 'Ihr erstes Projekt', projectIntro: 'Sie können später weitere Projekte, Benutzer und Sprachen hinzufügen.',
            projectName: 'Projektname', defaultLanguage: 'Standardsprache', additionalLanguages: 'Weitere Sprachen (optional)',
            languageNote: 'Sprachcodes durch Kommas trennen; maximal acht Sprachen insgesamt.', reviewTitle: 'Angaben prüfen',
            reviewIntro: 'Yenda legt nur dieses Konto und dieses Projekt an. Es werden keine Beispieldaten installiert.',
            account: 'Konto', project: 'Projekt', languages: 'Sprachen',
            securityNote: 'Es gibt kein voreingestelltes Passwort. Die temporäre Einrichtungsberechtigung wird nach erfolgreichem Abschluss widerrufen.',
            securityOptions: 'Nach der Anmeldung können Sie den Kontoschutz im Profil erweitern:', mfaOption: 'Authenticator-App', passkeyOption: 'Passkey',
            back: 'Zurück', next: 'Weiter', finish: 'Sicher einrichten', footer: 'Lokale Yenda-Installation',
            required: 'Bitte füllen Sie alle erforderlichen Felder korrekt aus.', passwordMismatch: 'Die beiden Passwörter stimmen nicht überein.',
            invalidLanguages: 'Verwenden Sie gültige Sprachcodes wie de, en oder fr.', tooManyLanguages: 'Es sind höchstens acht Projektsprachen möglich.',
            proofInvalid: 'Der Einrichtungsnachweis wurde nicht akzeptiert.', originRejected: 'Diese Seite wurde nicht über die konfigurierte Yenda-Adresse geöffnet.',
            httpsRequired: 'Eine entfernte Einrichtung ist nur über die konfigurierte HTTPS-Adresse möglich.',
            rateLimited: 'Zu viele Einrichtungsversuche. Bitte warten Sie und versuchen Sie es später erneut.',
            conflict: 'Die Einrichtung wurde bereits in einem anderen Fenster begonnen.', unavailable: 'Die Einrichtung ist vorübergehend nicht verfügbar. Bitte versuchen Sie es erneut.',
            retryable: 'Der Versuch wurde sicher zurückgesetzt. Prüfen Sie Ihre Angaben und versuchen Sie es erneut.',
            switchLanguage: 'Switch to English'
        },
        en: {
            subtitle: 'Secure first-time setup', preparingTitle: 'Preparing the installation',
            preparingText: 'Yenda is checking the empty installation. This normally takes only a moment.',
            installingTitle: 'Setting up Yenda', installingText: 'The account and Project are being created securely. You can leave this page open.',
            blockedTitle: 'Setup needs administrator attention', blockedText: 'Yenda did not attempt an automatic repair. Review the setup logs using the reference below.',
            reference: 'Reference', stepsLabel: 'Setup steps', accountStep: 'Account', projectStep: 'Project', reviewStep: 'Review',
            accountTitle: 'Your system operator account', accountIntro: 'This account manages the installation. Its username is “sysop” for legacy compatibility.',
            firstName: 'First name', lastName: 'Last name', email: 'Email address', username: 'Username',
            usernameNote: 'Identical for old and new Yenda clients.', password: 'Password', confirmPassword: 'Repeat password',
            showPassword: 'Show password', setupProof: 'Setup proof', proofNote: 'Enter the one-time proof shown by the administrator command.',
            projectTitle: 'Your first Project', projectIntro: 'You can add more Projects, users and languages later.',
            projectName: 'Project name', defaultLanguage: 'Default language', additionalLanguages: 'Additional languages (optional)',
            languageNote: 'Separate language codes with commas; eight languages maximum in total.', reviewTitle: 'Review your details',
            reviewIntro: 'Yenda creates only this account and this Project. No demonstration data is installed.',
            account: 'Account', project: 'Project', languages: 'Languages',
            securityNote: 'There is no default password. Temporary setup authority is revoked after successful completion.',
            securityOptions: 'After sign-in you can strengthen account security in your profile:', mfaOption: 'authenticator app', passkeyOption: 'passkey',
            back: 'Back', next: 'Continue', finish: 'Set up securely', footer: 'Local Yenda installation',
            required: 'Complete all required fields with valid values.', passwordMismatch: 'The two passwords do not match.',
            invalidLanguages: 'Use valid language codes such as de, en or fr.', tooManyLanguages: 'A Project can have at most eight languages.',
            proofInvalid: 'The setup proof was not accepted.', originRejected: 'This page was not opened through the configured Yenda address.',
            httpsRequired: 'Remote setup is available only through the configured HTTPS address.',
            rateLimited: 'Too many setup attempts. Wait before trying again.', conflict: 'Setup was already started in another window.',
            unavailable: 'Setup is temporarily unavailable. Please try again.', retryable: 'The attempt was safely reset. Review your details and try again.',
            switchLanguage: 'Zu Deutsch wechseln'
        }
    };

    const element = id => document.getElementById(id);
    const loading = element('setup-loading');
    const progress = element('setup-progress');
    const blocked = element('setup-blocked');
    const form = element('setup-form');
    const error = element('form-error');
    const proofField = element('proof-field');
    const next = element('next-button');
    const back = element('back-button');
    const submit = element('submit-button');
    const fields = [...form.querySelectorAll('fieldset[data-step]')];
    let language = (() => {
        try {
            const saved = localStorage.getItem('yenda.setup.language');
            if (saved === 'de' || saved === 'en') return saved;
        } catch (_) {}
        return navigator.language?.toLowerCase().startsWith('en') ? 'en' : 'de';
    })();
    let step = 0;
    let csrfToken = '';
    let proofRequired = false;
    let accountSecurity = {mfaAvailable: false, passkeysAvailable: false};
    let pendingPassword = '';
    let pollingTimer = 0;

    function translate() {
        document.documentElement.lang = language;
        document.querySelectorAll('[data-i18n]').forEach(node => {
            const key = node.dataset.i18n;
            if (copy[language][key]) node.textContent = copy[language][key];
        });
        document.querySelectorAll('[data-i18n-aria]').forEach(node => {
            const key = node.dataset.i18nAria;
            if (copy[language][key]) node.setAttribute('aria-label', copy[language][key]);
        });
        element('language-code').textContent = language.toUpperCase();
        element('language-switch').setAttribute('aria-label', copy[language].switchLanguage);
        element('language-switch').title = copy[language].switchLanguage;
        renderAccountSecurityOptions();
    }

    function renderAccountSecurityOptions() {
        const options = [];
        if (accountSecurity.mfaAvailable) options.push(copy[language].mfaOption);
        if (accountSecurity.passkeysAvailable) options.push(copy[language].passkeyOption);
        element('account-security-options').hidden = options.length === 0;
        element('account-security-option-list').textContent = options.join(' · ');
    }

    function showOnly(node) {
        [loading, progress, blocked, form].forEach(item => { item.hidden = item !== node; });
    }

    function showError(message) {
        error.textContent = message;
        error.hidden = false;
        error.focus?.();
    }

    function clearError() {
        error.hidden = true;
        error.textContent = '';
    }

    function displayStep(index) {
        step = Math.max(0, Math.min(fields.length - 1, index));
        fields.forEach((field, position) => { field.hidden = position !== step; });
        document.querySelectorAll('[data-step-marker]').forEach((marker, position) => {
            marker.classList.toggle('is-current', position === step);
            marker.classList.toggle('is-complete', position < step);
            if (position === step) marker.setAttribute('aria-current', 'step'); else marker.removeAttribute('aria-current');
        });
        back.hidden = step === 0;
        next.hidden = step === fields.length - 1;
        submit.hidden = step !== fields.length - 1;
        clearError();
        if (step === fields.length - 1) updateReview();
        fields[step].querySelector('input:not(:disabled), select')?.focus();
    }

    function currentStepValid() {
        const controls = [...fields[step].querySelectorAll('input, select')];
        if (!controls.every(control => control.reportValidity())) {
            showError(copy[language].required);
            return false;
        }
        if (step === 0 && form.elements.password.value !== form.elements.passwordConfirmation.value) {
            showError(copy[language].passwordMismatch);
            form.elements.passwordConfirmation.focus();
            return false;
        }
        if (step === 1) {
            try { parseLanguages(); } catch (message) { showError(String(message)); return false; }
        }
        return true;
    }

    function parseLanguages() {
        const pattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
        const values = form.elements.additionalLanguages.value.split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
        const unique = [...new Set(values)].filter(value => value !== form.elements.defaultLanguage.value);
        if (!unique.every(value => pattern.test(value))) throw copy[language].invalidLanguages;
        if (unique.length + 1 > 8) throw copy[language].tooManyLanguages;
        return unique;
    }

    function updateReview() {
        element('review-account').textContent = `${form.elements.firstName.value.trim()} ${form.elements.lastName.value.trim()} (sysop)`;
        element('review-email').textContent = form.elements.email.value.trim();
        element('review-project').textContent = form.elements.projectTitle.value.trim();
        const languages = [form.elements.defaultLanguage.value, ...parseLanguages()];
        element('review-languages').textContent = languages.join(', ');
    }

    async function fetchStatus() {
        try {
            const response = await fetch('/api/setup', {headers: {'Accept': 'application/json'}, cache: 'no-store', credentials: 'same-origin'});
            if (!response.ok) throw new Error('status');
            const status = await response.json();
            csrfToken = typeof status.csrfToken === 'string' ? status.csrfToken : csrfToken;
            proofRequired = status.proofRequired === true;
            accountSecurity = {
                mfaAvailable: status.accountSecurity?.mfaAvailable === true,
                passkeysAvailable: status.accountSecurity?.passkeysAvailable === true
            };
            renderAccountSecurityOptions();
            proofField.hidden = !proofRequired;
            form.elements.setupProof.required = proofRequired;

            if (status.state === 'ready') {
                if (pendingPassword) await authenticateAndEnter(); else window.location.replace('/');
                return;
            }
            if (status.state === 'recovery_required' || status.state === 'incompatible') {
                showOnly(blocked);
                const correlation = typeof status.correlationId === 'string' ? status.correlationId : '';
                element('correlation-wrap').hidden = !correlation;
                element('correlation-id').textContent = correlation;
                return;
            }
            if (status.state === 'provisioning' || status.phase === 'queued') {
                showOnly(progress);
            } else if (status.state === 'claimable') {
                showOnly(form);
                if (status.failureCode === 'setup_failed_retryable') showError(copy[language].retryable);
            } else {
                showOnly(loading);
            }
        } catch (_) {
            if (form.hidden && progress.hidden) showOnly(loading);
        }
        schedulePoll();
    }

    function schedulePoll() {
        window.clearTimeout(pollingTimer);
        pollingTimer = window.setTimeout(fetchStatus, 1500);
    }

    async function authenticateAndEnter() {
        try {
            const statusResponse = await fetch('/api/browser/session', {headers: {'Accept': 'application/json'}, cache: 'no-store', credentials: 'same-origin'});
            const sessionStatus = await statusResponse.json();
            const loginResponse = await fetch('/api/browser/session', {
                method: 'POST', credentials: 'same-origin',
                headers: {'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Yenda-CSRF-Token': sessionStatus.csrfToken},
                body: JSON.stringify({username: 'sysop', password: pendingPassword})
            });
            pendingPassword = '';
            form.elements.password.value = '';
            form.elements.passwordConfirmation.value = '';
            if (!loginResponse.ok) throw new Error('login');
        } catch (_) {
            pendingPassword = '';
        }
        window.location.replace('/');
    }

    async function submitSetup(event) {
        event.preventDefault();
        clearError();
        if (!currentStepValid()) return;
        submit.disabled = true;
        pendingPassword = form.elements.password.value;
        const body = {
            firstName: form.elements.firstName.value.trim(), lastName: form.elements.lastName.value.trim(),
            email: form.elements.email.value.trim(), password: form.elements.password.value,
            passwordConfirmation: form.elements.passwordConfirmation.value, projectTitle: form.elements.projectTitle.value.trim(),
            defaultLanguage: form.elements.defaultLanguage.value, additionalLanguages: parseLanguages(),
            setupProof: proofRequired ? form.elements.setupProof.value.trim().toLowerCase() : ''
        };
        try {
            const response = await fetch('/api/setup', {
                method: 'POST', credentials: 'same-origin',
                headers: {'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Yenda-CSRF-Token': csrfToken},
                body: JSON.stringify(body)
            });
            const result = await response.json().catch(() => ({}));
            if (response.status === 202) {
                showOnly(progress);
                schedulePoll();
                return;
            }
            pendingPassword = '';
            const errorMessages = {
                setup_proof_invalid: copy[language].proofInvalid, origin_rejected: copy[language].originRejected,
                https_required: copy[language].httpsRequired, rate_limited: copy[language].rateLimited,
                setup_not_claimable: copy[language].conflict
            };
            showError(errorMessages[result.error] || (result.error === 'validation_failed' ? copy[language].required : copy[language].unavailable));
        } catch (_) {
            pendingPassword = '';
            showError(copy[language].unavailable);
        } finally {
            submit.disabled = false;
        }
    }

    element('language-switch').addEventListener('click', () => {
        language = language === 'de' ? 'en' : 'de';
        try { localStorage.setItem('yenda.setup.language', language); } catch (_) {}
        translate();
    });
    element('show-password').addEventListener('change', event => {
        const type = event.currentTarget.checked ? 'text' : 'password';
        form.elements.password.type = type;
        form.elements.passwordConfirmation.type = type;
    });
    next.addEventListener('click', () => { if (currentStepValid()) displayStep(step + 1); });
    back.addEventListener('click', () => displayStep(step - 1));
    form.addEventListener('submit', submitSetup);
    translate();
    displayStep(0);
    fetchStatus();
})();
