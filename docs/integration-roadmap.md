# Integration Roadmap

## Settings Structure

Keep one settings tab for each independently configured household concern:

- **Display**: header title, color palette, token-balance visibility, and scheduled dark mode.
- **Screens**: screen pairing, reconnect approval, access revocation, paired display resolutions, last-seen status, and dashboard previews.
  Adults can also save a dashboard layout for each paired display. Saved layouts
  override device-local preferences, remain attached to the screen on reconnect,
  and are delivered through the screen's authenticated connection. Displays can
  read only their own layout and cannot change saved layouts.
  Visual editing saves bounded grid positions and sizes with the layout; it
  requires no additional migration. The selected screen's reported viewport
  sets the editor width. Admin previews load the selected screen's saved layout,
  not the admin browser's local preferences, and reload after a save.
  Home is the landing dashboard; Calendar is a separate full-calendar page.
  Home editing uses the live widgets and Save/Cancel in the existing top header.
  Remote editing expands an inline workspace inside Screens. Cogs open anchored,
  non-modal settings popovers; eye switches toggle draft visibility. Normal
  viewing packs visible widgets upward without changing saved editing positions.
  Neither editor opens a modal or a new browser window. Home rows fill the
  reported viewport height below the header, with a 48 px minimum row height;
  saved grid rows and columns do not change with the screen size.
  Layout options use an anchored popup, not an extra header row. Home editing
  starts at the current viewing positions; saved grid coordinates change only
  after a move, resize, or reset. Widgets already hidden or unavailable stay off
  the canvas and can be managed from Layout options without shifting visible widgets.
  Changed screen metrics notify the household through the existing layout event.
  Screens refreshes dimensions in place, including open editor canvases, without
  replacing drafts. CSS viewport dimensions take priority over physical pixels;
  admin window resizing changes preview zoom, not the selected screen dimensions.
  Remote editing uses the actual Home renderer in a same-origin frame, not
  copies of widgets from the Settings page. Its adult-only editing connection
  keeps drafts inside the frame until the parent explicitly saves through the
  existing API. Readable move controls and settings popovers remain outside the
  scaled frame. The frame reports ready only after Home loads its asynchronous
  widgets, including token balances. Frame loading failures can be cancelled and
  retried.
- **Calendars**: saved private or public iCal feeds, Google calendars, account connections, and the week-start preference.
- **Routines**: household start times for Morning, Afternoon, and Bedtime.
- **Weather**: forecast visibility, location, units, day count, refresh interval, display choices, and one saved key per provider.
- **Household**: family members and their roles.
- **Account & data**: passwords, sign-out, backup download, installed version,
  and household restoration.
- **Connections**: outside-service connections such as AnyList. Link Meal Plan here.
  Manage calendar visibility and color under Calendars.

Weather refresh defaults to 30 minutes for new and existing households. Adults
can select 15 minutes, 30 minutes, 1 hour, or 3 hours in Settings > Weather.
The server refreshes expired weather when a dashboard request arrives. Active
displays request the dashboard about every 5 minutes. Faster intervals increase
provider API use; one refresh can make several requests. Provider failures keep
the last saved forecast visible.

Calendar sources are managed together under **Settings → Calendars**.
**Saved calendars** lists the calendars saved in Family Hub, with color,
visibility, and remove controls. **Account connections → Manage connection**
opens Google account settings separately from the saved calendars.
**Add calendar** offers a private or public iCal feed or Google Calendar.
Calendar add/edit opens on the page with Back and Cancel controls. Saved feed
URLs stay hidden; leaving the URL blank when editing keeps the saved address.
Removing a Google calendar does not disconnect the Google account or change
events at Google. Other services are managed under **Settings → Connections**.
An available integration shows its connection state, source of truth, selected
data, and enable controls. Keep planned integrations in this document, not as
cards in the working settings interface.

Settings use a navigation column on desktop and a wrapping tab list above the
page on phones. Labelled setting rows separate descriptions from controls on
wide screens and stack on narrow screens. Calendars and Routines remain
separate sections. Screen revocation is under Screens; Account & data groups
account controls, backups, installed version, and restoration separately.

Settings forms keep drafts through unrelated refreshes and use explicit saving.
Weather and calendar connection status is adult-only. Saved weather keys are
write-only through the settings API. Connection attempts are held in memory and
reset on restart; weather's last successful fetch time comes from its cache.

Address changes use the existing kiosk installer to update the saved URL.
An adult reconnects an existing screen using the code shown at the new address.
Reconnect approval keeps the old credential valid until the new browser claims its
session, then rotates the credential on the same screen record. Names and
reported screen details remain attached to that record. Expired or revoked
pairing attempts cannot create a replacement screen silently.

## Delivery Order

1. Keep iCal feeds as the default calendar connection. Add Google Calendar OAuth as an optional read-only connection so adults can display private calendars without public iCal URLs. Google remains the source of truth; Family Hub does not write events back. Encrypt OAuth refresh tokens at rest. Add Microsoft Outlook after the shared connector model supports OAuth tokens, account reconnection, sync errors, and selected calendars.
2. Add Todoist as the first task connector. Map one shared project or selected sections to display lists. Start with read-only display and completion sync. Keep rewards, child assignments, and routine periods in Family Hub until Todoist mapping proves they fit the household workflow.
3. Keep AnyList optional. Adults configure Grocery Lists and Meal Plan
   independently under one provider switch. Preserve selected lists and
   individual switches when paused. AnyList owns the data. Household members
   and paired displays can add and check items on selected lists. Only adults
   can delete completed items. Grocery sync remains experimental. Disconnecting
   groceries leaves meals intact. A shared Todoist connector remains deferred.
4. Link Meal Plan to one saved iCal source using the
   [official AnyList subscription](https://help.anylist.com/articles/meal-plan-icalendar-other-apps/).
   Keep the URL in the calendar source and out of the grocery protocol.
   Show read-only meals in Calendar and an optional per-screen Home widget.
   Calendar visibility is independent of meal sync. Require confirmation to
   delete the linked calendar. Keep other calendars and list providers usable
   without AnyList. Live meal labels remain unverified. See
   [AnyList setup and limits](anylist.md).
5. Consider photos, traffic, smart-home status, and school feeds only as independent display widgets. Each must be separately enabled, so one failed provider cannot hide the calendar or tasks.

## Connector Requirements

- Store the provider, connection state, sync direction, selected resources, last successful sync, and last safe error.
- Encrypt OAuth refresh tokens at rest before adding OAuth connections. Do not put tokens or provider secrets in the wall-display API response.
- Make a source of truth explicit for every connected data type. Do not silently overwrite records from another service.
- Support disable, reconnect, and disconnect. Disabling hides the feature but retains its connection settings. Disconnecting removes credentials and stops sync.
- Poll or accept provider webhooks on the server. The wall display reads only normalized household data.

## Product Comparison Notes

Skylight groups calendar sync, tasks, lists, meal planning, and weather in one family display. It supports many calendar sources and treats chores, routines, rewards, and lists as separate features. This supports Family Hub's split settings tabs and independent feature switches.

DAKboard comparison was deferred because its public feature page was unavailable during this research. Review its current documentation before selecting any display-widget scope.

Sources consulted on 2026-10-03:

- Skylight Calendar: https://www.skylightframe.com/calendar
- Google Calendar API overview: https://developers.google.com/calendar/api/guides/overview
- Todoist developer entry point: https://developer.todoist.com/
