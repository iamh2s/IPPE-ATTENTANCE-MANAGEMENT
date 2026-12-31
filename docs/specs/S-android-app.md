# Spec S: the Android attendance app, an APK from our website (a delta to Specs M, N and Q)

Status: approved by the owner on 31 Dec 2026 ("Yes, build both"), together with Spec R, including the S4 and S5 defaults (the owner was told to say if they wanted them different, and approved). Built alongside R; it goes live after R.

**The owner's words, 30 Dec 2026:**
- "if i went zone out it should automatically check out ??.."
- I explained that a website can't read the location while the phone is locked. The owner: "we can do mobile app insert of website to do this one".
- I explained the Play Store, Apple's fee and Google's 2027 rule. The owner: "we can build apks noo need to work on playstore and all".
- "hr panel at website / but hr attentance should done on mobile app"
- "what about iphone users"

## Objective

- **Staff check in and out on an Android app.** While someone is checked in, the app sends their location every few minutes, also with the phone locked, so leaving a zone checks them out.
- **HR's panel stays on the website.**
- **Zero cost:** no Play Store, no card, no paid service.

## Current behaviour

- **Website only.** The page sends the position every 2 minutes (`PING_MS`), and only while it is on screen.
  - A locked phone or a closed tab sends nothing.
  - Then the day stays ON until the 6:30 PM close.
- **Sign-in:** Turnstile first, then Google (PKCE). The session is kept in sessionStorage, so it ends when the tab closes.

## New behaviour

### S1. The app

- An Android app "IPPE Attendance" (package `com.ippe.attendance`), built with Capacitor around our website.
- **Preferred: the live site.** The app opens https://ippe-attendance.pages.dev, so a website update reaches the app with no new APK.
  - If that can't work with our security headers (CSP), the web files are packed into the app instead, and each change ships a new APK.
  - Frontend decides this with a short trial first.
- **Free plugins only** (MIT or Apache licence).
- **Building:** GitHub Actions builds the APK and signs it with the owner's key, which is kept in GitHub secrets.
- **Getting it:** a "Get the Android app" link and a help page on the website. No Play Store.
- **New versions:** the app tells the person when a new APK is out.

### S2. Signing in on the app

- Turnstile still guards sign-in.
- Google sign-in opens in the phone's browser, because Google blocks sign-in inside an app's web view. It then comes back to the app. PKCE stays.
- The app stays signed in after a restart, since it is a personal phone. The website keeps signing out when its tab closes.

### S3. The location while checked in

**Start and stop**
- On check-in, the app starts a location service. It shows a fixed notification: "IPPE Attendance is checking your location while you are checked in."
- Check-out, by hand or automatic, stops the service.
- Nothing is read or sent while the person is checked out.

**Permissions**
- Location "While using the app", and notifications.
- The service keeps going with the phone locked, so "Allow all the time" is not needed. Frontend confirms this on Android 10 and later.

**What it sends**
- At least one reading every 2 to 3 minutes while checked in, and more often while moving.
- The readings go through the existing `ping_location`.
- Fake (mock) locations are refused.

**Fewer false check-outs from GPS jumps**
- "Outside" needs two readings at least 3 minutes apart.
- Each must be outside the zone by more than its error.
- This applies to the website too.

**Battery savers.** The help page shows how to set the app's battery use to "No restrictions":
- on Xiaomi, Vivo, Oppo, Realme and Samsung;
- with a button that opens the phone's battery settings.

### S4. Attendance in the app, HR's panel on the website (my default; the owner may change it)

**Check-in only in the app**
- Check-in and check-out work only in the app.
- HR can tick "may check in on the website" for a person without an Android phone, such as an iPhone user. That person uses the website exactly as today.

**Which screens where**
- HR's panel is on the website: employees, zones, payroll, reports and approvals.
- Inside the app, the HR panel is hidden, and the menu says "HR panel: use the website".
- Supervisors keep their team screens in the app and on the website.
- HR checks in on the app like everyone else.

**How the server knows.** The app sends a marker with check-in.
- A website check-in without it gets `use_app`, unless the person is ticked.
- A technical person could fake the marker. S5 makes faking pointless, because no location would follow.

### S5. When no location arrives (my default; the owner may change it)

**The rule**
- A person checked in on the app may send no reading at all for 30 minutes: phone off, location off, app stopped or swiped away, or no internet.
- Then the day ends at the last time the app saw them inside a zone, marked automatic so HR sees it.
- When readings come back, they can switch ON again. The gap isn't counted as work.

**Any reading counts.** A rough reading (worse than ±150 m) counts as a sign of life, so a person indoors with weak GPS is not cut off. A new column records the last reading of any kind.

**The job:** it runs every 5 minutes on pg_cron, which is free.

**It doesn't apply to:**
- WFH people;
- the time inside an OD or permission window;
- people with no zones;
- people ticked for the website.

### S6. iPhone users

- **There can't be a free iPhone app.** Apple charges $99 a year.
- **iPhone users keep the website, with HR's tick:**
  - the website sees them leave a zone only while it is open on their screen;
  - otherwise their day closes at 6:30 PM, marked automatic for HR to check.

### S7. Privacy notice

Add these lines:
- While you are checked in on the Android app, it sends your location every few minutes, also when the phone is locked, and it shows a notification.
- It sends nothing while you are checked out.
- Positions are kept as today (`position_days`).

## Owner steps (Claude can't do these)

1. **Make the app's signing key once,** on your computer, with one command we give you.
   - Keep a copy safe: if it is lost, every phone must remove and reinstall the app.
   - Put it into GitHub's secret settings (4 values).
2. **In the Supabase dashboard,** add the app's return address under Auth → URL Configuration → Redirect URLs.
3. **Test on your own Android phone:** install the APK there. After that, staff install it.
4. **Paste the updated privacy notice** into Policies → Privacy.

## Success criteria

**On a real Android phone**
- Check in inside a zone, lock the phone and walk out. The day is checked out within about 6 minutes, stamped at the last time inside.
- Switch the phone off for over 30 minutes while checked in. The day ends at the last time seen inside a zone.

**Website and app**
- A website check-in gets `use_app`, unless HR ticked the person. Ticked people work as today.
- The notification shows only while the person is checked in. Check-out stops the location service.
- Sign-in works in the app (Turnstile, then Google), and it survives an app restart.
- The HR panel is hidden in the app.

**Cost and keys**
- No new paid service.
- The APK builds in GitHub Actions with the key from secrets. The key is never in the repo.

## Risks

- **Google's 2027 rule.** Google is starting to require registered app makers for apps installed outside the Play Store.
  - It starts on 30 Sep 2026 in Brazil, Indonesia, Singapore and Thailand, and goes worldwide in 2027. No India date was found.
  - Then either a one-time $25 registration (needs a card), or each phone takes extra warning steps to install.
  - We decide when it comes.
- **Battery savers** on some phones stop the service until the setting is changed. S5 then ends the day after 30 minutes.
- **Swiping the app away** from recent apps can stop it. S5 then applies, and the help page says not to do it.
- **GPS can be faked** on rooted phones. The app refuses mock locations, but it can't stop everything.

## Agents

- **frontend:**
  - the Capacitor project (`android/`) and its plugins;
  - the app-only parts of the website: starting and stopping the service, sign-in through the browser, hiding the HR panel;
  - the download page and the help page;
  - the page tests.
- **backend:**
  - the app marker and the website tick in `check_in`;
  - the last-reading column and the 30-minute job;
  - the outside rule (two readings 3 minutes apart, beyond their error);
  - db tests.
- **devops:**
  - the GitHub Actions APK build, signed from secrets;
  - publishing the APK and its version file on the site;
  - the release steps, and the owner's key steps written out plainly.
- **security:**
  - a threat model: a faked marker, mock locations, the signing key, the return address being taken over, the session stored on the phone;
  - a review.
- **tester:**
  - browser checks of the website side;
  - a step-by-step test plan for the owner's phone;
  - a mutation pass.

## Not in S

- A Play Store listing, or an iPhone app (both cost money).
- Location while checked out.
