# Spec: Slice K, push notifications — V1

Status: proposed. Nothing is built; no K code until the owner has created the Firebase project. Each default marked **(confirm)** needs the owner's yes. `docs/CONTRACT.md` stays the binding contract; this spec adds to it once approved. Written by Security, so it leans on what can go wrong.

## 1. Objective

The app tells a person something they would otherwise miss, on their own phone or computer, even when the app is closed. It uses Google's free Firebase Cloud Messaging (FCM) web push.

| Role | Gets |
|---|---|
| Anyone who turned notifications on | "Your request was decided", and "You haven't checked out yet" at 19:00 |
| Supervisor (and HR for people with no supervisor) | "A request is waiting for you" |

Success looks like this: Eve turns notifications on, on her phone. Her supervisor approves her time fix, and within a minute her phone shows "Your request was decided. Open the app to see it." Nothing on the lock screen says what the request was or who decided it.

## 2. Assumptions (correct me now)

1. Notifications are opt-in, per device, off by default. No one is asked for permission until they press "Turn on notifications".
2. They are offered only on a person's own device. Shared site PCs sign people out when the browser closes, but a push subscription outlives sign-out, so the next person could receive the last person's notifications. The app asks "Is this your own device?" first, and deletes the subscription on sign-out. **(confirm)**
3. A notification is a nudge to open the app, never the content itself (section 6).
4. The 19:00 time and all dates are India time, as `private.today()`.
5. iPhone and iPad get web push only when the app is added to the Home Screen (iOS 16.4 or later). The app needs a web app manifest for that. Android, Windows and Mac browsers work without it.

## 3. What the owner must create (one time, about 20 minutes)

The first two values are **public**: they go into `js/config.js` like the Supabase URL. Values 3 and 4 are **secrets**: only the owner handles them, never in chat, on GitHub or in a file, and the developer never sees them.

1. **A free Firebase project.** Go to console.firebase.google.com, click **Add project**, and turn Google Analytics **off**. It stays on the free Spark plan; FCM costs nothing.
2. **The web app config.** In **Project settings → General → Your apps**, click **Add app → Web**, with no Firebase Hosting. Send the developer the `firebaseConfig` block (apiKey, authDomain, projectId, messagingSenderId, appId). It is public.
   - Then restrict the apiKey: in Google Cloud console → **APIs & Services → Credentials → Browser key**, set **Application restrictions** to the site's address (`https://ippe-attendance.pages.dev/*`).
   - Set **API restrictions** to *Firebase Installations API* and *FCM Registration API*. **(verify at setup)**
3. **The web push key.** In **Project settings → Cloud Messaging → Web Push certificates**, click **Generate key pair** and send the developer the **public** key string. It is public. The private half never leaves Firebase.
4. **Secret 1, the sender key.** FCM's current API (HTTP v1) needs a Google service account; the old "server key" was switched off in 2024.
   1. In Google Cloud console → **IAM → Service accounts**, create `attendance-push` with only the role *Firebase Cloud Messaging API Admin* **(verify the exact role name at setup)**. Do not use the default "firebase-adminsdk" account: it can do far more.
   2. Under **Keys → Add key → JSON**, download the file.
   3. In Cloudflare, open the Pages project → **Settings → Variables and Secrets → Production → Add**. Name it `FCM_SERVICE_ACCOUNT`, type **Secret**, and paste the whole file.
   4. Delete the downloaded file and empty the trash.
5. **Secret 2, the push key.** This one is **(confirm: the order said one secret; see question 1)**.
   1. In the password manager, generate 40 random characters.
   2. Store them as the Cloudflare Pages secret `PUSH_KEY`, same place as step 4.
   3. Store them again in Supabase: in the SQL editor, run `select vault.create_secret('<the value>', 'push_key');`, then clear the editor.

   This key is how the Function knows a request comes from our database and not from anyone on the internet.

## 4. How it works

```
browser (opt-in) --register_push_token(token)--> Supabase: private.push_tokens
RPC or 19:00 job --insert--> private.push_outbox (who, kind, ref; never free text)
pg_cron, every minute --pg_net POST + X-Push-Key--> Pages Function /api/push --OAuth + HTTPS--> FCM --> device
```

- **The Function is the only holder of the FCM key.** The database holds only device tokens, a queue of events, and the push key in Vault.
- **Push, not pull.** No user session and no anon key can ask for anyone's tokens or the queue. Both live in `private`, which PostgREST doesn't expose. The only way out is the database's own call to the Function.

**Database (`supabase/schema.sql`, safe to re-run)**
- `private.push_tokens (token text primary key, profile_id uuid references profiles, created_at, last_sent_at)`:
  - the token is ASCII, 1 to 4096 characters, with no spaces or control characters;
  - at most 5 tokens per person (the oldest goes when a sixth is added).
- `private.push_outbox (id, profile_id, kind text check (kind in ('decided', 'no_checkout', 'waiting')), ref bigint, created_at, sent_at)`. It holds no text, names, times or places.
- `public.register_push_token(p_token text)` and `public.unregister_push_token(p_token text)`:
  - for the caller only, on the write budget;
  - registering a token that belongs to another person moves it to the caller. A device has one owner: the last person who turned notifications on there.
- **Events written to the outbox:**
  - `decided`: by `decide_correction`, and later by the leave and comp-off decisions, for the requester;
  - `waiting`: by `request_correction` (and later by leave and comp-off requests), for the requester's supervisor today, or every HR if there is none;
  - `no_checkout`: by a `pg_cron` job at 13:30 UTC (19:00 India), for people with a check-in today and no check-out. Not on off days (`private.is_off_day`), and at most once a day.
- **Delivery:**
  - a `pg_cron` job every minute takes up to 100 unsent rows and joins them to tokens;
  - it calls `/api/push` with `net.http_post`, the key read from `vault.decrypted_secrets`, and marks the rows sent;
  - rows older than 7 days are deleted;
  - tokens FCM reports as gone (`UNREGISTERED`, 404) are deleted on the next run, from `net._http_response`.
- `backup_reader` gets nothing new: tokens and the queue are short-lived and stay out of backups (B-02 unchanged).

**Pages Function `functions/api/push.js`**, in the same style as `verify.js`:
- It accepts POST only, a body of at most 64 KB, and the `X-Push-Key` header, compared in constant time. Anything else gets 403. It never echoes or logs a token or a secret.
- The body is `[{token, kind}]`, at most 500 items. An unknown `kind` is refused.
- It builds each message from a fixed template for its `kind` (section 6), never from the body's text. The link is always the app's own `/`.
- It signs a JWT (RS256, WebCrypto) from `FCM_SERVICE_ACCOUNT` and swaps it for an access token. The token is cached for its hour in the isolate.
- It calls `https://fcm.googleapis.com/v1/projects/<projectId>/messages:send` once per token and answers `{gone: [token, ...]}`.

**Browser**
- A **Notifications** switch on the Today page, with the "own device" question.
- `firebase-messaging-sw.js` at the site root. The Firebase SDK files are copied into the repo at a fixed version with checksums, so there is no CDN at run time. The CSP gains `connect-src` for `fcmregistrations.googleapis.com` and `firebaseinstallations.googleapis.com`, and nothing else.
- Sign-out (manual, idle or the 12-hour limit) calls `unregister_push_token` and `deleteToken()` before it clears the session.

## 5. Events (defaults, each to confirm)

| Kind | Sent to | When | Default |
|---|---|---|---|
| `decided` | The person who asked | Their time fix (later: leave, comp-off) is approved or rejected | On **(confirm)** |
| `no_checkout` | A person with a check-in today and no check-out | 19:00 India, once a day, not on Sundays or holidays, not after an automatic check-out | On **(confirm)** |
| `waiting` | The requester's supervisor today; every HR if there is none | A new request from their team. At most one notification per 30 minutes per person ("Requests are waiting") | On for supervisors and HR **(confirm)** |

## 6. Privacy: what a locked phone may show

A lock screen is public: a colleague, family or a thief can read it. So a notification carries **no name, no time, no date, no reason, no status code, no decision and no place**, only the kind:

| Kind | Title | Body |
|---|---|---|
| `decided` | Attendance | Your request was decided. Open the app to see it. |
| `no_checkout` | Attendance | You haven't checked out yet. |
| `waiting` | Attendance | A request is waiting for you. |

- **Google's role.** FCM passes these words and the device token through Google. It sees that a device got "Attendance: a request is waiting", nothing more. This is a new third party, alongside Supabase and Cloudflare. The staff privacy notice (THREAT_MODEL 5.18) gains a line: "If you turn on notifications, Google delivers them. They contain no personal details." **(confirm)**
- **What is stored, and for how long:**
  - device tokens, until the person turns notifications off, signs out on that device, or FCM says the token is gone;
  - queue rows, up to 7 days.

  Neither is in the backups.
- **How to say no.** Leave the switch off, or turn it off at any time, in the app or in the browser's site settings.

## 7. Commands

- `node --test` runs everything; `node --test security/` runs the attack tests.
- The Function is tested like `verify.js`: `onRequest` gets a fake `env` and a stubbed `fetch`, so nothing calls Google.

## 8. Boundaries

- **Always:**
  - templates only;
  - opt-in;
  - the subscription is deleted on sign-out;
  - tokens stay in `private`;
  - every secret is a Cloudflare secret or a Vault secret.
- **Ask first:**
  - adding an event;
  - putting any detail in a notification;
  - adding analytics or any other Firebase product.
- **Never:**
  - a service-account file or push key in the repo, chat or a log;
  - the default admin service account;
  - a token or the queue readable through PostgREST;
  - free text from the database in a notification.

## 9. Risks (Security's view, tests to come with the code)

| Risk | Control | Test |
|---|---|---|
| Someone calls `/api/push` to spam staff | `PUSH_KEY`, compared in constant time; templates only, so the worst case is a burst of "Open the app" | Function: 403 without the key, with a wrong key, and with a key of another length |
| The sender key leaks | Only in Cloudflare secrets; a role that can only send messages; rotate by adding a new key, then deleting the old one | CI-01 already fails on any private key in the repo |
| One person reads another's tokens or queue | `private` schema, no grants, RPCs act on the caller only | DB: direct access refused for every role; register and unregister affect only the caller |
| A shared PC receives the last person's notifications | The own-device question; unregister on every sign-out path | Browser: each sign-out path calls unregister first |
| A notification leaks personal data | Fixed templates without any database text | Function: the message sent equals the template for its kind, whatever the body says |
| A notification flood drains the free tiers | Cron takes at most 100 a minute; `waiting` is coalesced; at most 5 tokens per person | DB: the 6th token replaces the oldest; one `no_checkout` a day |

## 10. Success criteria

- With the switch off, nothing is registered and the browser never asks for permission.
- Eve's approved request reaches her phone within 2 minutes, worded exactly as in section 6.
- After sign-out on a device, that device gets nothing for the person.
- The Function refuses every call without the key; `node --test` stubs all calls to Google.
- No secret appears in the repo, in `git log -p`, or in any log line.

## 11. Out of scope (deferred)

- Email or SMS.
- Choosing events one by one, or quiet hours.
- Notification history in the app.
- Native apps.

## 12. Questions for the owner (each with a default)

1. **Two secrets, not one** (`FCM_SERVICE_ACCOUNT`, plus `PUSH_KEY` in Cloudflare and in Supabase Vault). A single secret would mean either the database can't prove an event to the sender, or the sender needs database rights, which would be the service-role key. Default: two. **(confirm)**
2. The 19:00 reminder time. Default: 19:00, every working day. **(confirm)**
3. `waiting` for HR when a person has no supervisor. Default: yes, to every HR. **(confirm)**
4. Offer notifications only after "This is my own device"? Default: yes. **(confirm)**
5. Add the Google line to the staff privacy notice? Default: yes. **(confirm)**
