# AnyList connection

Family Hub has its own small client for AnyList's unofficial list protocol. It
does not require Home Assistant or another service. Treat this connection as
experimental until it has been tested with your account. Automated tests use
synthetic data, not an AnyList account.

## Host setup

Set `FAMILY_HUB_INTEGRATION_KEY` to a random 32-byte value encoded as 64 hexadecimal
characters. For example, run `openssl rand -hex 32` locally and save the result in
the host's private environment configuration. Do not paste the key into an issue,
source file, or chat. The supplied Compose configuration passes this variable to
the application. The connection stays unavailable when the key is missing or
invalid; other Family Hub features keep working.

Use HTTPS before entering an AnyList password. The password goes through Family
Hub's server to AnyList for sign-in. Family Hub does not save the password. It
encrypts the resulting client identifier and access/refresh tokens with
AES-256-GCM, with the household ID included in the authenticated data. Credentials
are never returned through browser or paired-display APIs.

Keep the encryption key separate from the database, and retain it securely for
recovery. Database backups contain encrypted AnyList tokens and private cached
list items, but do not contain the key. Restoring a backup on another host needs
the same key, or an adult must reconnect AnyList. Changing the key does not
automatically re-encrypt existing tokens. Disconnect removes the connection and
cache from the current database, not from older backups, and does not claim to
revoke provider-side tokens.

## Connect and use

1. Sign in as an adult. Open **Settings → Connections → AnyList**.
2. Enter the AnyList account email and password, then select **Connect / reconnect**.
3. Choose shared lists, select **Enable shared lists**, and save.
4. Open **Lists** from the main navigation.

AnyList is the source of truth. Adults and paired displays can add items and
check or uncheck them. Signed-in household members can also use these shared
actions. Only adults can manage the connection or delete completed items.
Unauthenticated visitors cannot read or change the list. Display revocation and
the usual origin and request-verification checks still apply.

The add-item field suggests common grocery and household names plus names from
all enabled selected lists. Choosing one fills the field; select **Add item** to
send it. The packaged catalog includes product variants and aliases. The
browser matches typed text locally and does not send it to an outside catalog.

### Local suggestion catalog

The catalog at `public/list-item-catalog.json` combines selected generic food
names from the [USDA FoodData Central Foundation Foods release of October 29,
2026](https://fdc.nal.usda.gov/download-datasets) (CC0), selected labels and
synonyms from [FoodOn's synonym file](https://github.com/FoodOntology/foodon/blob/master/foodon-synonyms.tsv)
(CC BY 4.0), and manually curated brand and household entries.

Selected names from the [Open Food Facts most-scanned products list](https://world.openfoodfacts.org/)
help inform food coverage. Scan activity is a popularity signal, not a sales
ranking. The catalog does not display scan counts or claim a sales order.
Open Food Facts data is available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Attribute that source and follow its share-alike terms when reusing or
redistributing database contents. FoodOn terms are available under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); retain attribution
to FoodOn when reusing or redistributing them.

Adding an item already present leaves an active item unchanged, or unchecks the
matching completed item. It does not create another entry. Item matching for this
reuse ignores letter case; changes and deletion use item IDs. Family Hub does
not expose list creation, recipes, meal planning, or item renaming.

Anyone who can check an item can add a note when creating it or select
**Add note** or **Edit note** beside an existing item. To clear the note,
empty the field and select **Save note**. Notes can contain up to 10,000
characters. Reusing an item preserves its note. If the proposed note differs,
edit the existing item separately.

Family Hub reads the list back after writing a note. If confirmation fails,
the form keeps the draft. Refresh before retrying to check whether AnyList
applied the change. The shared cache shows the provider's version when it
differs from the draft. If an item disappears while its list
remains shared, copy the draft from the editor before choosing **Discard draft**.
If another device changes the note, refresh and compare the latest version
with your draft. Select **Keep my draft for saving** to continue editing,
then **Save note** to replace the reviewed version. **Cancel** drops your draft.
Save and Cancel return keyboard focus to the item's note button.

If the connection drops during an add, Family Hub keeps the item and
operation IDs privately. Wait five seconds before retrying. Family Hub checks
AnyList first. If the item is still missing, the same draft reuses both IDs.
A changed or cleared note uses the same item ID with a new operation ID.
Family Hub never automatically resends an uncertain write.

A refresh that confirms a previously submitted draft closes the editor.
Family Hub serializes local writes. A note-changing PATCH must include
`previousNotes` with the value seen by the editor, including an empty string
when the item had no note.
It sends the original and updated values and checks the result afterward.
The pinned protocol does not guarantee an atomic conditional update. A change
made directly in AnyList between the read and write can still be overwritten.

Displayed quantities keep their units, such as **2 kg Rice**.

Up to three selected lists appear together at wide desktop sizes. Phones,
narrower screens, and selections of more than three lists use tabs. Each list
has its own add form and unfinished draft. Paired displays show an on-screen
keyboard for text fields, excluding passwords. They return from Lists to
Calendar after 60 seconds without typing, pointer, touch, or scrolling activity.
The return waits for active saves and keeps drafts until the page is reloaded.

The Lists view checks for updates about once a minute while open. The server
shares a one-minute refresh window across readers. **Refresh** can check sooner,
but not more than once every five seconds. Writes fetch current provider data
first and are serialized within this Family Hub process. A successful add stays
in the saved list until a later provider read confirms it; the list is marked
stale while that confirmation is pending. Writes are not queued for offline
delivery. Provider failures keep the last selected-list cache visible with a
warning, without blocking calendars, weather, routines, or chores.

**Disable** hides shared lists and stops automatic fetching, while retaining
settings and tokens. You can change selected lists while disabled without
contacting AnyList. Removed lists lose their cached items and fetch times;
retained lists keep theirs.

**Refresh available lists** is an explicit adult request
that can still contact AnyList while disabled. **Reconnect** replaces the saved
account and clears selected lists after sign-in succeeds; select and enable
lists again. **Disconnect AnyList** removes saved connection data and stops sync.

## Limits and maintenance

- This is not an official AnyList API or OAuth connection. Provider changes can
  break authentication or list updates. Account subscription and sign-in-method
  requirements have not been verified with a live account.
- The observed `/data/user-data/get` response can contain other lists, recipes,
  and meal plans. The server receives that response in memory. Its fixed local
  schema decodes only shopping-list fields. Only list IDs/names are retained for
  adult selection; only selected lists' items are cached or sent to displays.
- Requests use a fixed HTTPS origin, reject redirects, time out after 15 seconds,
  and accept at most 8 MiB per response. Larger accounts can exceed this limit.
- Protocol field numbers and operations were checked against
  [the upstream client](https://github.com/kevdliu/anylist/tree/d69278a6a7ec04750dadfdf9c6f8b1b157b3a7e8).
  Family Hub does not install the `anylist` package or copy the GPL Home Assistant
  bridge. It uses Node.js built-ins and a pinned current `protobufjs` dependency.
- A rejected access token triggers one refresh and retry. Other uncertain writes
  are not automatically retried. If a save fails, wait five seconds and refresh
  before trying again; the provider may already have applied the change.
- Adult deletion checks the latest fetched completion state. AnyList does not
  provide a verified conditional-delete operation in the reviewed client. A
  concurrent change from another device can race with deletion. Do not treat
  this as an atomic cross-device guarantee.
- Connection attempts and safe error state are held in memory and reset on
  restart. Selected lists and their last successful fetch times survive restarts.
