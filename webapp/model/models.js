sap.ui.define([
    "sap/ui/model/json/JSONModel",
    "sap/ui/Device",
    "./backend"
], function (JSONModel, Device, backend) {
    "use strict";

    /**
     * @param {Date} oDate a date
     * @returns {string} yyyy-MM-dd in local time - no timezone shift
     */
    function isoDate(oDate) {
        return oDate.getFullYear() + "-" + ("0" + (oDate.getMonth() + 1)).slice(-2)
            + "-" + ("0" + oDate.getDate()).slice(-2);
    }

    return {

        /**
         * Read only view of sap.ui.Device, bound as "device>" in the views.
         * @returns {sap.ui.model.json.JSONModel} the device model
         */
        createDeviceModel: function () {
            var oModel = new JSONModel(Device);
            oModel.setDefaultBindingMode("OneWay");
            return oModel;
        },

        /**
         * Client side application state, bound as "app>" in the views.
         * @returns {sap.ui.model.json.JSONModel} the application model
         */
        createAppModel: function () {
            var oModel = new JSONModel(this.getInitialState());
            oModel.setDefaultBindingMode("TwoWay");
            return oModel;
        },

        /**
         * The request list, bound as "requests>". Rows are AIPrSet entities.
         * @returns {sap.ui.model.json.JSONModel} the request list model
         */
        createRequestsModel: function () {
            return new JSONModel({
                items: [],
                // status summary - the counters on the status filter tabs
                counts: {
                    all: 0,
                    W: 0,
                    S: 0,
                    E: 0,
                    C: 0
                },
                // "all" or one of the status codes
                filter: "all",
                busy: false,
                // time of the last successful read
                lastRefresh: null,
                // the last read failed - the rows shown are from the read before
                refreshFailed: false
            });
        },

        /**
         * A fresh application state. Used at start-up and by "Reset".
         *
         * Every slot is declared up front, empty: expression bindings in the views are
         * evaluated while the view is being built, before any controller has run.
         *
         * state is one of
         *   INITIAL        nothing uploaded yet
         *   FILE_SELECTED  a PDF is chosen, not analyzed yet
         *   PROCESSING     upload + AI extraction running
         *   ANALYZED       extraction done, but mandatory data is still missing
         *   FAILED         extraction failed - items can still be entered manually
         *   READY          everything mandatory is filled in
         *   CREATED        the purchase requisition exists - the screen is read only
         * @returns {object} the initial state
         */
        getInitialState: function () {
            return {
                // "new" - supplier, order and upload; "review" - an analyzed request from AIPrSet
                mode: "new",
                // AIPrSet key of the request under review (hex)
                requestGuid: "",
                // AIPrSet Status and Banfn as the server last reported them
                requestStatus: "",
                banfn: "",
                // creation request running - nothing may be edited or sent again
                creating: false,
                // creation outcome unknown or inconsistent - no new attempt until checked
                creationBlocked: false,
                needsStatusCheck: false,
                creationNotice: "",
                // Status C: the backend Message (e.g. PDF attachment) and its kind
                resultMessage: "",
                attachmentFailed: false,
                // Status C: items in more than one currency - no combined total
                mixedCurrency: false,
                state: "INITIAL",
                // derived from state by Main.controller._setState
                editable: true,
                showResults: false,
                // outcome of the last analysis: "", SUCCESS or FAILED -
                // what READY falls back to when mandatory data is removed again
                analysisStatus: "",
                // mandatory fields are only flagged after the first create attempt
                showErrors: false,
                busy: false,
                today: new Date(),
                // for "not in the past" checks in expression bindings (string compare)
                todayIso: isoDate(new Date()),
                backend: backend,

                // section 1 - general information
                header: {
                    // kept as delivered by SupplierSet - leading zeros included
                    lifnr: "",
                    supplierName: "",
                    supplierTaxNumber: "",
                    aufnr: "",
                    documentType: "ZNB1",
                    itemCategory: "0",
                    deliveryDate: ""
                },

                // section 2 - the quotation PDF (the File object itself lives in the controller)
                file: {
                    selected: false,
                    name: "",
                    size: 0,
                    url: "",
                    documentId: ""
                },

                // review - the original PDF from PdfData, as a blob URL
                pdf: {
                    url: "",
                    loading: false
                },
                // the PDF pane of the review is hidden until the user opens it
                showPdf: false,

                // section 3 - extracted quotation information
                extraction: {
                    quotationNumber: "",
                    quotationDate: "",
                    currency: "",
                    supplierName: "",
                    totalNet: null,
                    proformaNumber: "",
                    prTotal: null
                },
                aiWarnings: [],
                aiError: "",
                // reason of the last failed upload, shown in the upload section
                uploadError: "",
                supplierMismatch: false,
                // the document gave no currency - the user has to enter it
                currencyMissing: false,

                // section 4 - items
                items: [],
                itemCount: 0,
                // items in the requisition (checkbox on)
                selectedCount: 0,
                hasSelection: false,
                totals: {
                    net: 0,
                    difference: 0,
                    differs: false
                },

                // section 5 - result
                requisitionNumber: "",

                // supplier value help
                supplierVH: {
                    query: "",
                    busy: false,
                    items: []
                }
            };
        }

    };
});
