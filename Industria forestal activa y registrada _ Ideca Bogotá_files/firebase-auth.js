(function (Drupal, drupalSettings, once) {
  'use strict';

  const settings = drupalSettings.firebaseAuth || {};
  const operations = new WeakMap();

  const startOperation = (dialog) => {
    const operation = {};
    operations.set(dialog, operation);
    return () => operations.get(dialog) === operation && dialog.open;
  };

  const getStatus = (dialog) => dialog.querySelector('[data-ideca-login-status]');

  const setStatus = (dialog, message, isError = false, fields = []) => {
    const status = getStatus(dialog);
    if (!status) {
      return;
    }
    status.textContent = message;
    status.classList.toggle('is-error', isError);
    dialog.dispatchEvent(new CustomEvent('ideca-login-status', {
      detail: {
        message,
        isError,
        fields,
      },
    }));
  };

  const setBusy = (dialog, busy) => {
    const form = dialog.querySelector('[data-ideca-login-form]');
    form?.setAttribute('aria-busy', busy ? 'true' : 'false');
    dialog.querySelectorAll('[data-ideca-login-submit], [data-ideca-login-google], [data-ideca-login-recovery-submit]').forEach((button) => {
      button.disabled = busy;
    });
  };

  const firebaseErrorMessage = (error) => {
    const code = error && error.code ? error.code : '';
    const messages = {
      'auth/unauthorized-domain': 'Este dominio no esta autorizado en Firebase. Agrega el dominio actual en Authentication > Settings > Authorized domains.',
      'auth/popup-closed-by-user': 'Se cerro la ventana de autenticacion antes de terminar.',
      'auth/invalid-login-credentials': 'El correo electrónico y la contraseña que ingresaste no coinciden',
      'auth/invalid-credential': 'El correo electrónico y la contraseña que ingresaste no coinciden',
      'auth/invalid-email': 'Verifique su correo.',
      'auth/email-already-in-use': 'Otra cuenta ya usa esta dirección de correo electrónico.',
      'auth/user-not-found': 'El correo electrónico y la contraseña que ingresaste no coinciden',
      'auth/wrong-password': 'El correo electrónico y la contraseña que ingresaste no coinciden',
      'auth/weak-password': 'La contrasena debe tener al menos 6 caracteres.',
      'auth/operation-not-allowed': 'El acceso con este metodo no esta habilitado en Firebase.',
      'auth/too-many-requests': 'Firebase bloqueo temporalmente nuevos intentos. Intenta mas tarde.',
    };

    if (['drupal_login_failed', 'administrative_account', 'invalid_token',
      'mapas_unavailable', 'mapas_registration_required'].includes(code)) {
      return error.message;
    }
    return messages[code] || 'No fue posible iniciar sesion. Intenta de nuevo.';
  };

  const showExistingAccount = (dialog, email) => {
    setStatus(dialog, '');
    dialog.dispatchEvent(new CustomEvent('ideca-login-account-exists', {
      detail: { email },
    }));
  };

  const firebaseReady = async (dialog) => {
    if (!settings.apiKey || !settings.authDomain) {
      if (dialog) setStatus(dialog, 'La autenticacion Firebase no esta configurada para este ambiente.', true);
      return false;
    }
    if (window.idecaFirebaseSdkReady) {
      try { await window.idecaFirebaseSdkReady(); }
      catch (_) { /* Conservar el mensaje existente de SDK no disponible. */ }
    }
    if (!window.firebase || !window.firebase.auth) {
      if (dialog) setStatus(dialog, 'Firebase no cargo correctamente. Intenta recargar la pagina.', true);
      return false;
    }
    if (!window.firebase.apps.length) {
      window.firebase.initializeApp({
        apiKey: settings.apiKey,
        authDomain: settings.authDomain,
      });
    }
    window.firebase.auth().languageCode = 'es';
    return true;
  };

  Drupal.idecaCatalogToken = async () => {
    if (!await firebaseReady()) return null;
    const auth = window.firebase.auth();
    const user = await new Promise((resolve, reject) => {
      const unsubscribe = auth.onAuthStateChanged((account) => {
        unsubscribe();
        resolve(account);
      }, reject);
    });
    return user ? user.getIdToken() : null;
  };

  const loginDrupal = async (dialog, firebaseUser, isCurrent) => {
    setStatus(dialog, 'Validando sesion con Drupal...');
    const token = await firebaseUser.getIdToken(true);
    if (!isCurrent()) return;
    const response = await fetch(settings.loginPath || Drupal.url('firebase-auth/login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({ token }),
    });

    const data = await response.json();
    if (!isCurrent()) return;
    if (!response.ok || !data.status) {
      const error = new Error(data.message || 'No se pudo iniciar sesion en Drupal.');
      error.code = data.code || 'drupal_login_failed';
      await window.firebase.auth().signOut();
      window.localStorage.removeItem('idecaFirebaseProfilePhoto');
      throw error;
    }

    if (firebaseUser.photoURL) {
      window.localStorage.setItem('idecaFirebaseProfilePhoto', firebaseUser.photoURL);
    }
    else {
      window.localStorage.removeItem('idecaFirebaseProfilePhoto');
    }

    setStatus(dialog, 'Sesion iniciada. Actualizando el sitio...');
    window.setTimeout(() => {
      if (!isCurrent()) return;
      const module = dialog.getAttribute('data-ideca-catalog-module');
      if (module) {
        const url = new URL(window.location.href);
        url.hash = 'catalogo-acceso-' + module;
        window.history.replaceState(window.history.state, '', url);
      }
      window.location.reload();
    }, 450);
  };

  const loginWithEmail = async (dialog) => {
    const email = dialog.querySelector('[data-ideca-login-email-input]')?.value.trim();
    const passwordInput = dialog.querySelector('[data-ideca-login-password-input]');
    const password = passwordInput?.value;
    const emailInput = dialog.querySelector('[data-ideca-login-email-input]');
    const creating = dialog.getAttribute('data-ideca-login-mode') === 'create';

    if (!email || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) || !emailInput.checkValidity()) {
      setStatus(dialog, email ? 'Verifique su correo.' : 'Ingresa tu dirección de correo electrónico para continuar.', true, ['email']);
      emailInput.focus();
      return;
    }
    if (creating) {
      const name = dialog.querySelector('[data-ideca-login-name-input]');
      const missing = [];
      if (!name?.value.trim()) missing.push('name');
      if (!password) missing.push('password');
      if (missing.length) {
        setStatus(dialog, 'Completa los campos obligatorios: nombres y apellidos y contraseña.', true, missing);
        (missing.includes('name') ? name : passwordInput)?.focus();
        return;
      }
    }

    const displayName = creating ? dialog.querySelector('[data-ideca-login-name-input]').value.trim() : '';
    let accountCreated = false;
    const isCurrent = startOperation(dialog);
    setBusy(dialog, true);
    try {
      // La consulta del servidor distingue ausencia real de errores o protección
      // contra enumeración del SDK web. No se envía la contraseña a esta ruta.
      setStatus(dialog, 'Verificando tu cuenta...');
      let account = null;
      try {
        const response = await fetch(settings.accountStatusPath || Drupal.url('firebase-auth/account-status'), {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Accept: 'application/json'},
          credentials: 'same-origin',
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({email}),
        });
        const data = await response.json();
        if (response.ok && data.status && typeof data.exists === 'boolean') account = data;
      }
      catch (_lookupError) {
        // Un fallo de consulta no confirma que el correo esté registrado.
      }
      if (!isCurrent()) return;
      if (!account && !creating) {
        setStatus(dialog, 'No fue posible verificar tu cuenta. Intenta de nuevo más tarde.', true);
        return;
      }
      if (creating) {
        if (account?.exists) {
          setStatus(dialog, 'Otra cuenta ya usa esta dirección de correo electrónico.', true, ['email']);
          emailInput.focus();
          return;
        }
        if (!(await firebaseReady(dialog)) || !isCurrent()) return;
        if (password.length < 6) {
          setStatus(dialog, 'La contraseña debe tener al menos 6 caracteres.', true, ['password']);
          passwordInput.focus();
          return;
        }
        setStatus(dialog, 'Creando tu cuenta...');
        const auth = window.firebase.auth();
        const result = await auth.createUserWithEmailAndPassword(email, password);
        accountCreated = true;
        // Completar el perfil antes de emitir el token para la validación.
        await result.user.updateProfile({
          displayName,
        });
        if (!isCurrent()) {
          await auth.signOut();
          return;
        }
        if (settings.requireEmailVerified && !result.user.emailVerified) {
          try {
            await result.user.sendEmailVerification();
            if (isCurrent()) {
              dialog.dispatchEvent(new CustomEvent('ideca-login-email-verification'));
              setStatus(dialog, 'Cuenta creada. Revisa tu correo para verificarla y luego inicia sesión.');
            }
          }
          catch (_verificationError) {
            if (isCurrent()) {
              dialog.dispatchEvent(new CustomEvent('ideca-login-email-verification'));
              setStatus(dialog, 'Cuenta creada, pero no fue posible enviar la verificación. Inicia sesión para reintentar.', true);
            }
          }
          finally {
            await auth.signOut();
          }
          return;
        }
        if (isCurrent()) await loginDrupal(dialog, result.user, isCurrent);
        return;
      }
      if (account && !account.exists) {
        dialog.dispatchEvent(new CustomEvent('ideca-login-create-account'));
        return;
      }
      if (account?.google_only) {
        showExistingAccount(dialog, email);
        return;
      }
      if (dialog.getAttribute('data-ideca-login-verified-email') !== email) {
        dialog.dispatchEvent(new CustomEvent('ideca-login-email-registered', { detail: { email } }));
        return;
      }
      if (!password) {
        setStatus(dialog, 'Ingresa la contraseña.', true, ['password']);
        passwordInput.focus();
        return;
      }
      if (!(await firebaseReady(dialog)) || !isCurrent()) return;
      const auth = window.firebase.auth();

      setStatus(dialog, 'Iniciando sesion con Firebase...');
      const result = await auth.signInWithEmailAndPassword(email, password);
      if (!isCurrent()) {
        await auth.signOut();
        return;
      }
      if (settings.requireEmailVerified && !result.user.emailVerified) {
        try {
          await result.user.sendEmailVerification();
          if (isCurrent()) setStatus(dialog, 'Verifica tu correo antes de ingresar. Te enviamos un nuevo enlace de verificación.');
        }
        catch (_verificationError) {
          if (isCurrent()) setStatus(dialog, 'Tu correo aún no está verificado y no fue posible enviar el enlace. Intenta más tarde.', true);
        }
        finally {
          await auth.signOut();
        }
        return;
      }
      if (isCurrent()) await loginDrupal(dialog, result.user, isCurrent);
      else await window.firebase.auth().signOut();
    }
    catch (error) {
      if (window.firebase?.auth && window.firebase.auth().currentUser) await window.firebase.auth().signOut();
      if (!isCurrent()) return;
      if (error?.code === 'auth/email-already-in-use') {
        setStatus(dialog, firebaseErrorMessage(error), true, ['email']);
        emailInput.focus();
        return;
      }
      if (['auth/invalid-login-credentials', 'auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(error?.code)) {
        dialog.dispatchEvent(new CustomEvent('ideca-login-clear-password'));
        setStatus(dialog, firebaseErrorMessage(error), true, ['email', 'password']);
        passwordInput.focus();
        return;
      }
      if (accountCreated) {
        dialog.dispatchEvent(new CustomEvent('ideca-login-email-verification'));
        setStatus(dialog, 'La cuenta se creó, pero no fue posible completar el acceso. Inicia sesión para reintentar.', true);
        return;
      }
      setStatus(dialog, firebaseErrorMessage(error), true, ['email', 'password']);
    }
    finally {
      if (isCurrent()) setBusy(dialog, false);
    }
  };

  const recoverPassword = async (dialog) => {
    const input = dialog.querySelector('[data-ideca-login-recovery-email]');
    const email = input.value.trim();
    if (!email || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) || !input.checkValidity()) {
      setStatus(dialog, email ? 'Verifique su correo.' : 'Ingresa tu dirección de correo electrónico para continuar.', true, ['recoveryEmail']);
      input.focus();
      return;
    }
    const isCurrent = startOperation(dialog);
    if (!(await firebaseReady(dialog)) || !isCurrent()) return;
    const confirmation = 'Si existe una cuenta con este correo, recibirás instrucciones para cambiar la contraseña. Revisa también la carpeta de correo no deseado.';
    setBusy(dialog, true);
    setStatus(dialog, 'Enviando instrucciones...');
    try {
      const auth = window.firebase.auth();
      auth.languageCode = 'es';
      await auth.sendPasswordResetEmail(email);
      if (isCurrent()) setStatus(dialog, confirmation);
    }
    catch (error) {
      if (!isCurrent()) return;
      // No revelar ausencia de cuentas ni presentar fallos de red como envíos.
      if (error?.code === 'auth/user-not-found') setStatus(dialog, confirmation);
      else setStatus(dialog, error?.code === 'auth/too-many-requests'
        ? 'Se han realizado demasiados intentos. Intenta más tarde.'
        : 'No fue posible enviar las instrucciones. Intenta de nuevo más tarde.', true);
    }
    finally {
      if (isCurrent()) setBusy(dialog, false);
    }
  };

  const loginWithGoogle = async (dialog) => {
    if (dialog.querySelector('[data-ideca-login-form]')?.getAttribute('aria-busy') === 'true'
      || dialog.querySelector('[data-ideca-login-google]')?.getAttribute('aria-disabled') === 'true') return;
    // Una descarga pendiente requiere un clic nuevo; conservar la activación
    // del navegador para la ventana Google sin cambiar apariencia ni textos.
    if (window.idecaFirebaseSdkReady && !window.firebase?.auth) {
      window.idecaFirebaseSdkReady().catch(() => {});
      return;
    }
    const isCurrent = startOperation(dialog);
    if (!(await firebaseReady(dialog)) || !isCurrent()) {
      return;
    }
    setBusy(dialog, true);
    try {
      setStatus(dialog, 'Abriendo inicio de sesion con Google...');
      const provider = new window.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await window.firebase.auth().signInWithPopup(provider);
      if (isCurrent()) await loginDrupal(dialog, result.user, isCurrent);
      else await window.firebase.auth().signOut();
    }
    catch (error) {
      if (window.firebase.auth().currentUser) await window.firebase.auth().signOut();
      if (!isCurrent()) return;
      setStatus(dialog, firebaseErrorMessage(error), true);
    }
    finally {
      if (isCurrent()) setBusy(dialog, false);
    }
  };

  Drupal.behaviors.firebaseAuthFrontend = {
    attach(context) {
      once('firebase-auth-logout', '[data-ideca-firebase-logout]', context).forEach((link) => {
        link.addEventListener('click', async (event) => {
          // El cierre Drupal se completa incluso si Firebase no está disponible.
          event.preventDefault();
          try {
            if (await firebaseReady(document)) await window.firebase.auth().signOut();
          }
          catch (_error) {
            // La sesión Drupal conserva su ruta nativa de cierre.
          }
          finally {
            window.localStorage.removeItem('idecaFirebaseProfilePhoto');
            window.location.assign(link.href);
          }
        });
      });
      once('firebase-auth-frontend', '[data-ideca-login-dialog]', context).forEach((dialog) => {
        dialog.addEventListener('ideca-firebase-sdk-error', () => {
          if (dialog.open) setStatus(dialog, 'Firebase no cargo correctamente. Intenta recargar la pagina.', true);
        });
        dialog.addEventListener('ideca-login-reset', () => {
          operations.delete(dialog);
          setBusy(dialog, false);
        });
        dialog.querySelectorAll('[data-ideca-login-google]').forEach((button) => {
          button.addEventListener('click', () => loginWithGoogle(dialog));
        });
        dialog.querySelector('[data-ideca-login-form]')?.addEventListener('submit', (event) => {
          event.preventDefault();
          if (event.currentTarget.getAttribute('aria-busy') === 'true') return;
          if (dialog.getAttribute('data-ideca-login-active-screen') === 'recovery') recoverPassword(dialog);
          else loginWithEmail(dialog);
        });
      });
    },
  };
})(Drupal, drupalSettings, once);
