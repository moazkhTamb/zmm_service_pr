sap.ui.define([
    "./BaseController",
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/base/strings/formatMessage",
    "sap/base/security/encodeXML",
    "sap/ui/core/format/NumberFormat",
    "sap/ui/model/json/JSONModel",
    "sap/ui/Device",
    "sap/ui/model/odata/v2/ODataModel",
    "sap/ui/model/odata/UpdateMethod",
    // loaded for the views - they bind amounts with type 'sap.ui.model.type.Float'
    "sap/ui/model/type/Float",
    "../model/models",
    "../model/formatter",
    "../model/backend",
    "../model/integration"
], function (BaseController, MessageBox, MessageToast, formatMessage, encodeXML, NumberFormat, JSONModel, Device, ODataModel, UpdateMethod, Float,
    models, formatter, backend, integration) {
    "use strict";

    var SUPPLIER_MIN_CHARS = 2;
    var SUPPLIER_DEBOUNCE_MS = 400;
    var SUPPLIER_MAX_RESULTS = 100;

    // states in which sections 3 and 4 (extraction + items) are on screen
    var RESULT_STATES = ["ANALYZED", "FAILED", "READY", "CREATED"];

    // TXZ01 - short text of a requisition item
    var DESCRIPTION_MAX_LENGTH = 40;

    var oAmountFormat = NumberFormat.getFloatInstance({
        minFractionDigits: 2,
        maxFractionDigits: 2
    });

    function round2(fValue) {
        return Math.round((Number(fValue) || 0) * 100) / 100;
    }

    function toNumberOrNull(vValue) {
        var fValue = parseFloat(vValue);
        return isNaN(fValue) ? null : fValue;
    }

    /**
     * The first non-empty value of several possible JSON keys - the Gemini line
     * layout is not fixed, so a field may arrive under more than one name.
     * @param {object} oLine a JSON object
     * @param {string[]} aKeys candidate keys, most likely first
     * @returns {any} the value, or undefined
     */
    function pick(oLine, aKeys) {
        for (var i = 0; i < aKeys.length; i++) {
            if (oLine[aKeys[i]] !== undefined && oLine[aKeys[i]] !== null && oLine[aKeys[i]] !== "") {
                return oLine[aKeys[i]];
            }
        }
        return undefined;
    }

    /**
     * @returns {string} tomorrow as yyyy-MM-dd - the default delivery date of a line
     */
    function tomorrow() {
        var oDate = new Date();

        oDate.setDate(oDate.getDate() + 1);
        return oDate.getFullYear() + "-" + ("0" + (oDate.getMonth() + 1)).slice(-2)
            + "-" + ("0" + oDate.getDate()).slice(-2);
    }

    /**
     * @param {string} sHex the 32 hex digits of an Edm.Binary key
     * @returns {string} the same bytes Base64 encoded - the JSON form of Edm.Binary
     */
    function hexToBase64(sHex) {
        var sBytes = "";

        for (var i = 0; i < sHex.length; i += 2) {
            sBytes += String.fromCharCode(parseInt(sHex.substr(i, 2), 16));
        }
        return window.btoa(sBytes);
    }

    // Windows-1252 characters that stand for the bytes 0x80-0x9F
    var CP1252_BYTES = {
        0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
        0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
        0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
        0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
        0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
    };

    /**
     * Safety net for text whose UTF-8 bytes were read as Windows-1252 on the way
     * (Hebrew "אלפא" arriving as "××œ×¤×"). Re-encodes the characters to their bytes
     * and decodes them as UTF-8. Anything that does not decode cleanly is returned
     * unchanged - the real fix belongs in the backend.
     * @param {string} sText a JSON string value
     * @returns {string} the repaired or the original text
     */
    function repairMojibake(sText) {
        var sEncoded = "";
        var iCode;
        var iByte;

        if (typeof sText !== "string" || !/[\u00C2-\u00F4][\u0080-\u00BF\u0152-\u2122]/.test(sText)) {
            return sText;
        }
        for (var i = 0; i < sText.length; i++) {
            iCode = sText.charCodeAt(i);
            iByte = iCode < 256 ? iCode : CP1252_BYTES[iCode];
            if (iByte === undefined) {
                return sText;
            }
            sEncoded += "%" + ("0" + iByte.toString(16)).slice(-2);
        }
        try {
            return decodeURIComponent(sEncoded);
        } catch (oDecodeError) {
            return sText;
        }
    }

    /**
     * JsonData as the app reads it: keys in lower case (ABAP's /ui2/cl_json writes
     * QUOTATION_NUMBER, the AI writes quotation_number) and broken Hebrew repaired.
     * Values are not otherwise changed.
     * @param {any} vValue the parsed JsonData, or a part of it
     * @returns {any} the normalized copy
     */
    function normalizeJson(vValue) {
        var oResult;

        if (Array.isArray(vValue)) {
            return vValue.map(normalizeJson);
        }
        if (vValue && typeof vValue === "object") {
            oResult = {};
            Object.keys(vValue).forEach(function (sKey) {
                oResult[sKey.toLowerCase()] = normalizeJson(vValue[sKey]);
            });
            return oResult;
        }
        return repairMojibake(vValue);
    }

    /**
     * The requisition can exist while attaching the PDF failed; the backend then
     * reports it in Message. Recognised by its wording.
     * @param {string} sMessage AIPrSet.Message
     * @returns {boolean} the message is about a failed attachment
     */
    function isAttachmentFailure(sMessage) {
        return /attach|gos|pdf|קובץ|צירוף|מצורף/i.test(sMessage || "")
            && /fail|error|not|לא|נכשל|שגיאה/i.test(sMessage || "");
    }

    function isFiniteNumber(vValue) {
        return typeof vValue === "number" && isFinite(vValue);
    }

    function isTruthyFlag(vValue) {
        return vValue === true || vValue === 1 || ["TRUE", "X", "Y", "YES", "1"].indexOf(String(vValue).toUpperCase()) !== -1;
    }

    function isFileDrag(oEvent) {
        var aTypes = oEvent.dataTransfer && oEvent.dataTransfer.types;
        return !!aTypes && Array.prototype.indexOf.call(aTypes, "Files") !== -1;
    }

    function isPdf(oFile) {
        return oFile.type === "application/pdf" || /\.pdf$/i.test(oFile.name);
    }

    /**
     * Upper case, letters and digits only (Latin and Hebrew), so "Alfacom Ltd."
     * and "ALFACOM LTD" compare as the same supplier.
     * @param {string} sName a supplier name
     * @returns {string} the normalized name
     */
    function normalizeName(sName) {
        return (sName || "").toUpperCase().replace(/[^0-9A-Zא-ת]/g, "");
    }

    return BaseController.extend("zmmaipr.controller.Main", {

        formatter: formatter,

        formatMessage: formatMessage,

        onInit: function () {
            this.getView().addStyleClass(this.getOwnerComponent().getContentDensityClass());

            // the File object of the selected PDF - kept out of the JSON model
            this._oFile = null;
            this._iSupplierSearch = 0;

            // the drop zone is re-rendered whenever it is shown again, so the native
            // drag listeners are attached after every rendering
            this.byId("dropZone").addEventDelegate({
                onAfterRendering: this._attachDropZone
            }, this);

            // a PDF dropped next to the drop zone must not replace the app with the
            // browser's own PDF viewer
            this._fnBlockWindowDrop = function (oEvent) {
                if (!isFileDrag(oEvent) || oEvent.defaultPrevented) {
                    return;
                }
                oEvent.preventDefault();
                if (oEvent.type === "dragover") {
                    oEvent.dataTransfer.dropEffect = "none";
                }
            };
            window.addEventListener("dragover", this._fnBlockWindowDrop);
            window.addEventListener("drop", this._fnBlockWindowDrop);

            this.getRouter().getRoute("newRequest").attachPatternMatched(this._onNewRequest, this);
            this.getRouter().getRoute("review").attachPatternMatched(this._onReview, this);
            // back on the list: the blob URL of the reviewed PDF is no longer needed
            this.getRouter().getRoute("list").attachPatternMatched(this._releasePdf, this);

            // phones show the review as two tabs - the PDF pane lives in the first one
            if (Device.system.phone) {
                this.byId("pdfTab").addContent(this.byId("pdfPanel"));
            }

            // newer UI5 releases only render a PDF in the viewer when the source is
            // declared trusted - the blob URL is built here from our own service data
            var oViewer = this.byId("pdfViewer");
            if (oViewer.getMetadata().hasProperty("isTrustedSource")) {
                oViewer.setProperty("isTrustedSource", true);
            }
        },

        onExit: function () {
            window.removeEventListener("dragover", this._fnBlockWindowDrop);
            window.removeEventListener("drop", this._fnBlockWindowDrop);
            clearTimeout(this._iSupplierTimer);
            this._releaseFile();
            this._releasePdf();
            if (this._oUpdateModel) {
                this._oUpdateModel.destroy();
            }
        },

        /* =========================================================== */
        /* Routing                                                     */
        /* =========================================================== */

        onNavBack: function () {
            this.getRouter().navTo("list", {}, true);
        },

        /**
         * "New request" on the list - always a clean form.
         * @private
         */
        _onNewRequest: function () {
            this._startOver("new");
        },

        /**
         * "Review and create" on the list - loads one analyzed request.
         * @param {sap.ui.base.Event} oEvent the patternMatched event
         * @private
         */
        _onReview: function (oEvent) {
            var that = this;
            var oAppModel = this.getAppModel();
            var sGuid = oEvent.getParameter("arguments").guid;
            var oRow = this._findListRow(sGuid);

            this._startOver("review");
            oAppModel.setProperty("/requestGuid", sGuid);

            // only ready (S) requests are reviewed; created ones (C) open read only
            if (oRow && oRow.Status !== "S" && oRow.Status !== "C") {
                this.onNavBack();
                return;
            }

            oAppModel.setProperty("/busy", true);
            this._readRequest(sGuid, oRow, function (oRequest) {
                oAppModel.setProperty("/busy", false);
                that._applyRequest(oRequest);
            }, function (sMessage) {
                oAppModel.setProperty("/busy", false);
                MessageBox.error(that.getText("requestLoadFailed", [sMessage || ""]), {
                    styleClass: that.getOwnerComponent().getContentDensityClass(),
                    onClose: that.onNavBack.bind(that)
                });
            });
        },

        /**
         * @param {string} sMode "new" or "review"
         * @private
         */
        _startOver: function (sMode) {
            clearTimeout(this._iSupplierTimer);
            this._abortSupplierSearch();
            this._releaseFile();
            this._releasePdf();
            this._placeForm(sMode);
            this.byId("itemsTable").removeSelections(true);
            this.getAppModel().setData(models.getInitialState());
            this.getAppModel().setProperty("/mode", sMode);
            if (sMode === "review") {
                this.getAppModel().setProperty("/header/deliveryDate", tomorrow());
            }

            // the AI result exactly as JsonData delivered it - never edited, the
            // editable items live in the "app" model
            this.getView().setModel(new JSONModel({}), "ai");
        },

        /**
         * @param {string} sGuid AIPrSet key, hex
         * @returns {object|undefined} the request as the list last read it
         * @private
         */
        _findListRow: function (sGuid) {
            return (this.getModel("requests").getProperty("/items") || []).filter(function (oRow) {
                return oRow.GuidHex === sGuid;
            })[0];
        },

        /**
         * GET AIPrSet('<Guid>') - or the mock while backend.AIPR_DETAIL is off.
         * @param {string} sGuid AIPrSet key
         * @param {object} [oRow] the list row, used by the mock
         * @param {function} fnSuccess called with the AIPrSet entity
         * @param {function} fnError called with a message
         * @param {object} [mUrlParameters] e.g. a $select for the PDF retry
         * @private
         */
        _readRequest: function (sGuid, oRow, fnSuccess, fnError, mUrlParameters) {
            var oModel = this.getModel();

            if (!backend.AIPR_DETAIL) {
                integration.readRequest(oRow || { Guid: sGuid }, {
                    success: fnSuccess,
                    error: fnError
                });
                return;
            }

            // Guid is Edm.Binary - the key literal is binary'<hex>', which createKey does
            // not build from the base64 value the list delivers
            oModel.read("/AIPrSet(binary'" + sGuid + "')", {
                urlParameters: mUrlParameters || {},
                success: function (data, response) {
                    fnSuccess(data);
                },
                error: function (e) {
                    var sMessage = "";
                    try {
                        sMessage = JSON.parse(e.responseText).error.message.value;
                    } catch (oParseError) {
                        sMessage = e.message || "";
                    }
                    fnError(sMessage);
                }
            });
        },

        /**
         * Fills the screen from one AIPrSet entity. JsonData holds the AI (Gemini)
         * response as a string; it goes through the same mapping a fresh analysis did.
         * @param {object} oRequest the AIPrSet entity
         * @private
         */
        _applyRequest: function (oRequest) {
            var oAppModel = this.getAppModel();
            var oResult;

            oAppModel.setProperty("/header/lifnr", oRequest.Lifnr || "");
            oAppModel.setProperty("/header/aufnr", oRequest.Aufnr || "");
            oAppModel.setProperty("/file/name", oRequest.Filename || "");
            oAppModel.setProperty("/file/documentId", oAppModel.getProperty("/requestGuid"));

            // the PDF has its own pane and its own failure - it never stops the review
            this._showPdf(oRequest.PdfData);

            try {
                oResult = normalizeJson(JSON.parse(oRequest.JsonData));
            } catch (oParseError) {
                this._failAnalysis(this.getText("jsonInvalid"));
                this._loadSupplierName(oRequest.Lifnr);
                return;
            }

            // the original (only key case and encoding normalized) stays untouched;
            // the mapping gets its own copy
            this.getView().setModel(new JSONModel(oResult), "ai");
            // Status C: JsonData holds the real requisition items from EBAN
            this._applyAnalysis(JSON.parse(JSON.stringify(oResult)), oRequest.Status === "C" || !!oRequest.Banfn);
            this._loadSupplierName(oRequest.Lifnr);

            this._applyStatus(oRequest);
        },

        /**
         * Status and Banfn as the server reports them. A request with a requisition
         * is read only and can never be sent again.
         * @param {object} oRequest AIPrSet entity (at least Status, Banfn)
         * @private
         */
        _applyStatus: function (oRequest) {
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/requestStatus", oRequest.Status || "");
            oAppModel.setProperty("/banfn", oRequest.Banfn || "");

            if (oRequest.Status === "C" || oRequest.Banfn) {
                oAppModel.setProperty("/requisitionNumber", oRequest.Banfn || "");
                // e.g. a note that the PDF could not be attached - shown, never retried
                oAppModel.setProperty("/resultMessage", oRequest.Message || "");
                oAppModel.setProperty("/attachmentFailed", isAttachmentFailure(oRequest.Message));
                oAppModel.setProperty("/creationNotice", "");
                oAppModel.setProperty("/creationBlocked", false);
                oAppModel.setProperty("/needsStatusCheck", false);
                this._setState("CREATED");
            }
        },

        /**
         * The request carries only the supplier number - the name for the input and
         * for the mismatch check comes from SupplierSet.
         * @param {string} sLifnr supplier number, as stored
         * @private
         */
        _loadSupplierName: function (sLifnr) {
            var that = this;
            var oAppModel = this.getAppModel();

            var fnApply = function (aSuppliers) {
                var oSupplier = (aSuppliers || []).filter(function (oCandidate) {
                    return oCandidate.Lifnr === sLifnr;
                })[0];

                if (oSupplier && oAppModel.getProperty("/header/lifnr") === sLifnr) {
                    oAppModel.setProperty("/header/supplierName", [oSupplier.Name1, oSupplier.Name2].filter(Boolean).join(" "));
                    oAppModel.setProperty("/header/supplierTaxNumber", oSupplier.Stcd1 || "");
                    that._checkSupplierMismatch();
                }
            };

            if (!sLifnr) {
                return;
            }

            if (!backend.SUPPLIER_SET) {
                integration.searchSuppliers(sLifnr, SUPPLIER_MAX_RESULTS, {
                    success: fnApply,
                    error: function () {}
                });
                return;
            }

            this.getModel().read("/SupplierSet", {
                urlParameters: {
                    "search": sLifnr,
                    "$top": SUPPLIER_MAX_RESULTS
                },
                success: function (data, response) {
                    fnApply(data.results);
                },
                error: function (e) {
                    // the input keeps showing the supplier number
                }
            });
        },

        /**
         * Moves the one form grid into the host of the mode - see Main.view.xml.
         * @param {string} sMode "new" or "review"
         * @private
         */
        _placeForm: function (sMode) {
            var oGrid = this.byId("formGrid");
            var oHost;

            if (sMode !== "review") {
                if (oGrid.getParent() !== this.byId("newHost")) {
                    this.byId("newHost").addItem(oGrid);
                }
                return;
            }

            oHost = Device.system.phone ? this.byId("prTab") : this.byId("reviewHost");
            if (oGrid.getParent() !== oHost) {
                oHost.addContent(oGrid);
            }
        },

        /* =========================================================== */
        /* Review - original PDF                                       */
        /* =========================================================== */

        /**
         * "Retry PDF": reads the same request again, keeps only PdfData. The edited
         * requisition data is not touched and the AI extraction is not restarted.
         */
        onPdfRetry: function () {
            var that = this;
            var oAppModel = this.getAppModel();
            var sGuid = oAppModel.getProperty("/requestGuid");

            oAppModel.setProperty("/pdf/loading", true);
            this._readRequest(sGuid, this._findListRow(sGuid), function (oRequest) {
                // the review was left while the read was running
                if (oAppModel.getProperty("/requestGuid") !== sGuid) {
                    return;
                }
                that._showPdf(oRequest.PdfData);
                if (!oRequest.PdfData) {
                    MessageToast.show(that.getText("pdfNotAvailable"));
                }
            }, function () {
                oAppModel.setProperty("/pdf/loading", false);
                MessageToast.show(that.getText("pdfRetryFailed"));
            }, {
                "$select": "Guid,PdfData"
            });
        },

        onPdfDownload: function () {
            var oLink = document.createElement("a");

            oLink.href = this.getAppModel().getProperty("/pdf/url");
            oLink.download = this.getAppModel().getProperty("/file/name") || "quotation.pdf";
            document.body.appendChild(oLink);
            oLink.click();
            document.body.removeChild(oLink);
        },

        onPdfOpen: function () {
            window.open(this.getAppModel().getProperty("/pdf/url"), "_blank");
        },

        /**
         * PdfData arrives Base64 encoded (Edm.Binary in the JSON response). It is
         * decoded once into a PDF blob; the viewer shows its object URL.
         * @param {string} sBase64 PdfData as delivered, may be empty
         * @private
         */
        _showPdf: function (sBase64) {
            var oAppModel = this.getAppModel();
            var sBytes;
            var aBytes;
            var sUrl;

            this._releasePdf();

            if (!sBase64) {
                return;
            }

            try {
                sBytes = window.atob(sBase64);
            } catch (oDecodeError) {
                return;
            }
            aBytes = new Uint8Array(sBytes.length);
            for (var i = 0; i < sBytes.length; i++) {
                aBytes[i] = sBytes.charCodeAt(i);
            }
            sUrl = URL.createObjectURL(new Blob([aBytes], { type: "application/pdf" }));
            this._sPdfUrl = sUrl;

            this._allowBlobUrls(sUrl, function () {
                // a newer PDF may have replaced this one in the meantime
                if (this._sPdfUrl === sUrl) {
                    oAppModel.setProperty("/pdf/url", sUrl);
                }
            }.bind(this));
        },

        /**
         * Frees the blob URL of the current PDF and empties the PDF pane.
         * @private
         */
        _releasePdf: function () {
            if (this._sPdfUrl) {
                URL.revokeObjectURL(this._sPdfUrl);
                this._sPdfUrl = null;
            }
            this.getAppModel().setProperty("/pdf", { url: "", loading: false });
        },

        /**
         * The viewer validates its source URL. Only if this UI5 release rejects a blob
         * URL, the "blob" protocol is added to the allowed URLs - validation itself
         * stays on. URLListValidator exists from 1.85; 1.71 has URLWhitelist.
         * @param {string} sUrl the blob URL
         * @param {function} fnDone called once the URL can be used
         * @private
         */
        _allowBlobUrls: function (sUrl, fnDone) {
            var aVersion = (sap.ui.version || "1.71").split(".");
            var bNewApi = parseInt(aVersion[0], 10) > 1 || parseInt(aVersion[1], 10) >= 85;

            sap.ui.require([bNewApi ? "sap/base/security/URLListValidator" : "sap/base/security/URLWhitelist"], function (oValidator) {
                if (!oValidator.validate(sUrl)) {
                    oValidator.add("blob");
                }
                fnDone();
            });
        },

        /* =========================================================== */
        /* Section 1 - general information                             */
        /* =========================================================== */

        onSupplierValueHelp: function () {
            this.getDialog("zmmaipr.view.Main.SupplierValueHelp").then(function (oDialog) {
                oDialog.open(this.getAppModel().getProperty("/supplierVH/query"));
            }.bind(this));
        },

        onSupplierLiveChange: function (oEvent) {
            this._scheduleSupplierSearch((oEvent.getParameter("value") || "").trim(), SUPPLIER_DEBOUNCE_MS);
        },

        onSupplierSearch: function (oEvent) {
            this._scheduleSupplierSearch((oEvent.getParameter("value") || "").trim(), 0);
        },

        onSupplierConfirm: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            var oAppModel = this.getAppModel();
            var oSupplier;

            if (!oItem) {
                return;
            }
            oSupplier = oItem.getBindingContext("app").getObject();

            // Lifnr is stored exactly as the service sent it - never parsed as a number
            oAppModel.setProperty("/header/lifnr", oSupplier.Lifnr);
            oAppModel.setProperty("/header/supplierName", [oSupplier.Name1, oSupplier.Name2].filter(Boolean).join(" "));
            oAppModel.setProperty("/header/supplierTaxNumber", oSupplier.Stcd1 || "");

            this._checkSupplierMismatch();
            this._refreshState();
        },

        onHeaderChange: function () {
            this._refreshState();
        },

        /**
         * @param {string} sQuery the trimmed search text
         * @param {int} iDelay debounce in milliseconds, 0 for an explicit search
         * @private
         */
        _scheduleSupplierSearch: function (sQuery, iDelay) {
            var oAppModel = this.getAppModel();

            clearTimeout(this._iSupplierTimer);
            oAppModel.setProperty("/supplierVH/query", sQuery);

            if (sQuery.length < SUPPLIER_MIN_CHARS) {
                this._abortSupplierSearch();
                oAppModel.setProperty("/supplierVH/items", []);
                oAppModel.setProperty("/supplierVH/busy", false);
                return;
            }

            this._iSupplierTimer = setTimeout(this._searchSuppliers.bind(this, sQuery), iDelay);
        },

        /**
         * Server side search on SupplierSet - or the local mock while
         * backend.SUPPLIER_SET is off. Only the newest search may fill the list.
         * @param {string} sQuery the search text
         * @private
         */
        _searchSuppliers: function (sQuery) {
            var that = this;
            var oAppModel = this.getAppModel();
            var iSearch;

            this._abortSupplierSearch();
            iSearch = ++this._iSupplierSearch;

            oAppModel.setProperty("/supplierVH/items", []);
            oAppModel.setProperty("/supplierVH/busy", true);

            var fnDone = function (aResults) {
                if (iSearch !== that._iSupplierSearch) {
                    return;
                }
                oAppModel.setProperty("/supplierVH/items", aResults.slice(0, SUPPLIER_MAX_RESULTS));
                oAppModel.setProperty("/supplierVH/busy", false);
            };

            if (!backend.SUPPLIER_SET) {
                integration.searchSuppliers(sQuery, SUPPLIER_MAX_RESULTS, {
                    success: fnDone,
                    error: function () {
                        fnDone([]);
                    }
                });
                return;
            }

            this._oSupplierRequest = this.getModel().read("/SupplierSet", {
                urlParameters: {
                    "search": sQuery,
                    "$top": SUPPLIER_MAX_RESULTS
                },
                success: function (data, response) {
                    that._oSupplierRequest = null;
                    fnDone(data.results || []);
                },
                error: function (e) {
                    // the message itself is shown by the ErrorHandler
                    that._oSupplierRequest = null;
                    fnDone([]);
                }
            });
        },

        _abortSupplierSearch: function () {
            this._iSupplierSearch++;
            if (this._oSupplierRequest) {
                this._oSupplierRequest.abort();
                this._oSupplierRequest = null;
            }
        },

        /* =========================================================== */
        /* Section 2 - quotation upload                                */
        /* =========================================================== */

        onFileSelected: function (oEvent) {
            var aFiles = oEvent.getParameter("files");
            var oFile = aFiles && aFiles[0];

            // clear the uploader so choosing the same file again fires "change" again
            oEvent.getSource().clear();
            this._selectFile(oFile);
        },

        onFileTypeMismatch: function () {
            MessageBox.error(this.getText("fileNotPdf"));
        },

        onRemoveFile: function () {
            this._confirmDiscard("removeConfirm", function () {
                this._releaseFile();
                this._clearResults();
                this._setState("INITIAL");
            });
        },

        onPreview: function () {
            var sUrl = this.getAppModel().getProperty("/file/url");

            this.getDialog("zmmaipr.view.Main.PdfPreview").then(function (oDialog) {
                this.byId("pdfFrame").setContent(
                    "<iframe class=\"aiprPdfFrame\" src=\"" + encodeXML(sUrl) + "\" title=\""
                    + encodeXML(this.getText("previewTitle")) + "\"></iframe>"
                );
                oDialog.open();
            }.bind(this));
        },

        onPreviewClose: function () {
            this.byId("pdfPreviewDialog").close();
        },

        onPreviewAfterClose: function () {
            // the next preview may show a different file
            this.byId("pdfFrame").setContent("");
        },

        /**
         * Native HTML5 drag and drop on the drop zone - works the same in UI5 1.71
         * and in current releases, without a drag-and-drop configuration.
         * @private
         */
        _attachDropZone: function () {
            var that = this;
            var oDom = this.byId("dropZone").getDomRef();

            if (!oDom) {
                return;
            }

            var fnDragOver = function (oEvent) {
                if (!isFileDrag(oEvent) || !that.getAppModel().getProperty("/editable")) {
                    return;
                }
                oEvent.preventDefault();
                oEvent.dataTransfer.dropEffect = "copy";
                oDom.setAttribute("data-dragover", "true");
            };

            oDom.addEventListener("dragenter", fnDragOver);
            oDom.addEventListener("dragover", fnDragOver);
            oDom.addEventListener("dragleave", function (oEvent) {
                if (!oDom.contains(oEvent.relatedTarget)) {
                    oDom.removeAttribute("data-dragover");
                }
            });
            oDom.addEventListener("drop", function (oEvent) {
                if (!isFileDrag(oEvent)) {
                    return;
                }
                oEvent.preventDefault();
                oDom.removeAttribute("data-dragover");

                if (that.getAppModel().getProperty("/editable")) {
                    that._selectFile(oEvent.dataTransfer.files[0]);
                }
            });
        },

        /**
         * @param {File} oFile the chosen or dropped file
         * @private
         */
        _selectFile: function (oFile) {
            if (!oFile) {
                return;
            }
            if (!isPdf(oFile)) {
                MessageBox.error(this.getText("fileNotPdf"));
                return;
            }

            // the request is filed under supplier and order - both come first
            if (!this.getAppModel().getProperty("/header/lifnr") || !(this.getAppModel().getProperty("/header/aufnr") || "").trim()) {
                this.getAppModel().setProperty("/showErrors", true);
                MessageBox.warning(this.getText("uploadNeedsHeader"), {
                    styleClass: this.getOwnerComponent().getContentDensityClass()
                });
                return;
            }

            this._confirmDiscard("replaceConfirm", function () {
                this._releaseFile();
                this._oFile = oFile;

                this.getAppModel().setProperty("/file", {
                    selected: true,
                    name: oFile.name,
                    size: oFile.size,
                    url: URL.createObjectURL(oFile),
                    // set by the upload - a new file is uploaded again
                    documentId: ""
                });

                this._clearResults();
                this._setState("FILE_SELECTED");

                // no separate step - a chosen PDF goes to the backend right away
                this._upload();
            });
        },

        _releaseFile: function () {
            var oAppModel = this.getAppModel();
            var sUrl = oAppModel.getProperty("/file/url");

            if (sUrl) {
                URL.revokeObjectURL(sUrl);
            }
            this._oFile = null;
            oAppModel.setProperty("/file", models.getInitialState().file);
        },

        /* =========================================================== */
        /* Section 3 - extracted quotation information                 */
        /* =========================================================== */

        /**
         * Warns when the supplier named in the PDF is not the SAP supplier selected
         * in section 1. Either name may contain the other ("ALFACOM" / "ALFACOM LTD").
         * @private
         */
        _checkSupplierMismatch: function () {
            var oAppModel = this.getAppModel();
            var sExtracted = normalizeName(oAppModel.getProperty("/extraction/supplierName"));
            var sSelected = normalizeName(oAppModel.getProperty("/header/supplierName"));

            oAppModel.setProperty("/supplierMismatch", !!sExtracted && !!sSelected
                && sExtracted.indexOf(sSelected) === -1 && sSelected.indexOf(sExtracted) === -1);
        },

        /* =========================================================== */
        /* Section 4 - items                                           */
        /* =========================================================== */

        onAddItem: function () {
            var oAppModel = this.getAppModel();
            var aItems = oAppModel.getProperty("/items");

            aItems.push(this._newItem(aItems.length));
            oAppModel.setProperty("/items", aItems);

            this._recalculate();
            this._refreshState();
        },

        /**
         * Row delete of the items table (ListMode "Delete").
         * @param {sap.ui.base.Event} oEvent the delete event
         */
        onDeleteItem: function (oEvent) {
            var oAppModel = this.getAppModel();
            var oDelete = oEvent.getParameter("listItem").getBindingContext("app").getObject();
            var aItems = oAppModel.getProperty("/items").filter(function (oItem) {
                return oItem !== oDelete;
            });

            // renumber 10, 20, 30 ...
            aItems.forEach(function (oItem, iIndex) {
                oItem.itemNo = (iIndex + 1) * 10;
            });
            oAppModel.setProperty("/items", aItems);

            MessageToast.show(this.getText("itemsDeleted", [1]));
            this._recalculate();
            this._refreshState();
        },

        onItemChange: function () {
            this._recalculate();
            this._refreshState();
        },

        /**
         * @param {int} iIndex position in the list
         * @param {object} [oValues] initial values
         * @returns {object} a requisition item
         * @private
         */
        _newItem: function (iIndex, oValues) {
            var oItem = {
                itemNo: (iIndex + 1) * 10,
                // in the requisition or not - totals and validation count selected items only
                selected: true,
                // IDNLF - the supplier's own part number
                partNumber: "",
                description: "",
                // null = not given; shown empty, never silently 0
                quantity: null,
                unit: "",
                unitPrice: null,
                total: null,
                optional: false,
                // line number of the quotation; null for lines added by the user
                line: null,
                // Status C only: currency, delivery date and tracking number per item
                currency: "",
                deliveryDate: "",
                trackingNumber: "",
                // set by _validate - marks the row while errors are shown
                invalid: false
            };

            Object.keys(oValues || {}).forEach(function (sKey) {
                oItem[sKey] = oValues[sKey];
            });
            return oItem;
        },

        /**
         * Line totals, the overall net amount and the difference to the net amount
         * of the quotation.
         * @private
         */
        _recalculate: function () {
            var oAppModel = this.getAppModel();
            var aItems = oAppModel.getProperty("/items");
            var fQuoted = toNumberOrNull(oAppModel.getProperty("/extraction/totalNet"));
            var fNet = 0;
            var iSelected = 0;
            var fDifference;

            aItems.forEach(function (oItem) {
                var fQuantity = toNumberOrNull(oItem.quantity);
                var fPrice = toNumberOrNull(oItem.unitPrice);

                // a line without quantity or price has no total - it stays empty
                oItem.total = fQuantity === null || fPrice === null ? null : round2(fQuantity * fPrice);

                if (oItem.selected) {
                    iSelected++;
                    fNet += oItem.total || 0;
                }
            });
            fNet = round2(fNet);
            fDifference = fQuoted === null ? 0 : round2(fNet - fQuoted);

            oAppModel.setProperty("/items", aItems);
            oAppModel.setProperty("/itemCount", aItems.length);
            oAppModel.setProperty("/selectedCount", iSelected);
            oAppModel.setProperty("/totals", {
                net: fNet,
                difference: fDifference,
                differs: fQuoted !== null && iSelected > 0 && fDifference !== 0
            });
        },

        /* =========================================================== */
        /* Section 5 - actions                                         */
        /* =========================================================== */

        onResetPress: function () {
            var oAppModel = this.getAppModel();
            var bEmpty = oAppModel.getProperty("/state") === "INITIAL"
                && !oAppModel.getProperty("/header/lifnr") && !oAppModel.getProperty("/header/aufnr");

            var fnReset = function () {
                clearTimeout(this._iSupplierTimer);
                this._abortSupplierSearch();
                this._releaseFile();
                this.byId("itemsTable").removeSelections(true);
                oAppModel.setData(models.getInitialState());
            }.bind(this);

            if (bEmpty) {
                fnReset();
                return;
            }

            MessageBox.confirm(this.getText("resetConfirm"), {
                styleClass: this.getOwnerComponent().getContentDensityClass(),
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        fnReset();
                    }
                }
            });
        },

        /**
         * Create purchase requisition: validate, confirm with the user, send once.
         */
        onCreatePress: function () {
            var oAppModel = this.getAppModel();
            var oData = oAppModel.getData();
            var aErrors;
            var aLines;

            if (this._bCreating) {
                return;
            }

            aErrors = this._validate();
            // from now on the mandatory fields show their error state while being fixed
            oAppModel.setProperty("/showErrors", true);

            if (aErrors.length) {
                MessageBox.error(this.getText("validationIntro") + "\n\n• " + aErrors.join("\n• "), {
                    title: this.getText("validationTitle"),
                    styleClass: this.getOwnerComponent().getContentDensityClass()
                });
                return;
            }

            aLines = [
                this.getText("confirmSupplier", [oData.header.supplierName || oData.header.lifnr, oData.header.lifnr]),
                this.getText("confirmOrder", [oData.header.aufnr.trim()]),
                this.getText("confirmDeliveryDate", [oData.header.deliveryDate.split("-").reverse().join("/")]),
                this.getText("confirmItems", [oData.selectedCount]),
                this.getText("confirmTotal", [oAmountFormat.format(oData.totals.net), oData.extraction.currency])
            ];
            // a difference to the document is shown, never corrected silently
            if (oData.totals.differs) {
                aLines.push("");
                aLines.push(this.getText("confirmDifference", [
                    oAmountFormat.format(oData.totals.difference),
                    oData.extraction.currency,
                    oAmountFormat.format(oData.extraction.totalNet)
                ]));
            }

            MessageBox.confirm(aLines.join("\n"), {
                title: this.getText("createConfirmTitle"),
                actions: [this.getText("create"), MessageBox.Action.CANCEL],
                styleClass: this.getOwnerComponent().getContentDensityClass(),
                onClose: function (sAction) {
                    if (sAction === this.getText("create")) {
                        this._createRequisition();
                    }
                }.bind(this)
            });
        },

        /**
         * Status check after an uncertain creation result.
         */
        onVerifyStatus: function () {
            this._checkStatusAfterCreate(false);
        },

        /**
         * PUT AIPrSet('<Guid>') - AIPRSET_UPDATE_ENTITY calls ZMM_AI_PR_CREATE. Sent at
         * most once per click and never retried automatically. The backend commits on
         * its own, so the call goes alone - no batch, no changeset.
         * @private
         */
        _createRequisition: function () {
            var that = this;
            var oAppModel = this.getAppModel();
            var oModel;
            var sGuid = oAppModel.getProperty("/requestGuid");
            var bStarted = false;
            var oPayload;

            if (this._bCreating || oAppModel.getProperty("/banfn")) {
                return;
            }
            this._bCreating = true;
            oAppModel.setProperty("/creating", true);
            oAppModel.setProperty("/busy", true);
            // nothing may be changed while the requisition is being created
            oAppModel.setProperty("/editable", false);

            oPayload = {
                // Edm.Binary travels Base64 encoded in the JSON body
                Guid: hexToBase64(sGuid),
                Lifnr: oAppModel.getProperty("/header/lifnr"),
                Aufnr: oAppModel.getProperty("/header/aufnr").trim(),
                JsonData: JSON.stringify(this._buildApprovedJson())
            };

            oModel = this._getUpdateModel();

            var fnMetadataFailed = function (oEvent) {
                if (!bStarted) {
                    bStarted = true;
                    that._onCreateError(oEvent.getParameter("response") || {}, true);
                }
            };
            oModel.attachEventOnce("metadataFailed", fnMetadataFailed);

            // createKey needs the metadata - Guid is Edm.Binary
            oModel.metadataLoaded().then(function () {
                if (bStarted) {
                    return;
                }
                bStarted = true;
                oModel.detachMetadataFailed(fnMetadataFailed);

                oModel.update("/" + oModel.createKey("AIPrSet", { Guid: sGuid }), oPayload, {
                    refreshAfterChange: false,
                    success: function () {
                        // 204 No Content is normal - the result is read back separately
                        that._checkStatusAfterCreate(true);
                    },
                    error: function (oError) {
                        that._onCreateError(oError, false);
                    }
                });
            });
        },

        /**
         * A non-batch model with PUT as update method on the same service URL - the
         * main model of the app stays exactly as it is.
         * @returns {sap.ui.model.odata.v2.ODataModel} the model used for the creation
         * @private
         */
        _getUpdateModel: function () {
            if (!this._oUpdateModel) {
                this._oUpdateModel = new ODataModel(this.getModel().sServiceUrl, {
                    useBatch: false,
                    defaultUpdateMethod: UpdateMethod.Put,
                    defaultCountMode: "None",
                    json: true
                });
            }
            return this._oUpdateModel;
        },

        /**
         * The approved data for ZMM_AI_PR_CREATE: document references from the
         * extraction, delivery date and items as edited, selected lines only.
         * Purchasing defaults (BSART, WERKS, EKGRP ...) are not sent - the backend
         * reads them per SAP user from ZMM_AI_PR_DEAFUL.
         * @returns {object} the approved JSON structure
         * @private
         */
        _buildApprovedJson: function () {
            var oData = this.getAppModel().getData();
            var oOriginal = this.getView().getModel("ai").getData() || {};
            var aSelected = oData.items.filter(function (oItem) {
                return oItem.selected;
            });
            var iNextLine = aSelected.reduce(function (iMax, oItem) {
                return oItem.line !== null && oItem.line > iMax ? oItem.line : iMax;
            }, 0);

            return {
                // straight from the untouched extraction, full length
                quotation_number: oOriginal.quotation_number ? String(oOriginal.quotation_number) : null,
                proforma_invoice_number: oOriginal.proforma_invoice_number ? String(oOriginal.proforma_invoice_number) : null,
                quotation_date: oData.extraction.quotationDate || null,
                currency: oData.extraction.currency.trim().toUpperCase(),
                // yyyy-MM-dd as picked - no Date object, no timezone shift
                delivery_date: oData.header.deliveryDate,
                items: aSelected.map(function (oItem) {
                    return {
                        // the quotation's line; lines added by the user continue the count
                        line: oItem.line !== null ? oItem.line : ++iNextLine,
                        supplier_part_number: oItem.partNumber.trim() || null,
                        description: oItem.description.trim(),
                        quantity: Number(oItem.quantity),
                        unit: oItem.unit.trim().toUpperCase(),
                        // validated before: a finite number, zero allowed
                        unit_price: Number(oItem.unitPrice)
                    };
                })
            };
        },

        /**
         * After the PUT, or after an unclear failure: read Status / Banfn back.
         * @param {boolean} bPutSucceeded the PUT itself answered with success
         * @private
         */
        _checkStatusAfterCreate: function (bPutSucceeded) {
            var that = this;
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/busy", true);
            this._readRequest(oAppModel.getProperty("/requestGuid"), null, function (oRequest) {
                that._evaluateStatus(oRequest, bPutSucceeded);
            }, function () {
                // the requisition may exist - no new attempt until the status is known
                that._blockCreation(that.getText("statusCheckFailed"), true);
                that._finishCreate();
                MessageBox.warning(that.getText("statusCheckFailed"), {
                    styleClass: that.getOwnerComponent().getContentDensityClass()
                });
            }, {
                // JsonData carries the actual items once the requisition exists; no PdfData
                "$select": "Guid,Status,Banfn,Message,JsonData"
            });
        },

        /**
         * @param {object} oRequest AIPrSet with Status, Banfn, Message
         * @param {boolean} bPutSucceeded the PUT answered with success
         * @private
         */
        _evaluateStatus: function (oRequest, bPutSucceeded) {
            var that = this;
            var oAppModel = this.getAppModel();
            var sReason = oRequest.Message || oRequest.Status || "";

            if (oRequest.Status === "C" || oRequest.Banfn) {
                this._showActualItems(oRequest.JsonData);
                this._applyStatus(oRequest);
                this._finishCreate();
                (oAppModel.getProperty("/attachmentFailed") ? MessageBox.warning : MessageBox.success)(
                    this.getText("prCreatedSuccess", [oRequest.Banfn])
                        + (oRequest.Message ? "\n\n" + oRequest.Message : ""), {
                    title: this.getText("prCreatedTitle"),
                    actions: [this.getText("backToRequests"), MessageBox.Action.CLOSE],
                    styleClass: this.getOwnerComponent().getContentDensityClass(),
                    onClose: function (sAction) {
                        if (sAction === that.getText("backToRequests")) {
                            that.onNavBack();
                        }
                    }
                });
                return;
            }

            if (oRequest.Status === "S" && !bPutSucceeded) {
                // nothing was committed - the user may correct the data and try again
                oAppModel.setProperty("/creationBlocked", false);
                oAppModel.setProperty("/needsStatusCheck", false);
                oAppModel.setProperty("/creationNotice", "");
                this._finishCreate();
                return;
            }

            // success without a requisition, or a status the app does not expect
            this._blockCreation(this.getText("createInconsistent", [sReason]), false);
            this._finishCreate();
            MessageBox.error(this.getText("createInconsistent", [sReason]), {
                styleClass: this.getOwnerComponent().getContentDensityClass()
            });
        },

        /**
         * Replaces the edited items with what SAP actually stored. Unparsable JsonData
         * leaves the screen as it is - the requisition number is shown either way.
         * @param {string} sJsonData JsonData of the created request
         * @private
         */
        _showActualItems: function (sJsonData) {
            var oActual;

            try {
                oActual = normalizeJson(JSON.parse(sJsonData));
            } catch (oParseError) {
                return;
            }
            this.getView().setModel(new JSONModel(oActual), "ai");
            this._applyAnalysis(JSON.parse(JSON.stringify(oActual)), true);
        },

        /**
         * @param {object} oError OData V2 error (statusCode, responseText, headers)
         * @param {boolean} bNotSent the PUT never left the browser (metadata failed)
         * @private
         */
        _onCreateError: function (oError, bNotSent) {
            var iStatus = parseInt(oError.statusCode, 10) || 0;
            var aMessages = this._readSapMessages(oError);
            var sIntro;

            // timeout, lost connection or server error: the commit may have happened
            if (!bNotSent && (iStatus === 0 || iStatus === 408 || iStatus >= 500)) {
                MessageBox.warning(this.getText("createUncertain") + this._formatMessages(aMessages), {
                    styleClass: this.getOwnerComponent().getContentDensityClass()
                });
                this._checkStatusAfterCreate(false);
                return;
            }

            if (iStatus === 401 || iStatus === 403) {
                // includes "CSRF token validation failed" - the request was not processed
                sIntro = this.getText("createAuthError");
            } else if (bNotSent) {
                sIntro = this.getText("createCommError");
            } else {
                // 4xx business error: SAP rejected the data before any commit
                sIntro = this.getText("createFailedIntro");
            }

            this._finishCreate();
            MessageBox.error(sIntro + this._formatMessages(aMessages), {
                title: this.getText("createFailedTitle"),
                styleClass: this.getOwnerComponent().getContentDensityClass()
            });
        },

        /**
         * All SAP messages of a failed call: message.value, every errordetail (the
         * BAPI return lines) and the sap-message header - without duplicates.
         * @param {object} oError OData V2 error
         * @returns {string[]} the messages
         * @private
         */
        _readSapMessages: function (oError) {
            var aMessages = [];
            var oHeaders = oError.headers || {};
            var sSapMessage = oHeaders["sap-message"] || oHeaders["Sap-Message"];
            var oBody;
            var oXml;

            var fnAdd = function (sText) {
                if (sText && aMessages.indexOf(sText) === -1) {
                    aMessages.push(sText);
                }
            };

            try {
                oBody = JSON.parse(oError.responseText).error;
                fnAdd(oBody.message && oBody.message.value);
                ((oBody.innererror && oBody.innererror.errordetails) || []).forEach(function (oDetail) {
                    fnAdd(oDetail.message);
                });
            } catch (oJsonError) {
                try {
                    oXml = new DOMParser().parseFromString(oError.responseText || "", "application/xml");
                    Array.prototype.forEach.call(oXml.getElementsByTagName("message"), function (oNode) {
                        fnAdd(oNode.textContent);
                    });
                } catch (oXmlError) {
                    // neither JSON nor XML
                }
            }

            if (sSapMessage) {
                try {
                    oBody = JSON.parse(sSapMessage);
                    fnAdd(oBody.message);
                    (oBody.details || []).forEach(function (oDetail) {
                        fnAdd(oDetail.message);
                    });
                } catch (oHeaderError) {
                    fnAdd(sSapMessage);
                }
            }

            if (!aMessages.length) {
                fnAdd(oError.message || oError.statusText);
            }
            return aMessages;
        },

        _formatMessages: function (aMessages) {
            return aMessages.length ? "\n\n• " + aMessages.join("\n• ") : "";
        },

        /**
         * Locks "Create" with a visible reason.
         * @param {string} sNotice the reason shown above the review
         * @param {boolean} bCheckable a status check may unlock it again
         * @private
         */
        _blockCreation: function (sNotice, bCheckable) {
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/creationBlocked", true);
            oAppModel.setProperty("/needsStatusCheck", bCheckable);
            oAppModel.setProperty("/creationNotice", sNotice);
        },

        /**
         * Always runs when a creation round ends: busy off, editing back unless the
         * requisition exists. User edits are never touched.
         * @private
         */
        _finishCreate: function () {
            var oAppModel = this.getAppModel();

            this._bCreating = false;
            oAppModel.setProperty("/creating", false);
            oAppModel.setProperty("/busy", false);
            this._setState(oAppModel.getProperty("/state"));
        },

        /**
         * Sends the PDF and hands it over to the AI. The extraction runs in the
         * background - the user goes straight back to the request list, which
         * follows the new request (status W) by polling.
         * @private
         */
        _upload: function () {
            var that = this;
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/uploadError", "");
            this._setState("PROCESSING");

            integration.upload(this._oFile, {
                serviceUrl: sap.ui.require.toUrl("zmmaipr/"
                    + this.getOwnerComponent().getManifestEntry("/sap.app/dataSources/uploadService/uri")),
                lifnr: oAppModel.getProperty("/header/lifnr"),
                aufnr: oAppModel.getProperty("/header/aufnr").trim(),
                success: function (sDocumentId) {
                    oAppModel.setProperty("/file/documentId", sDocumentId);
                    that._setState("FILE_SELECTED");
                    MessageToast.show(that.getText("uploadSent"));
                    // the list reads AIPrSet as soon as it is shown again
                    that.getRouter().navTo("list", {}, true);
                },
                error: function (sMessage) {
                    var sText = sMessage ? that.getText("uploadFailed", [sMessage]) : that.getText("uploadFailedGeneric");

                    // the upload is the step the user can fix (other file, other name) -
                    // so its reason is shown in a dialog, not only in the card
                    oAppModel.setProperty("/uploadError", sText);
                    that._setState("FILE_SELECTED");
                    MessageBox.error(sText, {
                        styleClass: that.getOwnerComponent().getContentDensityClass()
                    });
                }
            });
        },

        /**
         * Maps the AI response into sections 3 and 4.
         * @param {object} oResult the AI response (see mockdata/aiResponse.json)
         * @private
         */
        _applyAnalysis: function (oResult, bActual) {
            var oAppModel = this.getAppModel();

            // JsonData may carry no status at all - only an explicit failure counts
            if (!oResult || (oResult.status && oResult.status !== "SUCCESS")) {
                this._failAnalysis(oResult && oResult.message);
                return;
            }

            oAppModel.setProperty("/extraction", {
                // document references are kept exactly as extracted - never shortened
                quotationNumber: oResult.quotation_number ? String(oResult.quotation_number) : "",
                proformaNumber: oResult.proforma_invoice_number ? String(oResult.proforma_invoice_number) : "",
                quotationDate: oResult.quotation_date || "",
                currency: (oResult.currency || "").toUpperCase(),
                supplierName: oResult.supplier_name || "",
                // original supplier quotation total
                totalNet: toNumberOrNull(oResult.total_net),
                // Status C: total of the actual purchase requisition
                prTotal: toNumberOrNull(oResult.pr_total)
            });
            oAppModel.setProperty("/currencyMissing", !bActual && !oResult.currency);

            if (bActual) {
                this._applyActualItems(oResult);
                return;
            }

            oAppModel.setProperty("/items", (oResult.items || []).map(function (oLine, iIndex) {
                var bOptional = isTruthyFlag(pick(oLine, ["optional", "is_optional", "optional_item"]));

                return this._newItem(iIndex, {
                    // the quotation's own line number - sent back as "line"
                    line: toNumberOrNull(oLine.line),
                    // mandatory lines start in the requisition, optional ones do not
                    selected: !bOptional,
                    optional: bOptional,
                    partNumber: String(pick(oLine, ["supplier_part_number", "part_number", "catalog_number", "item_code"]) || ""),
                    description: String(pick(oLine, ["description", "name"]) || "").substring(0, DESCRIPTION_MAX_LENGTH),
                    // missing stays missing - zero only when the quotation says zero
                    quantity: toNumberOrNull(pick(oLine, ["quantity", "qty"])),
                    unit: String(pick(oLine, ["unit", "uom"]) || "").toUpperCase(),
                    unitPrice: toNumberOrNull(pick(oLine, ["unit_price", "price"]))
                });
            }, this));

            oAppModel.setProperty("/aiWarnings", (oResult.warnings || []).map(function (sText) {
                return { text: sText };
            }));

            oAppModel.setProperty("/analysisStatus", "SUCCESS");
            this._setState("ANALYZED");
            this._recalculate();
            this._checkSupplierMismatch();
            this._refreshState();

            MessageToast.show(this.getText("analysisDone"));
        },

        /**
         * Status C: the items of the purchase requisition as SAP stored them (EBAN).
         * Shown alone and read only - never merged with, or refilled from, the AI
         * extraction, even when the list is empty.
         * @param {object} oResult JsonData of a created request
         * @private
         */
        _applyActualItems: function (oResult) {
            var oAppModel = this.getAppModel();
            var sHeaderCurrency = (oResult.currency || "").toUpperCase();
            var aItems = (oResult.items || []).map(function (oLine, iIndex) {
                return this._newItem(iIndex, {
                    // the SAP item number (BNFPO)
                    itemNo: oLine.line,
                    line: toNumberOrNull(oLine.line),
                    selected: true,
                    partNumber: String(oLine.supplier_part_number || ""),
                    description: String(oLine.description || ""),
                    quantity: toNumberOrNull(oLine.quantity),
                    unit: String(oLine.unit || "").toUpperCase(),
                    unitPrice: toNumberOrNull(oLine.unit_price),
                    total: toNumberOrNull(oLine.total),
                    currency: (oLine.currency || sHeaderCurrency).toUpperCase(),
                    deliveryDate: oLine.delivery_date || "",
                    trackingNumber: String(oLine.tracking_number || "")
                });
            }, this);
            var aCurrencies = aItems.reduce(function (aList, oItem) {
                if (oItem.currency && aList.indexOf(oItem.currency) === -1) {
                    aList.push(oItem.currency);
                }
                return aList;
            }, []);
            var bMixed = aCurrencies.length > 1;
            var fTotal = oAppModel.getProperty("/extraction/prTotal");

            // no SAP total: add up only when every item has the same currency
            if (fTotal === null && !bMixed) {
                fTotal = round2(aItems.reduce(function (fSum, oItem) {
                    return fSum + (oItem.total || 0);
                }, 0));
            }

            if (!sHeaderCurrency && aCurrencies.length === 1) {
                oAppModel.setProperty("/extraction/currency", aCurrencies[0]);
            }
            oAppModel.setProperty("/items", aItems);
            oAppModel.setProperty("/itemCount", aItems.length);
            oAppModel.setProperty("/selectedCount", aItems.length);
            oAppModel.setProperty("/mixedCurrency", bMixed);
            oAppModel.setProperty("/totals", {
                net: bMixed && oAppModel.getProperty("/extraction/prTotal") === null ? null : fTotal,
                difference: 0,
                differs: false
            });
            oAppModel.setProperty("/aiWarnings", []);
            oAppModel.setProperty("/analysisStatus", "SUCCESS");
            this._setState("CREATED");
        },

        /**
         * The items can still be entered by hand after a failed extraction.
         * @param {string} [sMessage] the reason
         * @private
         */
        _failAnalysis: function (sMessage) {
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/aiError", this.getText("analysisFailed", [sMessage || this.getText("analysisFailedGeneric")]));
            oAppModel.setProperty("/analysisStatus", "FAILED");
            this._setState("FAILED");
            this._recalculate();
            this._refreshState();
        },

        /* =========================================================== */
        /* State                                                       */
        /* =========================================================== */

        /**
         * @param {string} sState see models.getInitialState
         * @private
         */
        _setState: function (sState) {
            var oAppModel = this.getAppModel();

            oAppModel.setProperty("/state", sState);
            oAppModel.setProperty("/editable", sState !== "PROCESSING" && sState !== "CREATED");
            oAppModel.setProperty("/showResults", RESULT_STATES.indexOf(sState) !== -1);
        },

        /**
         * Moves between ANALYZED / FAILED and READY as mandatory data is filled in or
         * removed. Other states are left alone.
         * @private
         */
        _refreshState: function () {
            var oAppModel = this.getAppModel();
            var sState = oAppModel.getProperty("/state");
            var sIncomplete = oAppModel.getProperty("/analysisStatus") === "SUCCESS" ? "ANALYZED" : "FAILED";

            if (["ANALYZED", "FAILED", "READY"].indexOf(sState) === -1) {
                return;
            }
            this._setState(this._validate().length === 0 ? "READY" : sIncomplete);
        },

        /**
         * @returns {string[]} what is missing before the requisition can be created
         * @private
         */
        _validate: function () {
            var oData = this.getAppModel().getData();
            var aErrors = [];

            if (oData.mode === "review") {
                if (oData.requestStatus !== "S") {
                    aErrors.push(this.getText("valStatus"));
                }
                if (oData.banfn) {
                    aErrors.push(this.getText("valBanfn", [oData.banfn]));
                }
            }
            if (!oData.header.lifnr) {
                aErrors.push(this.getText("valSupplier"));
            }
            if (!(oData.header.aufnr || "").trim()) {
                aErrors.push(this.getText("valOrder"));
            }
            if (oData.mode === "review") {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(oData.header.deliveryDate || "")) {
                    aErrors.push(this.getText("valDeliveryDate"));
                } else if (oData.header.deliveryDate < oData.todayIso) {
                    aErrors.push(this.getText("valDeliveryPast"));
                }
                if (!(oData.extraction.currency || "").trim()) {
                    aErrors.push(this.getText("valCurrency"));
                }
            }
            if (!oData.items.some(function (oItem) { return oItem.selected; })) {
                aErrors.push(this.getText("valItems"));
            }

            oData.items.forEach(function (oItem) {
                var iBefore = aErrors.length;

                // invalid selected lines are reported and marked - never dropped silently
                if (oItem.selected) {
                    if (!(oItem.description || "").trim()) {
                        aErrors.push(this.getText("valItemDescription", [oItem.itemNo]));
                    }
                    if (!isFiniteNumber(oItem.quantity) || !(oItem.quantity > 0)) {
                        aErrors.push(this.getText("valItemQuantity", [oItem.itemNo]));
                    }
                    if (!(oItem.unit || "").trim()) {
                        aErrors.push(this.getText("valItemUnit", [oItem.itemNo]));
                    }
                    // zero is a valid price (free of charge); empty or negative is not
                    if (!isFiniteNumber(oItem.unitPrice) || oItem.unitPrice < 0) {
                        aErrors.push(this.getText("valItemPrice", [oItem.itemNo]));
                    }
                }
                oItem.invalid = aErrors.length > iBefore;
            }, this);
            // the row highlight reads oItem.invalid
            this.getAppModel().refresh();

            return aErrors;
        },

        _clearResults: function () {
            var oAppModel = this.getAppModel();
            var oInitial = models.getInitialState();

            this.byId("itemsTable").removeSelections(true);
            ["extraction", "aiWarnings", "aiError", "supplierMismatch", "items", "itemCount",
                "hasSelection", "totals", "analysisStatus"].forEach(function (sKey) {
                oAppModel.setProperty("/" + sKey, oInitial[sKey]);
            });
        },

        /**
         * Asks before extracted data and items are thrown away; runs fnAction right
         * away when there is nothing to lose.
         * @param {string} sTextKey i18n key of the question
         * @param {function} fnAction what to do, called with this controller
         * @private
         */
        _confirmDiscard: function (sTextKey, fnAction) {
            if (!this.getAppModel().getProperty("/showResults")) {
                fnAction.call(this);
                return;
            }

            MessageBox.confirm(this.getText(sTextKey), {
                styleClass: this.getOwnerComponent().getContentDensityClass(),
                onClose: function (sAction) {
                    if (sAction === MessageBox.Action.OK) {
                        fnAction.call(this);
                    }
                }.bind(this)
            });
        }

    });
});
