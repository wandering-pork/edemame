# Getting Started with Clients

Clients is where you manage every applicant/client profile and see their case history at a glance.

## Adding a client

1. From the sidebar, open **Clients** and click **Add Client**.
2. Fill in name, phone, email, address, passport number, expiry, and nationality — or use
   **Scan Passport** to skip the typing.
3. Save to add the client to your list. Only the name is required, but an email, date of birth or
   passport expiry that can't be right (for example an email with no @, or a birth date in the
   future) shows a message under the field and has to be fixed or cleared before saving.

### Scan Passport (AI OCR)

In the Add/Edit Client form, click **Scan Passport** to open the scanner. Drag-and-drop or upload
a photo of the passport's data page; Gemini Vision reads it and pre-fills first name, last name,
date of birth, nationality, passport number, expiry date, and gender. Review the extracted fields
before saving — you can correct anything the scan got wrong, or click **Continue with Manual
Entry** if the scan fails. Each person can scan up to 20 passports an hour and 100 a day; if you
reach that limit, the scanner says how long to wait, and you can still type the details in by hand.

## Searching and browsing the list

Use the search box above the table to filter clients by name. The table shows each client's
contact details, active case, and date of birth. Edamame doesn't check visa status with VEVO yet,
so the list doesn't show a VEVO or visa-verified badge.

## Case history

Click a client's row to expand it and see **Case History** — every case linked to that client,
with its current progress. Click a case to open it. The **Active case** in the client's row is also
a link straight to that case; it shows a dash when all the client's cases are closed. Click **Visa Check** on a client's row to jump straight to the Visa
Advisor pre-filled for that client, or **Edit** to update their profile.

## Visa expiries

The **Visa expiries** tab lists the visa each client holds now, soonest to expire first, for the
**Next 3 months**, **Next 12 months** or **All**. Visas that have already expired stay in the list.

A visa lands here when you record a case as granted. For a client who came to you with a visa, click
**Add a visa**. Use **Edit** or **Remove** to correct one. If a client has more than one recorded,
only the most recently granted shows.

**Open next case** starts a new case with that client chosen. If they already have an open case, you
see a link to it instead. Reminders come 6 months and 2 months before a visa expires, then in the
last two weeks, as notifications and on the Dashboard's Needs Attention list in the last 14 days.

## Importing clients (CSV)

Click **Import** to bulk-add clients from a CSV file instead of entering them one by one.
Dates can be DD/MM/YYYY (day first) or YYYY-MM-DD. If an email or date in the file can't be right, the
client is still imported with that value left blank, and the last step lists what to fix by hand.
