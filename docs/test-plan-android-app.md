# Test plan: the Android app on your own phone (Spec S)

For the owner. About 2 hours in all, most of it waiting. Do the steps in order. Each step says what to do, what you should see, and what to send back.
Written by the tester on 31 Dec 2026, from Specs S and R. The wording of the app's screens may differ a little; the *behaviour* is what counts.

## Before you start

- **A working day; finish each step before 6:30 PM.** The 6:30 PM job closes every day still ON, and after 6:30 PM only labourers can switch ON. Both would spoil the results. Not on a Sunday or a holiday. Steps 4, 5 and 7 each take 30 to 60 minutes, so split the plan over two days if you start after 2 PM.
- **What must be live first:** the APK link on the website, the app's return address added in Supabase (your step 2 in Spec S), and the database changes for Spec S. For step 7 also Spec R2 (OD times).
- **A phone** (Android 10 or later) with mobile data or Wi-Fi, and a charged battery.
- **Two logins:** your own (HR), and a test employee login (any Google account that HR has added as an employee; it must not be HR). Step 7 needs the test employee, because HR can never approve their own OD. Use the test employee on the phone for steps 2 to 7, and your own HR login on a laptop to watch the results.
- **A zone to walk out of.** Easiest: the real office zone, if you are at the office. Open Zones on the website and note its radius. Or make a small test zone (about 100 m) where you stand, **for chosen people only** (needs Spec R1), and delete it afterwards. **Do not** make an *Everyone* zone at home: all staff could then check in there.
- **A way to watch from outside the phone.** On the laptop, sign in as HR and open *Attendance history* (or *My attendance* for the test employee). You will read the result there, so you never have to unlock the test phone before the wait is over.
- **A clock.** Write down times to the minute. "About 4" is not enough.

## What to send back, for every step

1. **Pass or fail** (or "not sure").
2. **The times you noted** (see each step).
3. **One or two screenshots** where the step asks for them.
4. **The words on screen**, if anything surprised you (an error, a message you did not expect). A screenshot is best.

At the very start also send: the **phone brand and model**, the **Android version** (Settings → About phone), and the **app version** (shown on the help page or in the app's About; or the name and date of the APK file).

A copy-and-fill table is at the end.

---

## Step 1. Install the APK

**Do**
1. On the phone, open the website in Chrome and tap **Get the Android app**.
2. Download the APK. Open it. Android will say it blocks installs from this source: tap **Settings**, allow *Chrome* (or *Files*) to install apps, go back, tap **Install**.
3. If Google Play Protect says "unrecognised app", tap **More details → Install anyway**. This is expected: the app is not in the Play Store.
4. Open the app. The icon is called **IPPE Attendance**.

**Expect**
- The download is one file. The install finishes and the app opens.
- The app shows the sign-in screen of the website, inside the app.
- The help page lists the battery steps for your phone brand.

**Send:** Pass or fail; a screenshot of any warning you had to get past; the phone and Android details above.

## Step 2. Sign in, and the permissions

**Do**
1. On the sign-in screen, pass the *I am not a robot* check (Turnstile) if it asks.
2. Tap **Sign in with Google**.
3. Sign in as the **test employee**.

**Expect**
- Google's page opens in the **phone's browser** (Chrome), not inside the app. If Google says "this browser or app may not be secure" or "disallowed_useragent", that is a **fail**.
- After you choose the account, the phone comes **back to the app** by itself, and the Dashboard shows the test employee's name.

**Send:** Pass or fail; a screenshot of the Google page (so the address bar shows it is the browser); a screenshot of the Dashboard.

Then, still on the Dashboard, tap **Show my zones**.

**Expect**
- A prompt for location. Choose **Precise** and **While using the app**. (Do **not** choose "Allow all the time". The app must work without it; if it asks for "all the time" or sends you to settings for it, that is a fail to report.)
- A prompt for notifications (Android 13 and later). Choose **Allow**.
- The map and the words "You are inside ..." or "You are about N m outside ..." appear.

**Send:** Pass or fail; which prompts appeared and what you chose.

## Step 3. The battery setting

**Do**
1. On the help page tap the button that opens the phone's battery settings for the app. If it opens the wrong page, go to Settings → Apps → IPPE Attendance → Battery.
2. Set it to **No restrictions** (Samsung: *Unrestricted*; Xiaomi: *No restrictions* and turn *Autostart* on; Vivo, Oppo, Realme: allow *background activity* / *auto-launch*). Names differ by phone; follow the help page for your brand.

**Expect**
- The button opens the right settings page, and the help page's steps match what your phone shows. If a step on the help page does not exist on your phone, say which.

**Send:** Pass or fail; a screenshot of the final battery setting; the wording on your phone that the help page got wrong, if any.

## Step 4. Check in inside a zone, then lock the phone and walk out (the main test)

**Do**
1. Stand **inside** the zone, not near its edge (50 m or more from the edge). In the app, check **Show my zones** says "You are inside ...".
2. Switch **ON** (check in). Note the **time you switched ON**.
3. Look at the notification shade (swipe down). **Expect** a fixed notification: "IPPE Attendance is checking your location while you are checked in." You cannot swipe it away. Take a screenshot.
4. Stay inside for **5 minutes**.
5. **Lock the phone** (screen off) and put it in your pocket. Do not open the app again until the end of this step.
6. Walk out of the zone, in a straight line, at a normal pace. Walk until you are **at least 150 m past the edge**. Note the **time you crossed the edge** (use a map or the radius you noted).
7. Stop there and wait. Do not touch the phone.
8. From the laptop (HR login, *Attendance history*; or the test employee's *My attendance*), refresh every minute. Note the **time the check-out first appears**.

**Expect**
- The check-out appears **within about 6 minutes of crossing the edge**. (The tester's line: pass up to 7 minutes; 7 to 10 minutes is "slow, tell me"; more than 10 is a fail.)
- It is shown as an **automatic** check-out ("Auto" on *My attendance*, "automatic" on the day line).
- The **check-out time is the last time you were inside the zone**: about the time you crossed the edge, up to 3 minutes before it. It must **not** be the time you saw it appear.
- The day's mark stays P.
- When you unlock the phone: the app says "You left the zone at ... and were checked out", and the notification is gone.

**Send:** Pass or fail; times: switched ON, crossed the edge, check-out appeared, check-out stamped; a screenshot of the History or *My attendance* row showing the check-out and "Auto"; a screenshot of the notification (from 3).

**If it fails** (no check-out for more than 10 minutes, or the day is still ON at the 6:30 PM close): send the phone model and a screenshot of step 3's battery setting. A phone's battery saver is the most likely cause.

## Step 5. The phone off for more than 30 minutes

Two short runs; do the long one second.

**5a. Off for about 15 minutes: nothing should happen**
1. Inside the zone, switch **ON**. Wait 5 minutes. Note the time.
2. Switch the phone **fully off**. Note the time. Wait **15 minutes**. Switch it on.
3. **Expect:** the day is **still ON**, no automatic check-out. The app starts sending again within a few minutes.

**5b. Off for 40 minutes: the day ends**
1. Still ON (or switch ON again). Note the time you switch ON. Stay inside the zone for 5 minutes so the app sends readings.
2. Switch the phone **fully off**. Note the **time it went off**. Do not move the phone.
3. Wait **40 minutes** (the check runs every 5 minutes, so the day should end about 30 to 35 minutes after the phone went off). Watch from the laptop. Note the **time the check-out appears**.
4. Switch the phone on. Open the app.

**Expect**
- The day is checked out, marked **automatic**.
- The check-out time is the **last time the app saw you inside the zone**: close to the time the phone went off, up to 3 minutes before it. Not the time you switched the phone on, and not the time the job ran.
- On the phone, the app says you are checked out. Switch **ON** again inside the zone: it **works**, and the switched-off gap is **not counted as work** (check *Hours worked* on *My attendance*).

**Send:** Pass or fail for 5a and 5b; times: ON, phone off, check-out appeared, check-out stamped; a screenshot of the History or *My attendance* row for 5b.

## Step 6. Check out by hand: the notification and the location stop

**Do**
1. Inside the zone, switch **ON**. Note that the notification is there.
2. Switch **OFF**. Note the time.

**Expect**
- The notification **disappears** right away.
- If your phone shows a location indicator in the status bar, it goes away within a minute.
- (Android 12 and later) Settings → Location → *App location permissions* or *Recent access* shows IPPE Attendance was **not** using location since the time you switched OFF. This is how you can see that nothing is read while checked out.

**Send:** Pass or fail; a screenshot of the notification shade after OFF; a screenshot of *Recent access* if your phone has it.

## Step 7. An OD window (needs Spec R2)

HR cannot approve their own OD, so use the **test employee** on the phone and approve from your HR login on the laptop.

**Do**
1. In the app, as the test employee, ask for an OD **for today**, From = **10 minutes from now**, To = **40 minutes from now** (round to the minutes the form allows; To must be before 6:30 PM). Write the two times.
2. On the laptop, as HR, open *Requests* and **approve** it. **Expect:** the approval list shows the times.
3. On the phone, open the Dashboard. **Expect:** a line like "OD today, 10:00 AM to 10:30 AM: check-in works anywhere in this time. After 10:30 AM, be inside a work zone or you are checked out." The same line appears in **Show my zones**.
4. Walk to a place **outside every zone** (150 m or more past the edge). Wait until the From time. Switch **ON**. **Expect:** it works, "outside the zone" is **not** refused. (Before the From time, outside a zone, it must be refused with "You are not at the office or work site".)
5. Lock the phone. Stay outside. **Expect:** you are **not** checked out while the window is open, however many minutes pass. Check the laptop once or twice.
6. After the To time passes, keep the phone locked and stay outside. Watch the laptop. Note the **time the check-out appears**.

**Expect (after the To time)**
- Checked out **within about 6 minutes after the To time**, marked **automatic**.
- The check-out is stamped at the **OD end** (the To time), or later only if the app saw you inside a zone after it. Not the time you saw it.

**Send:** Pass or fail for each of 3 to 6; the times (From, To, switched ON, check-out appeared, check-out stamped); screenshots of the Dashboard OD line, the approval list, and the day's row.

## Step 8. Restart the app: stay signed in

Do this while **checked out**. (Swiping the app away while checked in stops the location service; the help page says not to. That case is Step 5's.)

**Do**
1. Open the app, signed in. Swipe it away from the recent-apps list. Wait a few seconds. Open it again.
2. Then **restart the phone**, wait for it to start, open the app.

**Expect**
- After both restarts you are **still signed in**: no Turnstile, no Google page, straight to the Dashboard.
- Compare: on the phone's **browser**, the website signs you out when you close the tab (unchanged). That is expected and not a fail.

**Send:** Pass or fail for each restart; a screenshot of the Dashboard after the phone restart.

## Step 9. The HR panel is hidden in the app

**Do**
1. Sign out of the test employee. Sign in to the app as **yourself (HR)**: Turnstile, then Google.
2. Look at the app's menu on the Dashboard.
3. Then, in the phone's browser, open the website as HR and look at the same menu.

**Expect**
- In the **app**, the HR items (People, Zones, Reports, Payroll summary, and the rest of HR's panel) are **not there**. The menu says **"HR panel: use the website"**. Also try typing `#people` at the end of the address: it should not open an HR page. If it does, tell me (the server still protects the data, but the spec says hidden).
- HR can still **check in and out** in the app like everyone else, and see Dashboard, My attendance, History, Holidays and Policies.
- In the **browser**, the full HR panel is there as today.

**Send:** Pass or fail; a screenshot of the app menu; a screenshot of the browser menu.

## Step 10. A website check-in is refused unless HR ticks the person

**Do**
1. Sign out of the app. In the phone's **browser** (or the laptop), open the website as the **test employee**. Try to switch **ON**.
2. As HR on the laptop, open *People*, tick **may check in on the website** for the test employee, save. Try again in the browser.
3. **Untick it afterwards.**

**Expect**
- Before the tick: the switch is **refused** with a message telling you to use the app.
- After the tick: it works as it does today (inside a zone it checks in; outside it is refused).
- The app itself always works without the tick.

**Send:** Pass or fail; a screenshot of the refusal message; a screenshot after the tick.

---

## Results sheet (copy, fill, send)

| Step | Pass / Fail / Not sure | Times (to the minute) | Notes or screenshot names |
|---|---|---|---|
| Phone, Android, app version | | | |
| 1 Install | | | |
| 2 Sign in and permissions | | | |
| 3 Battery setting | | | |
| 4 Lock and walk out | | ON ___ crossed edge ___ check-out seen ___ stamped ___ | |
| 5a Off 15 min | | off ___ on ___ | |
| 5b Off 40 min | | ON ___ off ___ check-out seen ___ stamped ___ | |
| 6 Check out by hand | | | |
| 7 OD window | | From ___ To ___ ON ___ check-out seen ___ stamped ___ | |
| 8 Restart | | | |
| 9 HR panel hidden | | | |
| 10 Website tick | | | |

## When you finish

- Delete the test zone and any test OD, and untick the website tick, if you made them.
- **Do not send** the signing key, any password, or any one-time code. Screenshots of the screens above are enough. They show names and times, which is fine.
