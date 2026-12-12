# Changelog

## 0.54.0

- Fix: the notification bell has a 44x44 px hit area, the minimum tap target. It was about 31 px. The icon is unchanged, and the unread badge stays on its corner. The header's height does not change: its other controls are already 44 px.

## 0.53.1

- Fix: two tabs of a `BackendAuthProvider` app no longer refresh their token at the same moment. One refreshes and the others use its result (`navigator.locks`; browsers without it behave as before). A refresh gives up after 30 seconds and is retried.
- Fix: `apiCall` no longer signs the user out on a lasting 403. The call fails with the server's own message. A 401, or a 403 with `action: "login_required"`, still signs out.

## 0.53.0

- Feature: the notification bell can open the notifications page. `NotificationState` gains two optional fields:
  - `href`: the bell becomes a link to it.
  - `onOpen`: called when the bell is clicked, so a single-page app can show its notifications without a reload. With `href` as well, a plain click calls `onOpen` instead of following the link; a click meant for a new tab or window still opens the link there.
  - With neither, the bell renders exactly as before.

## 0.52.2

- Fix: signing out no longer depends on the signer. The user menu waited for the signer's answer with no limit, so a signer that hung left the user signed in.
  - It now waits 5 seconds at most, then signs out of the app whatever the answer. The request carries on, also if the page closes.
  - If the signer did not confirm, a notice says that other apps or devices may still be signed in, with "Try again" and "Dismiss". It used to look like a plain success. `BackendAuthProvider`'s `logout()` does the same.
  - After an unconfirmed sign-out no app in this browser restores the signer session by itself. A new `cloistr_signed_out` cookie beside the shared session cookies records it. It goes only when the signer confirms, or when a password, passkey or Lightning sign-in replaces the signer's session. An extension or bunker sign-in leaves it and asks the signer again, as does every page load.
  - `logout()` also disconnects the signer, and no longer sends the app's own token to the signer.
  - Signing out through the user menu now clears the shared session cookies in every app.
  - Signing out and in again without a page load works in `BackendAuthProvider` apps.
- New exports: `endSignerSession`, for apps with their own sign-out button; `isSignedOut` and `signerSessionReplaced`, for the signer's own page. Code that signs in to the signer without `LoginModal` must call `signerSessionReplaced()` when it succeeds, or the next page load signs the user out again.

## 0.52.1

- Fix: a backend outage no longer signs people out. `BackendAuthProvider` cleared the token and the shared Cloistr session on any failed refresh, so a short outage of one app signed people out of every app. The page-load token check and `apiCall` did the same.
  - Only 401 and 403 sign out. On anything else (5xx, 429, no connection, a body that is not a token) the token and session are kept and retried after 5 seconds, doubling to 5 minutes, with jitter.
  - A token that expires meanwhile stops counting as signed in (`isAuthenticated()` is false, no auth headers), but the session is kept. If the server then refuses the expired token, only that token is dropped, and the app signs in again through the signer when one is connected. A browser extension is never asked without the user.
  - Opening an app with no token, or an expired one, no longer clears the shared session.
  - One timer covers refreshes and retries, and it stops on sign-out and unmount. Answers that arrive after a sign-out, or for a token another tab has replaced, are ignored. Simultaneous refreshes share one request.
  - `apiCall` retries with the renewed token. It used to resend the old one.
  - A token loaded within `refreshBeforeExpiryMinutes` of its expiry is now refreshed. It used to run out.

## 0.52.0

- Fix: shared header and footer links follow the site they are on. On staging and self-hosted sites, the logo, every app-switcher tile, and the footer's Privacy and Terms went to production. Production URLs are unchanged.
  - Header no longer hands ServiceMenu the production catalog. ServiceMenu builds the one shared catalog for the page's base domain (`getBaseDomain()`: config, else the page's own cloistr.xyz or staging.cloistr.xyz hostname). The config's `services` overrides still win.
  - `buildServiceUrl` / `createServicesForDomain` take each service's host from its production URL, not its id. They now give `me.`, `stash.`, `mail.` and the bare domain for Identity, Files, Email and Home, where they used to give hosts that do not exist (`identity.`, `files.`, `email.`, `home.`).
  - Header's `logoHref` defaults to this site's Home (`services.home` override, else the base domain).
  - Footer's Privacy and Terms: `services.privacy` / `services.terms` from config win. cloistr.xyz and staging.cloistr.xyz link to their own `/privacy` and `/terms`. A self-hosted site gets no Privacy or Terms link unless it configures one, because Cloistr's policy does not govern another operator's site and a guessed page may not exist. With no base domain known, the footer leaves them out rather than throw; the missing key is still reported on the page.
  - Config `services` overrides must be absolute `http:` or `https:` URLs. Any other value (`javascript:` in any case or with leading spaces, `data:`, relative, non-string) is ignored as if unset, so the default link applies. On a self-hosted site that means no Privacy or Terms link.
  - `ServiceMenu`'s `services` prop is now optional. New exports: `resolveServices`, `resolveServiceUrl`, `serviceHostLabel`.

## 0.51.0

- **Breaking: runtime config fails closed.** Production fallbacks are removed. Every app must serve `/config.js` (`window.__CLOISTR_CONFIG__`). Before this, a staging or self-hosted page whose config failed to load, or left a key out, talked silently to production (`signer.cloistr.xyz`).
  - `signerUrl` must be configured. Without it, `getSignerUrl()` throws `RuntimeConfigError` and the page shows a `role="alert"` banner naming the missing key, outside any React tree.
  - `baseDomain` and `environment` come from the config, or from the page's own hostname on cloistr.xyz and staging.cloistr.xyz. On any other host they must be configured too.
  - The NIP-05 identity lookup tolerates a missing `baseDomain`: it skips the user identity rather than take the header down.
  - `BackendAuthProvider` reads `signerUrl` when it renders, not at import, so importing the package without a config no longer throws.
  - Peer range for `@cloistr/auth` now includes `^2.0.0`.
  - Apps' unit tests need a runtime config: `@cloistr/collab-common/testing/setup` installs one.

## 0.50.9

- New text-safe status colours: `--cloistr-success-text`, `--cloistr-warning-text`, `--cloistr-error-text`, same shape as `--cloistr-primary-text`. Each reaches 4.5:1 (WCAG AA) on `--cloistr-bg` and `--cloistr-bg-elevated` in dark and both light theme blocks, pinned by a contrast test. The base status tokens stay as fills; as text they fail light-mode AA (`#10b981` on `#f5f5f5` is 2.33:1). Apps should switch status-coloured text to the `-text` tokens.

## 0.50.8

- Fix: `wrapSignerWithReauth` now forwards `sendRequest` when the wrapped signer has one, through the same recovery path as every other call. It was dropped since 0.47.0, so custom NIP-46 methods (Space's `cloistr_ecdh_tag`, which finds thread key hand-offs) silently never ran and Threads showed "No threads yet" for every shared-sign-in user.

## 0.48.0

- "Stay signed in" (needs cloistr-signer's stay-signed-in release; on a signer without it nothing changes). The sign-in form offers the durations the signer allows (this session only by default, 1 day, 30 days, until I sign out) and, where offered, "only this browser can keep me signed in" (split mode). After sign-in it says what was actually granted, including when that is shorter than asked.
- Split mode: the browser's half of the seal is an HttpOnly cookie the signer sets on its own unseal path; no script reads or stores it. On a locked key the client unseals first, then the one silent retry, then the prompt.
- `StaySignedInManager`: lists where the user stays signed in and revokes them all.
- `SharedAuthProvider` keeps a sliding "until I sign out" session alive in an open tab (`/users/me`, at most hourly).
- New exports: `fetchStaySignedInOptions`, `stayFieldsForLogin`, `describeGrant`, `unsealSession`, `listStaySignedIn`, `revokeAllStaySignedIn`, `touchSession`, `useSessionKeepAlive`, `STAY_LABELS`.

## 0.47.1

- Fix: deploy recovery now also covers sessions opened through the sign-in form. 0.47.0 attached it only to sessions restored on page load, so a user who signed in and kept working got a bare timeout after the next signer deploy. The provider now adopts a form-opened NIP-46 session once it confirms the key is in the user's Cloistr signer account (a session with the user's own bunker is never adopted, even for a key also imported into Cloistr: an identity with a `bunkerUrl`, or a bunker address remembered by `@cloistr/auth`, is left alone).

## 0.47.0

- Signer session recovery after a signer deploy (operator ruling 2026-10-12). When the signer is healthy but no replica holds the user's key (409 `key_locked`, or an unanswered NIP-46 request while the signer API answers), apps retry once silently and only then show "Your signer session needs you to sign in again". After signing in, the original request completes; the app stays mounted and open work is kept. An unreachable signer is unchanged: the "try again" screen, never a credential prompt.
- New exports: `SignerReauthPrompt`, `wrapSignerWithReauth`, `probeSignerApi`, `decideAfterSignerFailure`, `connectWithLockedKeyRecovery`, `SIGNER_SESSION_ENDED`.
- A relay outage never prompts: the prompt appears only when the signer answers `key_locked` or the session has ended (401). A silent retry that times out keeps the "try again" screen. A session displaced by a newer one (the signer keeps one live grant per key) recovers silently on its next request.
- `SharedAuthProvider` apps get this with no code change. Proved live against two real signer restarts (20/20 browser checks).

## 0.46.0

- Identity-change event: `useIdentityChange(callback)` fires on every pubkey or signer change (sign-in, key switch, cross-tab sync, SSO restore, pin restore). Pure detection logic in `shouldFireIdentityChange()` for testability.
- Write gate: `useWriteGate(loadFn)` blocks writes until an identity-keyed load succeeds. Resets and re-runs on identity change, surfaces loading/loaded/failed status. Pure state machine in `createWriteGateState()`/`writeGateTransition()`.

## 0.45.0

- Environment-aware cookie names: staging environments use `cloistr_staging_` prefixed cookie names so browsers on `*.staging.cloistr.xyz` never read or write production session cookies that leak in via the parent `.cloistr.xyz` domain scope. Production cookie names are unchanged.
- Add `getEnvironment()` to runtime config, reads from `window.__CLOISTR_CONFIG__.environment` with hostname fallback.

## 0.44.2

- Fix import cycle between `ServiceMenu` and `lib/services` that caused "Cannot access 'defaultServices' before initialization" when `ServiceMenu` was the first module loaded. **0.44.0 and 0.44.1 blank any app importing ServiceMenu first; do not use.**

## 0.44.1

- `LoginModal` shows the actual signer hostname from runtime config / prop instead of hardcoded "signer.cloistr.xyz".

## 0.44.0

- Add `ServiceMenu` app-switcher component.
- **Broken**: circular import causes TDZ crash — use 0.44.2 instead.
