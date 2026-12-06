# AI Purchase Requisition (zmm_service_pr)

SAPUI5 freestyle app that turns a supplier quotation PDF into an SAP purchase
requisition. The user picks the supplier and the order and uploads the PDF. The AI
reads it **asynchronously** in the backend; the user follows the request in "My
requests" and, once it is ready, reviews the data and creates the requisition.

- **App id / namespace:** `zmmaipr`
- **Main service:** `ZMM_AI_PR_SRV` (OData V2) - `SupplierSet`, `AIPrSet`
- **Upload service:** `ZBC_TOOLS_SRV/FileSet` (existing CREATE_STREAM, as in `zmm_pim`)
- **UI5:** `minUI5Version` 1.71.53 - no controls or APIs newer than that
- **Languages:** Hebrew (default, RTL) and English
- **Hosting:** SAP BTP Cloud Foundry, HTML5 repository + managed approuter (`GW` destination)

Configuration, deployment and styling follow `ZSD_WHERE_IS_MY_ORDER`.

## Structure

Two pages (`sap.m.App` + router):

| route | pattern | page |
| --- | --- | --- |
| `list` | `` | My requests - `AIPrSet`, status tabs, polling (default page) |
| `newRequest` | `new` | supplier + order, then the PDF upload |
| `review` | `request/{guid}` | an `S` request: extracted data, items, create |

```
webapp/
  Component.js                    device, app and requests models, error handler, router
  manifest.json                   data sources: mainService (ZMM_AI_PR_SRV), uploadService (ZBC_TOOLS_SRV); routing
  index.html                      standalone start, Hebrew by default
  css/style.css                   red band, white sections, list, drop zone - no control internals

  model/
    backend.js                    mock switches - what the backend can do today
    integration.js                upload (real or mock), request detail (mock), PR creation (mock), list + supplier mocks
    models.js                     device model, requests model, the state of one request (getInitialState)
    formatter.js                  file size, Edm.Time

  controller/
    BaseController.js             models, i18n, dialog loading
    ErrorHandler.js               OData failures -> business message (AIPrSet failures are handled in place)
    App.controller.js
    RequestList.controller.js     AIPrSet read, sort, counters, filter, polling
    Main.controller.js            one request - new upload or review

  view/
    App.view.xml                  the sap.m.App the router fills
    RequestList.view.xml          My requests
    Main.view.xml                 one request: band, sections, footer (Reset in new, Create in review)
    Main/Hero                     red band: back, title, state, step rail
    Main/GeneralInfo              section 1 - supplier, order, ZNB1, item category 0, delivery date
    Main/QuotationUpload          section 2 - drop zone / file card, processing indicator
    Main/ExtractedInfo            section 3 - quotation data, supplier mismatch warning
    Main/Items                    section 4 - items table, totals, total difference warning
    Main/SupplierValueHelp        TableSelectDialog on SupplierSet
    Main/PdfPreview               PDF preview dialog

  i18n/                           i18n.properties (English), i18n_he + i18n_iw (Hebrew)
  mockdata/                       SupplierSet.json, AIPrSet.json, aiResponse.json (= JsonData)
  localService/metadata.xml       ZMM_AI_PR_SRV, written from the spec
```

## My requests (AIPrSet)

`GET AIPrSet?$top=100`, read into the `requests` JSON model (never by refreshing the
OData model), sorted newest first by `Erdat` + `Erzet`.

| Status | Hebrew | English | state | action |
| --- | --- | --- | --- | --- |
| `W` | בפענוח AI | AI Processing | Warning | "Review and Create" disabled |
| `S` | ממתין ליצירת דרישה | Ready to Create | Information | "Review and Create" -> `request/{guid}` |
| `E` | שגיאה בפענוח | Processing Error | Error | `Message` in the row + "Show Error" |
| `C` | דרישה נוצרה | PR Created | Success | `Banfn` |

Polling (`RequestList.controller`):

- reads right away whenever the list is shown - also after an upload;
- then every 10 s, but only while at least one row is `W`; stops by itself otherwise;
- one read at a time - a new one never starts while one is running;
- stops when the list is left or the controller is destroyed;
- background reads show no busy indicator; a failed read keeps the rows and shows a
  warning strip. AIPrSet failures never open the global error dialog.

## Review (AIPrSet('GUID'))

Opening an `S` request reads `AIPrSet('<Guid>')` (switch `AIPR_DETAIL`, on). `JsonData`
holds the AI (Gemini) response as a string:

- it is parsed with `JSON.parse` into the view model `ai` - the untouched original;
- a second parse feeds the editable `app` model (sections 3 and 4), so edits never
  touch the original.

Display only: original file, quotation number and date, extracted supplier, currency,
original net amount, AI warnings. Mandatory inputs: supplier (SupplierSet value help,
pre-filled from `Lifnr`), order (pre-filled from `Aufnr`), required delivery date.

Items come from `JsonData.items`. Field names are read tolerantly, first match wins:

| item field | JSON keys |
| --- | --- |
| supplier part no. (IDNLF) | `supplier_part_number`, `part_number`, `catalog_number`, `item_code` |
| description | `description`, `name` |
| quantity | `quantity`, `qty` |
| unit | `unit`, `uom` |
| unit price | `unit_price`, `price` |
| optional | `optional`, `is_optional`, `optional_item` (true / "X" / "Y" ...) |

- The checkbox puts a line into the requisition: mandatory lines start checked,
  optional ones unchecked. Zero-price lines are kept and can be unchecked.
- A missing quantity or price stays empty (never 0); its line total stays empty.
- Totals, the difference warning against the original net amount, validation and
  the create payload use checked lines only.
- Rows are added with "Add item" and removed with the row delete button.

The list stops polling while the review is open and reads AIPrSet again on return;
the review data is read once on entry and never replaced by a background refresh.

## Split review (PdfData)

The review page is split with `sap.ui.layout.Splitter`: the original PDF (45%) and
the requisition (55%), both resizable, each scrolling on its own. On phones the two
panes become the tabs "Original PDF" and "Purchase Requisition".

- The form exists once (`formGrid`); `Main.controller._placeForm` moves it between
  the new-request page, the right Splitter pane and the phone tab.
- `PdfData` (Edm.Binary) comes with `AIPrSet('GUID')` as Base64. It is decoded with
  `atob` into a `Uint8Array`, wrapped in a `Blob` (`application/pdf`) and shown from
  `URL.createObjectURL` in `sap.m.PDFViewer`. No `$value`, no second request.
- The blob URL is revoked when another request is opened or the list is shown again.
- `isTrustedSource` is set only where the viewer has it. If the UI5 URL validation
  rejects the blob URL, `blob` is added to the allowed URLs (URLListValidator from
  1.85, URLWhitelist on 1.71) - validation stays on.
- Empty `PdfData`: "Original PDF is not available yet" with "Retry PDF", which reads
  `AIPrSet('GUID')?$select=Guid,PdfData` and replaces only the PDF.

## Create purchase requisition (PUT AIPrSet('GUID'))

`AIPRSET_UPDATE_ENTITY` calls `ZMM_AI_PR_CREATE` / `BAPI_PR_CREATE`. Purchasing defaults
(BSART, WERKS, EKGRP, MATKL, SAKTO, PSTYP, KNTTP, DISPO) come from `ZMM_AI_PR_DEAFUL`
per SAP user - the app neither shows nor sends them.

- Sent through a dedicated `v2.ODataModel` on the same service URL with
  `useBatch: false` and `defaultUpdateMethod: Put` - the main model is unchanged.
  Path from `createKey("AIPrSet", { Guid })` after `metadataLoaded()`.
- Payload: `Guid` (Edm.Binary, Base64), `Lifnr`, `Aufnr`, `JsonData` = `JSON.stringify` of
  the approved structure: `quotation_number`, `proforma_invoice_number` (from the
  untouched extraction, full length), `quotation_date`, `currency`, `delivery_date`
  (yyyy-MM-dd as picked), `items[]` with `line`, `supplier_part_number`, `description`,
  `quantity`, `unit`, `unit_price` - selected lines only, current edited values.
- Validation first (status S, no Banfn, supplier, order, delivery date not in the past,
  currency, at least one selected line, description, quantity > 0, unit, price >= 0,
  finite numbers); invalid selected rows are highlighted. A confirmation shows supplier,
  order, date, item count, total and any difference to the document net amount.
- One request at a time (`_bCreating`), page busy, editing locked, never retried
  automatically. After success (204 is fine) the app reads
  `AIPrSet('GUID')?$select=Guid,Status,Banfn,Message`; C + Banfn -> success dialog with
  "Back to Requests", the request becomes read only.
- Errors: `error.message.value`, all `innererror.errordetails` and the `sap-message`
  header are shown. 4xx = rejected before commit, edit and retry. Timeout / 5xx /
  lost connection = unclear -> the status is read first; if that read fails, "Create"
  stays locked and "Check Status" appears. Success without Banfn -> locked with an
  instruction to verify in SAP. User edits are never cleared.
- The delivery date is one header date (tomorrow by default); there is no per-line date.
- After success the read-back includes `JsonData` (not `PdfData`): for Status C it holds
  the actual EBAN items, which replace the edited items. The backend `Message` is shown;
  if it reports a failed PDF attachment (GOS) the result is a warning, never a failure,
  and nothing is resent.

### Status C (created)

`JsonData.items` are the real requisition items from EBAN - shown alone, never merged
with or refilled from the AI items, even when empty. `line` is the SAP item number;
`currency`, `delivery_date` and `tracking_number` are shown per item, prices in the item's
currency. `pr_total` is the actual total, `total_net` the original quotation total. With
more than one currency and no `pr_total`, no combined total is calculated. The whole
form is read only and "Create" is hidden.

## Process states

`/state` in the `app` model:

| state | meaning |
| --- | --- |
| `INITIAL` | nothing uploaded |
| `FILE_SELECTED` | a PDF is chosen (new) |
| `PROCESSING` | the upload is running - the screen is locked |
| `ANALYZED` | extraction done, mandatory data still missing |
| `FAILED` | extraction failed - items can still be entered manually |
| `READY` | supplier, order and all items complete |
| `CREATED` | requisition created - the screen is read only until Reset |

`ANALYZED`/`FAILED` and `READY` switch automatically as mandatory data is filled in
or removed (`Main.controller._refreshState`).

## Mock mode

`webapp/model/backend.js`:

| switch | default | true | false |
| --- | --- | --- | --- |
| `SUPPLIER_SET` | `true` | `GET SupplierSet?search=...&$top=100` on ZMM_AI_PR_SRV | search in `mockdata/SupplierSet.json` |
| `UPLOAD_SERVICE` | `true` | `POST ZBC_TOOLS_SRV/FileSet` | simulated, fake document id |
| `AIPR_SET` | `true` | `GET AIPrSet?$top=100` | `mockdata/AIPrSet.json` |
| `AIPR_DETAIL` | `true` | `GET AIPrSet('<Guid>')` | list row + `aiResponse.json` as `JsonData` |

The switches are independent. **Purchase requisition creation** has no backend
endpoint is real: see "Create purchase requisition" below.

## Supplier value help

- Server side search through the `search` custom query option (`io_tech_request_context->get_search_string( )`),
  matching supplier number, name and tax number.
- From 2 characters, 400 ms after the last key stroke (Enter searches immediately),
  at most 100 rows. A newer search aborts the older request.
- `Lifnr` is kept as a string exactly as the service sends it, so leading zeros stay.
- The input shows the supplier name; the number is stored separately in `/header/lifnr`.

## Upload

Supplier and order are mandatory first - until both are filled in, the drop zone and
the browse button are locked. As soon as a PDF is chosen (drop or browse) it is
uploaded. On success the toast "הקובץ הועבר בהצלחה לפענוח AI" appears and the user is
back on the list, which reads AIPrSet at once and polls the new `W` request. The app
never waits for the AI, so the next quotation can be uploaded right away. On failure,
choosing the file again retries. It uses the same call as `zmm_pim`:

```
POST sap/opu/odata/sap/ZBC_TOOLS_SRV/FileSet
slug: <encodeURI(file name)>@@AI_PR@@<Lifnr>@@<encodeURI(Aufnr)>
ob:   AI_PR
X-CSRF-Token: <fetched from the service root>
Content-Type: application/pdf
```

The response's `d.ID` is kept as the document id. Segments 3 and 4 (supplier, order)
are new: CREATE_STREAM has to store them on the AIPrSet request.

## Create payload (proposal)

`Main.controller._buildPayload` builds what the creation endpoint will receive. The
field names follow EBAN and need to be agreed with the ABAP side:

```
Guid, Lifnr, Aufnr, Bsart (ZNB1), Lfdat, DocumentId, FileName,
QuotationNumber, QuotationDate, SupplierNameExtracted, Waers, TotalNet,
Items[] (checked lines only): Bnfpo (00010...), Pstyp (0), Idnlf, Txz01 (max 40), Menge, Meins, Preis, Netwr, Waers, Lfdat
```

The mock logs it to the browser console (`sap-ui-debug` / log level info).

## Run

```
npm install
npm start          # Hebrew
npm run start-en   # English
```

The local proxy forwards `/sap` to the Gateway (`ui5.yaml`, destination `GW`, client 100).
To work without a Gateway connection, set `SUPPLIER_SET`, `UPLOAD_SERVICE` and
`AIPR_SET` to `false`.

## Deploy (BTP Cloud Foundry)

```
cf login
npm run deploy     # mbt build + cf deploy
```

`mta.yaml`, `xs-app.json`, `xs-security.json` and `ui5-deploy.yaml` match
`ZSD_WHERE_IS_MY_ORDER`: HTML5 repo, XSUAA, and a `GW` destination for `/sap`.

## Open points

- CREATE_STREAM: read supplier and order from slug segments 3 and 4.
- `PdfData` on AIPrSet (Edm.Binary) - not in the published metadata yet.
- No AUFNR lookup yet - the order is free text, 12 characters.
