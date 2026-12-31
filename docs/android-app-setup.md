# Android app: the owner's steps

The Android app is built from our website and installed directly from GitHub. It does not go through the Play Store, so it costs nothing. Only the owner can do the steps on this page. Each step says where to click and what to keep.

## 1. Make the app's signing key (once)

The signing key proves that a new app update comes from us. Make it once, and never make a second one.

1. Install Java 17 or newer on your computer (it includes the `keytool` program).
2. Open PowerShell in a folder you choose, for example `C:\ippe-keys`.
3. Run this command. It asks you to choose one password, twice. Write that password down.

```powershell
keytool -genkeypair -v -keystore ippe-release.jks -storetype PKCS12 -alias ippe-attendance -keyalg RSA -keysize 2048 -validity 10000
```

4. Answer the questions (name and organisation can be "IPPE"). Keep the answers.
5. You now have one file, `ippe-release.jks`, and one password. That single password is used for both the store and the key (see step 2).

**Keep a copy of the file and the password in two safe places**, for example your password manager and an encrypted USB drive. Do not put them in the project folder, in email or in chat. Never send the key file or its password to anyone, Claude included. Nobody will ask for them.

**If the key is lost,** no phone can take the next update. Every staff phone must uninstall the app and install it again. Keep the copy safe.

## 2. Add the four secrets to GitHub

The secrets are stored in GitHub. They are never written in the project files.

1. On GitHub, open the repository, then **Settings**, then **Environments**.
2. Create an environment called `android`.
3. In that environment, under **Deployment branches and tags**, choose the option that limits runs to selected branches and tags. Allow only the branch `main` and the tag pattern `v*`. This stops a run from any other branch reading the signing secrets.
4. In the repository's **Settings**, then **Tags** (or **Rulesets**), protect the tag pattern `v*` so that only the owner can create or move these tags. A release is made from a tag, so this keeps a stranger from publishing an APK.
5. Under **Environment secrets** (not repository secrets), add these four. Names must match exactly.

| Name | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The key file, turned into text (see below) |
| `ANDROID_KEYSTORE_PASSWORD` | The one password you chose in step 1 |
| `ANDROID_KEY_ALIAS` | `ippe-attendance` |
| `ANDROID_KEY_PASSWORD` | The same password as `ANDROID_KEYSTORE_PASSWORD` (keytool uses one password) |

To get the text for `ANDROID_KEYSTORE_BASE64`, run this in PowerShell in the folder that holds the key file. Copy the output as one line:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("ippe-release.jks"))
```

Do not paste the output anywhere else.

## 3. Add the app's return address in Supabase

When you sign in on the app, Google sends you back to the app. Supabase must allow that address.

1. Open the Supabase dashboard, then **Authentication**, then **URL Configuration**.
2. Under **Redirect URLs**, click **Add URL**.
3. Paste this address exactly: `com.ippe.attendance://login-callback`
4. Save.

## 4. Build the APK and install it on your phone

1. On GitHub, open **Actions**, then **Android APK**, then **Run workflow**. Type the version, for example `1.0.0`, and run it. Or push a tag such as `v1.0.0`.
2. Wait for the run to finish green. A red run prints the missing step in its log. Fix that step and run it again.
3. On your Android phone, open the repository's **Releases** page (or the link on the website's "Get the Android app" page) and open the newest release.
4. Download `ippe-attendance-<version>.apk`.
5. Tap the file. If Android asks, allow installs from your browser for this one time.
6. Sign in with Turnstile, then Google. Check in inside a zone and check the result on the website.

Staff install the same file the same way.

## Privacy notice

Paste the updated privacy notice under **Policies** then **Privacy** in the admin panel. The text is in Spec S, section S7.
