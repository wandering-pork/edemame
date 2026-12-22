# Document Checklist & the Document Checklist Generator

The **Document Checklist** tab (open it from the tab row, or **Open Document Checklist** on the Overview — this is the renamed and
upgraded version of the old "Documents" tab) tracks every document a case needs, grouped into
collapsible categories such as "482 — Sponsor & Nomination Documents" or "820/801 — Relationship
Evidence: Financial Aspects".

A case doesn't get a checklist until you create one. Until then the **Document Checklist** tab says
**No checklist is generated yet**, with a **Generate** button, and the Overview's checklist ring says
**No checklist yet**, with **Generate checklist**. If the case is at **Ready to lodge**, a small amber
note, "Ready to lodge without a checklist", also shows in both places. It's only a heads-up — it doesn't change the case's At Risk status — because you may be
keeping your checklist somewhere else.

## Generating a checklist

Click **Generate** in the middle of the **Document Checklist** tab, or **Generate checklist** on the
Overview's checklist ring, to open the **Document Checklist Generator**:

1. **Select categories** — pick one or more document categories relevant to the case (categories
   are the per-visa-subclass subsections of the system default checklist, e.g. "186 — Applicant:
   Skills & Work Experience"). Click **Next**.
2. **Review & edit** — the generator merges the system default checklist for your selected
   categories with any steps from the case's work plan (your firm's customisation on top of the
   system default), skipping duplicates. Each generated item arrives with a **Document Type**
   already suggested from your firm's list (see
   [Configuration & Document Types](../configuration/getting-started.md)); change any that were
   guessed wrong using the picker on the item's row. Here you can also:
   - **Rename** a category or an item — click its name, type, and press Enter (Esc undoes).
   - **Add item** at the bottom of a category, with a document name and type. Click the **✕**
     beside the new row to cancel it.
   - **Add category** after the last category. A new category stays once you add an item to it.
   - **Delete** an item, or a whole category (you'll be asked to confirm when it has items).
3. Click **Generate checklist** — the items are added to the Document Checklist tab, each category
   rendered as its own collapsible section.

Tip: if a document type you expected is missing, mention the exact document type in your work plan
and Edamame will consider it when generating the checklist.

## Changing a checklist later: Edit

Click **Edit** at the top right of the **Checklist** tab. Category and item names become editable,
each category has **Add item** at its bottom, **Add category** follows the last category, and you can
delete an item or a whole category. Click **Save changes** to keep your edits, or **Cancel** to
discard them.

If a visa type has no default checklist, the tab offers **Create your own** instead of **Generate**,
which opens the same editor on an empty checklist.

## Re-generating a checklist

Once a case has a checklist, the **Generate** button at the top right becomes **Re-generate** (for
visa types that have a default checklist). It
goes through the same steps as Generate, but at the end it **replaces the whole checklist** — links,
statuses and your edits included. Edamame asks you to confirm ("This replaces the whole checklist,
including linked files and statuses.") before anything is replaced.

## Document Type on a checklist item

Each item shows its Document Type as a short code badge next to its name, with a picker on the row
for changing it. You can change it at any time, including on items the generator created. Changing
it immediately re-checks whether a Case File should link to that item.

Leaving an item without a Document Type is allowed — it just means the item can only ever be linked
by hand.

## Linking a file to a checklist item

There are three ways a file ends up on a checklist item. A linked file's name shows in blue under the
item; click it to open the file. PDFs and photos open in a new browser tab, and Word files download.

### Auto-link

If a Case File's Document Type matches a checklist item's Document Type, and that type has
**Auto-link** ticked in Configuration → Document Types, the file links itself and the item flips to
**Linked**. If several files share the same type, the **most recently uploaded** one wins.

Auto-link is a check that runs when you open the Document Checklist tab — plus whenever you press
**Refresh** at the top of the tab, and immediately after you change a single item's Document Type.
It never touches items marked **Verified** or **Waived**, and it leaves a file you linked yourself
(by dragging it on, or with **Search for a match**) alone, whatever that file's Document Type is. A
link is only released when its file has been deleted.

### Unlinking a file

Use **×** next to a linked file to unlink it (the file itself stays in Case Files). Edamame
remembers that you unlinked it by hand, so auto-link will **not** link a file to that item again on
its own — not when you open the tab, and not when a new file is uploaded. You can still link a file
yourself at any time:

- Drag a file onto the item (below), or
- Click **Search for a match**, which appears on an item you unlinked by hand and that has a
  Document Type. It links the most recently uploaded Case File with that type, or tells you if
  there isn't one.

To hand an item back to auto-link, press **Refresh** at the top of the tab. Refresh checks Case Files
again and links matching files, **including items you unlinked earlier**. It also tidies up any item
marked **Linked** that no longer has a file attached, setting it back to **Pending** (or linking a
matching file if there is one). **Verified** and **Waived** items are never changed. So if you
unlinked a wrong file on purpose, put it right first — change that file's Document Type in Case
files, or drag the correct file onto the item — and then press Refresh. A file you linked yourself
is kept, and a file whose type no longer matches is not linked back. Re-generating the checklist
also starts every item fresh.

### Dragging files onto checklist items

Click **Case Files** at the top of the Checklist tab to show the case's files in a panel beside the
checklist. Drag the file you want onto the checklist item you want to link it to — items with no
file show the hint *"Drag a file from Case Files to link it here"*. Dropping the file sets it as the
item's linked file and sets the status to **Linked**. The panel includes the upload
dropzone, so you can add a file and link it in one pass. Click the button again to hide it.

Use the **×** next to a linked file to unlink it (the file itself stays in Case Files), or click the
file name to preview it.

## Status values

Each checklist item has a status dropdown: **Pending**, **Linked** (a file has been attached),
**Verified** (reviewed and confirmed by the agent), or **Waived** (not required for this
applicant's circumstances). Verified and Waived are treated as human decisions — auto-link will
never change an item in either state.
