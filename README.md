# Family Hub

![Family Hub — One home. One shared view.](docs/images/readme-header.svg)

A private household calendar and task app for one home. It runs as one service with a local database.

**[Run it](#run-it) · [Add a display](#add-a-display) · [Develop locally](#develop-locally)**

## At a glance

![Reference illustration of the Family Hub calendar with weather, routines, chores, and token balances](docs/images/family-hub-reference.svg)

*Reference illustration based on the October 2026 UI, not a browser screenshot.
All names, events, balances, and weather are invented sample data. Weather and
token balances are optional. Phones use a compact agenda instead of this wide
calendar layout.*

## Run it

Use the published image and `compose.yaml`. You choose the host tool. Family Hub does not install or update the host for you.

1. Copy `.env.example` to `.env`.
2. Set `SITE_URL` to the address you type in the browser, such as `http://hub.home.example:3000`. Do not add a trailing slash.
3. Set `FAMILY_HUB_VERSION` to an immutable image tag.
4. Run `docker compose pull` and `docker compose up -d`.
5. Open that same address. Restore a backup or create the first adult.

Keep port 3000 on your private network. Use HTTPS before phones install the app or you use it across networks. Do not forward port 3000 to the internet.

Backups are downloaded from **Settings → Account & data**. A backup is the whole household. Keep it private.

See the [published image guide](docs/published-image.md) and the [update and recovery guide](docs/update-and-recovery.md).

## Settings

Settings use a desktop navigation column and aligned setting rows. On phones,
all section tabs remain visible above the page. Sections cover Display, Screens,
Calendars, Routines, Weather, Household, Account & data, and Connections.
Calendar add/edit opens on the page with Back and Cancel controls. Unsaved
changes require confirmation before leaving.

Lists, task forms, and reminder editors share labels, action placement, and
palette-aware controls. Task completion remains a checkbox, not an on/off switch.
Task and reminder forms keep failed edits for retry, block duplicate saves, and
ask before discarding unsaved changes through Cancel, Escape, or navigation.
Save failures stay beside the affected form. A failed task-completion request
restores its checkbox and shows a message beside the tasks. Household palettes,
calendar event colors, token coins, and wall-display touch targets stay distinct.
Routines configure the household widget independently of calendars.

Calendar events appear in start-time order across calendars and local reminders.
Calendar order breaks ties when events start at the same time. Week-start settings
are under **Calendars → Calendar display preferences**. Manage private or public
iCal feeds and Google Calendar together under **Settings → Calendars**.
If an iCal feed fails, the calendar shows the last successful events for that
feed and date range when available. It marks them as saved data and shows the
last refresh time in UTC. This bounded cache stays in memory and resets when the
service restarts. If the range has no saved result, the feed shows no events;
other calendars and local reminders remain visible.
Use **Account connections** to manage the Google account separately from its calendars.
Select **Add a calendar** to choose a source
type. Test an iCal feed before saving it. The saved-calendar list shows each
source's status and lets adults enable it, choose a shared color, or remove it.
Removing a Google calendar only removes it from Family Hub. Google setup is in
the [Google Calendar guide](docs/google-calendar.md).

- Preference forms use explicit Save buttons, including token visibility.
  Unsaved edits stay in this browser tab. Leaving a section or the settings view
  asks before discarding edits. Failed saves keep the draft for retry.
- Household preferences apply to all displays. The header light/dark toggle is
  local to the current browser. Screen pairing and revocation are under Screens.
  A layout preview is not a live screenshot; Last seen is the last screen report.
- Weather and calendar settings show connection status and last successful
  refresh when known. Checks happen during normal dashboard/calendar requests.
  Attempt history resets when the service restarts; the weather cache retains
  its last successful fetch time. Provider failures do not expose raw errors.
- Saved weather keys are not returned to the browser. Leave the replacement key
  blank to keep the saved key. The Show replacement key checkbox reveals only
  text you enter, not the saved key.
- Account & data separates account controls, backup download, installed version, and
  restoration. Restore replaces household data and restarts the service. Save a
  current backup first. Updates remain a host-owner operation.

Adults can open a child's token ledger to add or subtract available funds in
$0.25 increments. A reason is required. The chore-earned total stays unchanged,
and a correction cannot make the available balance negative. Withdrawals and
manual adjustments can be reversed once. The original line remains visible and
marked as reversed. Paired displays can still dispense tokens, but they cannot
adjust or reverse ledger entries.

Adults can record a one-off reward from Chores without creating a chore:
choose the child, describe the work, and enter an amount in $0.25 increments.
Amounts that are not exact $0.25 multiples are rejected, never rounded. Review
the child, description, and amount before confirming. The entry appears in the
child's ledger with its description and does not change the chore-earned total.
To correct it, an adult reverses the ledger line. An adult can set a 6-digit
reward PIN in Account & data. A paired display can then record a one-off
reward after the PIN is entered at confirmation. Five incorrect PIN attempts
lock display rewards for 15 minutes. The PIN cannot adjust or reverse entries.

Completing a chore assigned to anyone does not change that chore. If the chore
has a reward, choose the child who earned it before the completion is saved.
The reward is added to that child's available balance. Unchecking the chore
removes the reward when it has not been withdrawn.

## AnyList

Adults can enable **Grocery Lists**, **Meal Plan**, or both under
**Settings → Connections → AnyList**. Turning AnyList off pauses both and
keeps their settings. Other iCal feeds and Google calendars work independently.

For read-only meals, link [AnyList’s official meal subscription](https://help.anylist.com/articles/meal-plan-icalendar-other-apps/)
separately from the grocery login. Edit meals in AnyList. Choose visibility and
color in **Settings → Calendars**. To show planned meals for today and the next
seven household dates, add the optional meals widget to each desired Home
layout under **Layout options > Widgets**. Existing layouts stay unchanged.

## Shared lists

**Lists** shows selected lists from one AnyList account. Up to three appear
together on wide screens; phones and larger selections use tabs.
Signed-in household members and paired displays can add
items and check or uncheck them. Only adults can connect AnyList or delete
completed items. Main navigation is on the left on wide screens and at the
bottom on phones.
The add field suggests common grocery and household names plus names from all
enabled selected lists. A suggestion fills the field; select **Add item** to add
it. Suggestions use local data and do not send typed text to an online catalog.

## Home and layout editing

**Home** is the landing dashboard, with calendar, weather, routines, chores,
and token widgets. An unfinished routine from an earlier period stays visible
in later periods. Checking it off there keeps it visible for 30 seconds so it
can be unchecked again; after that, the usual past-period hiding applies.
**Calendar** is a separate full-calendar page showing the
same events. Signed-in adults select **Edit layout** in the existing top header to
change the widgets directly on Home.
On desktop Home, scroll within a busy calendar day to see events that do not
fit in the cell.
Drag the move handles, resize from corners, or use arrow keys on a handle.
Dragging inserts a widget before or after its drop target and closes its old
slot. Other columns stay in place. Up and down arrow keys reorder neighboring
widgets; left and right movement can return to empty screen edges. Resizing
instead pushes overlapping widgets down.
Each cog opens an anchored settings popover for size and weather presentation.
The six-dot drag handle is to its right. The eye beside the cog toggles widget
visibility in the draft; Calendar stays visible. Widgets hidden before editing
stay off the canvas, so entering edit mode does not move the visible widgets.
Restore them from **Layout options > Widgets**. Widgets hidden during the
current edit remain marked **Hidden** until Save. Popovers close on Escape or an
outside click and do not open a new window.
Widget settings open above or below the cog on the side with more visible
space. Drag the settings heading to move the popup out of the way, or focus
the heading and use arrow keys (Shift moves farther). It stays within the
visible screen; reopening it places it beside the cog again.
The sliders button in the header opens **Layout options**, including display
settings, widget visibility, and move/size controls. These options float over
the page only when requested; they do not add a heading or consume canvas space.
**Save** and **Cancel** stay in the existing top header; there is no separate Home bar.
Nothing is saved until Save is selected. Cancel restores the previous layout.
Editing controls overlay the upper-right widget corners and do not add widget
scrollbars or change content height. Normal viewing keeps content scrolling.
Hidden routines and chores remain available through navigation. Outside edit
mode, visible widgets move up to fill vertical gaps left by hidden or unavailable
widgets. This does not change their saved editing positions or widths.
Weather and token balances still require their household settings to be enabled.
Forecast days wrap to fit the card, including five-day forecasts. The selected
provider and household day count still determine how many days are available;
the layout does not create missing forecast days. Extra card height spreads the
forecast evenly. If the forecast is too tall, scroll inside the Weather card.
In the desktop layout editors, the forecast scrolls without moving the resize
handles.
To edit a paired display remotely, open **Settings > Screens > Edit layout** for
that display. An inline workspace expands inside Screens, not in a modal or
new window. Only adults can edit layouts.
The remote workspace runs the same Home page as the registered preview,
including its centered width, theme, current weather, text size, and spacing.
It does not stretch copied widgets across the canvas. Draft changes update
that isolated page before Save without changing the registered preview or the
admin browser's presentation. Move controls and settings popups stay readable
outside the scaled preview. The editor opens after Home finishes loading its
widgets, so enabled token balances appear and can be edited from the start.
Previews use the paired browser's reported viewport in CSS pixels, not its
physical display resolution. Resizing that browser updates the thumbnail and
an open editor without discarding draft changes. Adult sign-in on the paired
browser does not stop viewport reports. Resizing the admin window only changes
the preview's fit scale.
Displays receive their own saved layout when connected and after reconnecting.
An adult signed in on a paired display edits that display's saved layout through
Home Edit layout mode, rather than an unrelated browser-local override.
Unscaled move and size controls are also available for touch screens.
Widgets snap to a twelve-column grid; intersecting widgets move down without
overlapping. Very small sizes and layouts beyond 96 rows are not accepted.
Rows fill the browser height below the header, so the Home canvas uses the whole
visible area without a bottom gap. Changing the number of rows in use resizes
every row. Rows never drop below 48 px; a taller layout scrolls the page instead.
Saved row numbers do not change.
Choose **Save layout** to apply the draft, or **Cancel** to discard it.
Saving a remote layout also reloads that screen's admin preview immediately,
including when the actual display is offline. The admin's own dashboard does
not change. Phones stack widgets in saved top-to-bottom, left-to-right order.
Small widgets scroll their contents. Existing saved positions and preferences
are retained on Home. Widget placement never changes the full Calendar page.
Use **100% preview** to inspect a large screen's widgets without shrinking their
text. The editor content canvas is limited to 3840 × 2160; the saved grid still
scales to larger displays.
Existing local preferences remain in use until an adult saves a display layout;
the saved layout then takes priority. Reconnecting an existing screen keeps its
saved layout. Removing the screen also removes its saved layout.

## Appearance

Open **Appearance** from the main navigation. **Colors** contains the 16 plain
palettes. **Holiday themes** contains Christmas, Halloween, Valentine’s Day,
and Thanksgiving treatments. **Dashboard** links to Home editing.
You can also select **Use household default**. The choice is saved in that browser.
Light/dark mode and any scheduled dark mode remain separate. The household
default remains one of Green, Slate, Blue, or Warm.

Christmas, Halloween, Valentine’s Day, and Thanksgiving are manual choices,
available all year. Each adds a matching ornament, an illustrated calendar frame,
and a coordinated header: Christmas garlands and warm lights, Halloween pumpkins
and webs, Valentine hearts and ribbons, or Thanksgiving leaves and harvest details.
Decorations are static and stay outside event text and task controls.
Holiday decoration stays in backgrounds and framing. Buttons and editing
controls remain plain, with matching colors. Calendar decoration and content
keep their positions when edit mode starts.
Each holiday also has a repeating wallpaper, solid cream or blush panels, and
matching borders. Dark mode keeps the holiday pattern with darker panels.
The **Colors** palettes and the quiet Settings layout are unchanged.
Christmas offers two choices: **Snowflakes** and **Ornaments**.
Snowflakes pairs the evergreen design with faded snowflakes. Ornaments uses a
user-supplied background image, optimized for local loading, behind solid panels,
with a separate hanging-glass-ornament banner and champagne-gold trim.
No holiday image is loaded from an external service at runtime.
Your selection stays on that device until you change it; dates never switch
themes. Use **Use household default** to remove the holiday decoration.

Paired displays show an on-screen keyboard when a text field receives focus.
After 60 seconds without activity in Lists, they return to Calendar. Unfinished
item drafts remain available until the page is reloaded. Personal devices keep
their native keyboard and do not return automatically.

The host owner must set `FAMILY_HUB_INTEGRATION_KEY` before an adult connects
AnyList Grocery Lists in **Settings → Connections**, or saves Google OAuth credentials in
**Settings → Calendars → Account connections**.
Grocery sync uses an experimental unofficial protocol. Live account behavior
and meal labels remain unverified. See the
[AnyList setup and limits](docs/anylist.md) and the
[Google Calendar guide](docs/google-calendar.md).

## Add a display

The display computer only runs Chromium. It does not run the application.

Download `install-display.sh` and `install-display.sh.sha256` from a selected
[release with display assets](https://github.com/3d6564/family-hub/releases).
On the signed-in graphical account, verify and run the saved installer:

```sh
sha256sum -c install-display.sh.sha256
bash install-display.sh http://hub.home.example:3000/
```

Use the same address as `SITE_URL`. Read the saved script before running it.

The screen shows a code. On your phone, open **Settings**, then **Screens**, and enter the code. The screen does not need a keyboard. Run the installer again to update it. Leave the address off to keep the current one.

An unchanged running display is left running. Configuration changes restart the
browser without removing its profile or pairing. Labwc startup is configured
automatically. Known older kiosk startup entries are migrated. See the
[display automation guide](docs/display-automation.md) to use this installer
with Ansible or another host tool.

Use `--check` to preview changes and `--json` for structured automation results.
Every run checks for supported prior installs. The installed display version is
recorded separately from the application version.

## Change the Hub address / fix a kiosk

Use one permanent HTTPS address on your laptop, phone, and Pi. First confirm
the Pi can resolve it and trusts its certificate, and save a current backup.
Update Family Hub to a release with **Reconnect** under Screens before starting.

1. Set `SITE_URL` to the new address and redeploy with the same data volume.
2. On the Pi, as its desktop user (not with `sudo`), run your saved, verified
   installer from **Add a display**. Replace the example address:

   ```sh
   bash install-display.sh https://hub.home.example/
   ```

3. Open the new address on your laptop and sign in. In **Settings > Screens**,
   click **Reconnect** on the existing screen and enter the code shown on the Pi.

The command updates kiosk startup and restarts its browser without deleting its
profile. Reconnect keeps the screen's name and record; old access is replaced
only when the new page collects its connection. Do not revoke the old screen or
clear browser data first. If the code expires, use the new code shown on the Pi.
Changing `SITE_URL` alone does not update the kiosk address.

## Develop locally

Requirements: Node.js 22 and npm. See [Contributing](CONTRIBUTING.md#set-up-the-project)
for a Node.js 22 container and a loopback-only preview when these tools are
not installed on the host.

```sh
npm ci
npm run check
npm test
env -i PATH="$PATH" HOME="$HOME" DATABASE_PATH=:memory: PORT=3100 \
  SITE_URL=http://127.0.0.1:3100 npm start
```

Run the preview on a trusted development machine with inbound access to port
3100 blocked. Family Hub listens on all interfaces. Open
`http://127.0.0.1:3100`, choose **Start new**, and enter sample household and
adult details. Open the affected screen and record what you verified. Do not
restore a household backup or connect live integrations. The database starts
empty and is discarded when you stop the app with Ctrl+C.

Follow the [release approval rule](CONTRIBUTING.md#before-publishing-an-image)
before creating a version tag or starting the Release workflow.

Optional settings browser checks use an already installed Chromium binary, with
no added package. Set `FAMILY_HUB_TEST_BROWSER` to its executable path before
running `npm test`. These checks use sample API responses and a temporary browser
profile, never a live household. Without that variable, the browser test is
reported as skipped.

## Limits

- One household per deployment.
- Calendar feeds are read-only.
- The host owner deploys the image. Family Hub does not deploy a host.
